import { and, eq, isNotNull, lt } from "drizzle-orm";
import { db, documentsTable, memoryEventsTable, type DocumentRecord, type ExtractionStatus } from "@workspace/db";
import { decryptSecret, encryptSecret, tokenKeyProblem } from "../google/crypto";
import type { DocumentIntelligence, KeyFacts, StructuredResult } from "./intelligence";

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
