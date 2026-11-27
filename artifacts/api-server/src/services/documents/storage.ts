import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, documentsTable, memoryEventsTable, type DocumentRecord, type ExtractionStatus } from "@workspace/db";
import { decryptSecret, encryptSecret, tokenKeyProblem } from "../google/crypto";
import { analyzeDocument, INTELLIGENCE_VERSION, type DocumentIntelligence, type KeyFacts, type StructuredResult } from "./intelligence";

/**
 * Privacy at rest. Text, facts and summaries of SENSITIVE documents (identity and health)
 * are encrypted with AES-256-GCM under JARVIS_TOKEN_KEY. If that key is not set, sensitive
 * text is not stored at all: the file is reported as not kept, never stored in clear.
 */
const SEALED = "enc:";
/** Sensitive documents are kept this long unless the owner chooses otherwise. */
export const SENSITIVE_DEFAULT_RETENTION_DAYS = 365;
export const MAX_RETENTION_DAYS = 3650;
const DAY_MS = 86_400_000;

export function sealingProblem(): string | null {
  return tokenKeyProblem();
}

export function seal(plain: string): string {
  return SEALED + encryptSecret(plain);
}

export function unseal(stored: string): string {
  return stored.startsWith(SEALED) ? decryptSecret(stored.slice(SEALED.length)) : stored;
}

export type StoredDocument = {
  extractedText: string | null;
  extractionStatus: ExtractionStatus;
  extractionError: string | null;
  intelligence: Record<string, unknown>;
  retainUntil: Date | null;
};

/**
 * Prepares what is written to the database. Sensitive text, facts and summaries are sealed;
 * standard documents are stored as before. Retention is set here.
 */
export function prepareStorage(input: {
  analysis: DocumentIntelligence;
  text: string | null;
  status: ExtractionStatus;
  error: string | null;
  retentionDays?: number | null;
  now?: Date;
}): StoredDocument {
  const now = input.now ?? new Date();
  const sensitive = input.analysis.classification.sensitivity === "sensitive";
  const days = input.retentionDays === undefined ? (sensitive ? SENSITIVE_DEFAULT_RETENTION_DAYS : null) : input.retentionDays;
  const retainUntil = days === null ? null : new Date(now.getTime() + days * DAY_MS);
  if (!sensitive) {
    return { extractedText: input.text, extractionStatus: input.status, extractionError: input.error, intelligence: { ...input.analysis }, retainUntil };
  }
  const problem = sealingProblem();
  if (problem && input.text !== null) {
    return {
      extractedText: null,
      extractionStatus: "failed",
      extractionError: "Sensitive text was not stored: the encryption key (JARVIS_TOKEN_KEY) is not set. Set it, then upload again.",
      intelligence: {
        ...input.analysis,
        facts: { dates: [], deadlines: [], amounts: [] },
        structured: { fields: {}, missing: [] },
        textOrigin: null,
      },
      retainUntil,
    };
  }
  // Facts and the structured fields both carry values and excerpts, so both are sealed together.
  const { facts, structured, ...rest } = input.analysis;
  return {
    extractedText: input.text === null ? null : seal(input.text),
    extractionStatus: input.status,
    extractionError: input.error,
    intelligence: { ...rest, facts: undefined, structured: undefined, sealedFacts: seal(JSON.stringify({ facts, structured })) },
    retainUntil,
  };
}

/** Restores plain text, facts and summary for callers. A value that cannot be decrypted is reported, not guessed. */
export function decodeDocument<T extends Pick<DocumentRecord, "extractedText" | "intelligence" | "aiSummary" | "extractionError">>(row: T): T {
  let extractedText = row.extractedText;
  let extractionError = row.extractionError;
  let intelligence = row.intelligence ? { ...row.intelligence } : row.intelligence;
  let aiSummary = row.aiSummary;
  try {
    if (extractedText?.startsWith(SEALED)) extractedText = unseal(extractedText);
    if (aiSummary?.startsWith(SEALED)) aiSummary = unseal(aiSummary);
    const sealedFacts = intelligence && typeof intelligence.sealedFacts === "string" ? intelligence.sealedFacts : null;
    if (intelligence && sealedFacts) {
      const { sealedFacts: _omitted, ...open } = intelligence;
      void _omitted;
      const parsed = JSON.parse(unseal(sealedFacts)) as { facts: KeyFacts; structured: StructuredResult };
      intelligence = { ...open, facts: parsed.facts, structured: parsed.structured };
    }
  } catch {
    extractedText = null;
    aiSummary = null;
    extractionError = "This document's stored text could not be decrypted. JARVIS_TOKEN_KEY may have changed; upload the file again.";
    if (intelligence) intelligence = { ...intelligence, facts: { dates: [], deadlines: [], amounts: [] }, structured: { fields: {}, missing: [] } };
  }
  return { ...row, extractedText, intelligence, aiSummary, extractionError };
}

/**
 * Removes the text, facts and summary of documents whose retention period has ended.
 * Metadata and the audit history stay. Returns how many documents were cleared.
 */
export async function purgeExpiredDocuments(now: Date = new Date()): Promise<number> {
  const expired = await db.select({ id: documentsTable.id, ownerKey: documentsTable.ownerKey })
    .from(documentsTable)
    .where(and(isNotNull(documentsTable.retainUntil), lt(documentsTable.retainUntil, now), isNotNull(documentsTable.extractedText)));
  for (const row of expired) {
    await db.transaction(async (tx) => {
      await tx.update(documentsTable).set({
        extractedText: null,
        aiSummary: null,
        extractionStatus: "failed",
        extractionError: "The text was removed after its retention period ended.",
        intelligence: { version: 2, classification: null, facts: { dates: [], deadlines: [], amounts: [] }, structured: { fields: {}, missing: [] }, textOrigin: null },
        retainUntil: null,
        updatedAt: now,
      }).where(eq(documentsTable.id, row.id));
      await tx.insert(memoryEventsTable).values({
        ownerKey: row.ownerKey, entityType: "document", entityId: row.id, action: "retention_purged",
        changes: {}, source: "system:retention",
      });
    });
  }
  return expired.length;
}

export type BackfillResult = { analysed: number; sealed: number; skipped: number };

/**
 * Analyses documents saved before the current intelligence version (category, facts, fields) and
 * seals the ones that turn out to be sensitive. Safe to run again: only documents still missing the
 * current analysis are touched. It does not change a document's retention or its "updated" date, and
 * when the encryption key is missing it leaves sensitive documents exactly as they are instead of
 * removing their text. `ownerKey` limits it to one owner (tests use this; the server runs it for all).
 */
export async function backfillDocumentIntelligence(options: { ownerKey?: string } = {}): Promise<BackfillResult> {
  const outdated = or(
    isNull(documentsTable.intelligence),
    sql`coalesce((${documentsTable.intelligence}->>'version')::int, 0) < ${INTELLIGENCE_VERSION}`,
  );
  const rows = await db.select().from(documentsTable)
    .where(options.ownerKey ? and(eq(documentsTable.ownerKey, options.ownerKey), outdated) : outdated);
  const result: BackfillResult = { analysed: 0, sealed: 0, skipped: 0 };
  for (const row of rows) {
    const wasSealed = Boolean(
      row.extractedText?.startsWith(SEALED) || row.aiSummary?.startsWith(SEALED)
      || (row.intelligence && typeof row.intelligence.sealedFacts === "string"),
    );
    const plain = decodeDocument(row);
    // A sealed document that cannot be opened (the key changed) is left exactly as it is, never overwritten.
    if (wasSealed && row.extractedText?.startsWith(SEALED) && plain.extractedText === null) {
      result.skipped += 1;
      continue;
    }
    const fresh = analyzeDocument({ filename: row.filename, text: plain.extractedText });
    // Protection never goes down: a document that was sealed stays sealed, even if it now reads as standard.
    const analysis: DocumentIntelligence = wasSealed && fresh.classification.sensitivity !== "sensitive"
      ? { ...fresh, classification: { ...fresh.classification, sensitivity: "sensitive" } }
      : fresh;
    const sensitive = analysis.classification.sensitivity === "sensitive";
    if (sensitive && sealingProblem()) {
      result.skipped += 1;
      continue;
    }
    const stored = prepareStorage({
      analysis, text: plain.extractedText, status: row.extractionStatus, error: row.extractionError, retentionDays: null,
    });
    const summary = plain.aiSummary && sensitive ? seal(plain.aiSummary) : plain.aiSummary;
    await db.transaction(async (tx) => {
      await tx.update(documentsTable).set({
        extractedText: stored.extractedText,
        intelligence: stored.intelligence,
        aiSummary: summary,
        // Retention and the "updated" date are the owner's: the analysis does not change them.
      }).where(eq(documentsTable.id, row.id));
      await tx.insert(memoryEventsTable).values({
        ownerKey: row.ownerKey, entityType: "document", entityId: row.id, action: "analysed",
        changes: { category: { from: null, to: analysis.classification.categoryId }, ...(sensitive ? { sealed: { from: false, to: true } } : {}) },
        source: "system:backfill",
      });
    });
    result.analysed += 1;
    if (sensitive) result.sealed += 1;
  }
  return result;
}
