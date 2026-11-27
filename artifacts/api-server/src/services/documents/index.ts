import { createHash } from "node:crypto";
import { and, asc, desc, eq, ilike, isNull, or } from "drizzle-orm";
import { z } from "zod/v4";
import {
  applicationsTable,
  companiesTable,
  db,
  documentLinksTable,
  documentsTable,
  employeesTable,
  memoriesTable,
  memoryEventsTable,
  tasksTable,
  type DocumentLinkKind,
  type DocumentRecord,
  type ExtractionStatus,
} from "@workspace/db";
import { parseInput, RecordInputError, RecordNotFoundError, type RecordScope } from "../records";
import { containsSecretValue, redactSecrets } from "../security/secrets";
import { analyzeDocument, INTELLIGENCE_VERSION, type DocumentIntelligence } from "./intelligence";
import { decodeDocument, MAX_RETENTION_DAYS, prepareStorage, sealingProblem, seal } from "./storage";
import { imageSize, MAX_IMAGE_PIXELS, MIN_OCR_CONFIDENCE, OCR_TIMEOUT_MS, OcrTimeoutError, recognizeImageText } from "./ocr";
import { readScannedPdf } from "./scanned-pdf";
import { OfficeReadError, officeKindOf, readOfficeText, type OfficeKind } from "./office";

export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
export const MAX_EXTRACTED_CHARS = 200_000;

/** Formats read as UTF-8 text. Anything else is stored as metadata only. */
const TEXT_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "message/rfc822",
]);
/** Documents and source or config files read as text. Environment files (.env) are excluded: they hold secrets. */
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|eml|log|xml|html?|css|sql|ya?ml|toml|ini|ts|tsx|js|jsx|mjs|cjs|py|java|go|rs|rb|php|cs|cpp|c|h|sh|ps1)$/i;

export const PDF_TYPE = "application/pdf";
export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** Longest a PDF or DOCX parse may take before it is reported as failed. */
export const PARSE_TIMEOUT_MS = 20_000;

const UNSUPPORTED_REASON: Record<string, string> = {
  "application/msword": "Old Word .doc files cannot be read. Save it as .docx or PDF and upload again. Only the file's details were saved.",
};

export { redactSecrets };

const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const documentUploadInput = z.object({
  filename: z.string().trim().min(1).max(255).refine((name) => !/[\\/\u0000]/.test(name), "must be a file name, not a path"),
  mimeType: z.string().trim().min(1).max(127).regex(/^[\w.+-]+\/[\w.+-]+$/, "must be a media type like text/plain"),
  contentBase64: z.string().min(1),
  source: z.enum(["upload", "email", "letter", "other"]).optional(),
  companyId: UUID.optional(),
  employeeId: UUID.optional(),
  applicationId: UUID.optional(),
  taskId: UUID.optional(),
  /** How long the text is kept. Null keeps it until the owner removes it. Sensitive documents default to a year. */
  retentionDays: z.number().int().min(1).max(MAX_RETENTION_DAYS).nullable().optional(),
}).strict();
export type DocumentUploadInput = z.infer<typeof documentUploadInput>;

/** Links the owner or the assistant can add. Conversation links are made by the app when a document is uploaded in a chat. */
export const documentLinkInput = z.object({
  kind: z.enum(["project", "goal", "decision", "event", "memory", "document"]),
  /** An id for memory and document links; a name in the owner's words for the others. */
  target: z.string().trim().min(1).max(120),
  note: z.string().trim().min(1).max(300).optional(),
}).strict();

export type DocumentLinkView = {
  id: string;
  kind: DocumentLinkKind;
  target: string;
  /** A readable name for the target: the filename, the memory's text, or the name itself. */
  label: string;
  note: string | null;
  createdAt: string;
};

type Extraction = { status: ExtractionStatus; text: string | null; error: string | null; origin?: "text" | "ocr" };

/** Normalises, redacts secrets and caps extracted text. */
function finishText(raw: string, emptyReason: string): Extraction {
  const cleaned = redactSecrets(
    raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\n{3,}/g, "\n\n"),
  ).trim();
  if (!cleaned) return { status: "failed", text: null, error: emptyReason };
  return {
    status: "extracted",
    text: cleaned.slice(0, MAX_EXTRACTED_CHARS),
    error: cleaned.length > MAX_EXTRACTED_CHARS ? `Only the first ${MAX_EXTRACTED_CHARS} characters were kept.` : null,
  };
}

export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("parse timeout")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export function isPdfFile(mimeType: string, filename: string): boolean {
  return mimeType === PDF_TYPE || /\.pdf$/i.test(filename);
}

export function isDocxFile(mimeType: string, filename: string): boolean {
  return mimeType === DOCX_TYPE || /\.docx$/i.test(filename);
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg"]);
export function isImageFile(mimeType: string, filename: string): boolean {
  return IMAGE_TYPES.has(mimeType) || /\.(png|jpe?g)$/i.test(filename);
}

/** Reads text from a PNG or JPEG by OCR. Reports why when it cannot, never a guess. */
async function extractImage(content: Buffer, timeoutMs: number): Promise<Extraction> {
  const isPng = content.length > 8 && content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = content.length > 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
  if (!isPng && !isJpeg) {
    return { status: "failed", text: null, error: "The file is not a valid PNG or JPEG image, so it could not be read." };
  }
  // The header's declared size is checked before decoding: a small file can declare an enormous image.
  const size = imageSize(content);
  if (!size || size.width === 0 || size.height === 0) {
    return { status: "failed", text: null, error: "The image's size could not be read, so it was not processed." };
  }
  if (size.width * size.height > MAX_IMAGE_PIXELS) {
    return { status: "failed", text: null, error: `The image is too large to read safely (${size.width} x ${size.height} pixels). Upload a smaller scan.` };
  }
  try {
    const { text, confidence, scriptLabel } = await recognizeImageText(content, timeoutMs);
    const cleaned = finishText(text, "OCR found no readable text in this image.");
    if (cleaned.status !== "extracted") return cleaned;
    if (confidence < MIN_OCR_CONFIDENCE) {
      return {
        status: "failed", text: null, origin: "ocr",
        error: `The text in this image is too unclear to read reliably (OCR confidence ${Math.round(confidence)}%). Upload a sharper scan.`,
      };
    }
    const note = `Read by OCR from an image (${scriptLabel} script): spelling and numbers should be checked against the original.`;
    return { ...cleaned, origin: "ocr", error: [cleaned.error, note].filter(Boolean).join(" ") };
  } catch (error) {
    if (error instanceof OcrTimeoutError) {
      return { status: "failed", text: null, error: "Reading the image took too long, so it was stopped." };
    }
    return {
      status: "failed", text: null,
      error: "The image could not be read by OCR. The OCR language data may not be available; check the network connection and try again.",
    };
  }
}

/** Text from PowerPoint, Excel, OpenDocument and RTF files, read without extra packages. */
function extractOffice(content: Buffer, kind: OfficeKind): Extraction {
  const label = kind.toUpperCase();
  let raw: string;
  try {
    raw = readOfficeText(content, kind);
  } catch (error) {
    if (error instanceof OfficeReadError) return { status: "failed", text: null, error: error.message };
    return { status: "failed", text: null, error: `The ${label} file is damaged or uses an unsupported format, so it could not be read.` };
  }
  return finishText(raw, `The ${label} file contains no readable text.`);
}

/** OCR of a PDF with no text layer. Reports each failure reason plainly; never claims a read it did not do. */
async function extractScannedPdf(content: Buffer, pageCount: number): Promise<Extraction> {
  const scanned = await readScannedPdf(content, pageCount);
  if (!scanned.ok) {
    const reasons: Record<typeof scanned.reason, string> = {
      render: "This PDF has no text layer, and its pages could not be prepared for OCR, so its content was not read.",
      toolarge: "A page of this PDF is too large to render safely, so its content was not read.",
      unclear: "The scanned pages of this PDF are too unclear to read reliably. Upload sharper scans.",
      empty: `No text was found in this ${pageCount}-page PDF, even after OCR of its pages.`,
      timeout: "Reading the scanned PDF took too long, so it was stopped.",
    };
    return { status: "failed", text: null, error: reasons[scanned.reason], origin: "ocr" };
  }
  const cleaned = finishText(scanned.text, "No text was found in the scanned pages.");
  if (cleaned.status !== "extracted") return cleaned;
  const notes = [
    scanned.pagesRead < scanned.pageCount ? `Only the first ${scanned.pagesRead} of ${scanned.pageCount} pages were read by OCR.` : null,
    `Read by OCR from a scanned PDF (${scanned.scriptLabel} script): spelling and numbers should be checked against the original.`,
    cleaned.error,
  ].filter(Boolean);
  return { ...cleaned, origin: "ocr", error: notes.join(" ") };
}

async function extractPdf(content: Buffer, timeoutMs: number): Promise<Extraction> {
  // Check the bytes, not just the name or type the uploader claimed.
  if (content.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return { status: "failed", text: null, error: "The file is not a valid PDF, so it could not be read." };
  }
  try {
    const { extractText: extractPdfText } = await import("unpdf");
    const { text, totalPages } = await withTimeout(extractPdfText(new Uint8Array(content), { mergePages: true }), timeoutMs);
    const cleaned = finishText(text, "");
    if (cleaned.status === "extracted") return cleaned;
    // No text layer: a scanned PDF. Its pages are rendered and read by OCR.
    if (totalPages === 0) return { status: "failed", text: null, error: "The PDF contains no pages." };
    return extractScannedPdf(content, totalPages);

  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "PasswordException") {
      return { status: "failed", text: null, error: "The PDF is password-protected, so it could not be read." };
    }
    if (error instanceof Error && error.message === "parse timeout") {
      return { status: "failed", text: null, error: "Reading the PDF took too long, so it was stopped." };
    }
    return { status: "failed", text: null, error: "The PDF is damaged or uses an unsupported format, so it could not be read." };
  }
}

async function extractDocx(content: Buffer, timeoutMs: number): Promise<Extraction> {
  // A DOCX file is a ZIP archive ("PK" signature).
  if (content.length < 4 || content[0] !== 0x50 || content[1] !== 0x4b) {
    return { status: "failed", text: null, error: "The file is not a valid DOCX document, so it could not be read." };
  }
  try {
    const { default: mammoth } = await import("mammoth");
    const { value } = await withTimeout(mammoth.extractRawText({ buffer: content }), timeoutMs);
    return finishText(value, "The DOCX document contains no readable text.");
  } catch (error) {
    if (error instanceof Error && error.message === "parse timeout") {
      return { status: "failed", text: null, error: "Reading the DOCX document took too long, so it was stopped." };
    }
    return { status: "failed", text: null, error: "The DOCX document is damaged or not a Word document, so it could not be read." };
  }
}

/** Extracts text only where it can be done faithfully; otherwise says why not. */
export async function extractText(content: Buffer, mimeType: string, filename: string, timeoutMs?: number): Promise<Extraction> {
  if (isPdfFile(mimeType, filename)) return extractPdf(content, timeoutMs ?? PARSE_TIMEOUT_MS);
  if (isDocxFile(mimeType, filename)) return extractDocx(content, timeoutMs ?? PARSE_TIMEOUT_MS);
  // OCR has its own, longer limit: the first image read downloads language data for each script group.
  if (isImageFile(mimeType, filename)) return extractImage(content, timeoutMs ?? OCR_TIMEOUT_MS);
  const office = officeKindOf(mimeType, filename);
  if (office) return extractOffice(content, office);
  const isText = TEXT_TYPES.has(mimeType) || mimeType.startsWith("text/") || TEXT_EXTENSIONS.test(filename);
  if (!isText) {
    return {
      status: "unsupported",
      text: null,
      error: UNSUPPORTED_REASON[mimeType] ?? `Text extraction is not available for ${mimeType} files. Only the file's details were saved.`,
    };
  }
  const decoded = new TextDecoder("utf-8", { fatal: true });
  let text: string;
  try {
    text = decoded.decode(content);
  } catch {
    return { status: "failed", text: null, error: "The file is not valid UTF-8 text, so it could not be read." };
  }
  return finishText(text, "The file contains no readable text.");
}

export class DocumentStore {
  constructor(private readonly scope: RecordScope) {}

  private async assertLinks(input: Pick<DocumentUploadInput, "companyId" | "employeeId" | "applicationId" | "taskId">): Promise<void> {
    const owner = this.scope.ownerKey;
    const checks: Array<[string | undefined, string, () => Promise<unknown[]>]> = [
      [input.companyId, "Company", () => db.select({ id: companiesTable.id }).from(companiesTable).where(and(eq(companiesTable.id, input.companyId!), eq(companiesTable.ownerKey, owner)))],
      [input.employeeId, "Employee", () => db.select({ id: employeesTable.id }).from(employeesTable).where(and(eq(employeesTable.id, input.employeeId!), eq(employeesTable.ownerKey, owner)))],
      [input.applicationId, "Application", () => db.select({ id: applicationsTable.id }).from(applicationsTable).where(and(eq(applicationsTable.id, input.applicationId!), eq(applicationsTable.ownerKey, owner)))],
      [input.taskId, "Task", () => db.select({ id: tasksTable.id }).from(tasksTable).where(and(eq(tasksTable.id, input.taskId!), eq(tasksTable.ownerKey, owner)))],
    ];
    for (const [id, label, find] of checks) {
      if (id && (await find()).length === 0) throw new RecordNotFoundError(label);
    }
  }

  /** Stores a document once (by content hash), with honest extraction status. */
  async register(raw: unknown): Promise<{ document: DocumentRecord; created: boolean }> {
    const input = parseInput(documentUploadInput, raw);
    const content = Buffer.from(input.contentBase64, "base64");
    if (content.length === 0) throw new RecordInputError("The document is empty.");
    if (content.length > MAX_DOCUMENT_BYTES) throw new RecordInputError(`Documents can be at most ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.`);
    await this.assertLinks(input);
    const sha256 = createHash("sha256").update(content).digest("hex");

    const [existing] = await db.select().from(documentsTable)
      .where(and(eq(documentsTable.ownerKey, this.scope.ownerKey), eq(documentsTable.sha256, sha256)));
    if (existing) {
      // Files saved before PDF/DOCX reading existed are read now, once, when uploaded again.
      if (existing.extractionStatus === "unsupported" && (isPdfFile(existing.mimeType, existing.filename) || isDocxFile(existing.mimeType, existing.filename) || isImageFile(existing.mimeType, existing.filename))) {
        const retry = await extractText(content, existing.mimeType, existing.filename);
        const analysis = analyzeDocument({ filename: existing.filename, text: retry.text, textOrigin: retry.origin ?? "text" });
        const stored = prepareStorage({ analysis, text: retry.text, status: retry.status, error: retry.error, retentionDays: input.retentionDays });
        return db.transaction(async (tx) => {
          const [updated] = await tx.update(documentsTable).set({
            extractionStatus: stored.extractionStatus, extractionError: stored.extractionError, extractedText: stored.extractedText,
            intelligence: stored.intelligence, retainUntil: stored.retainUntil, updatedAt: new Date(),
          }).where(and(eq(documentsTable.id, existing.id), eq(documentsTable.ownerKey, this.scope.ownerKey))).returning();
          await tx.insert(memoryEventsTable).values({
            ownerKey: this.scope.ownerKey, entityType: "document", entityId: existing.id, action: "updated",
            changes: { extractionStatus: { from: existing.extractionStatus, to: retry.status } },
            source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
          });
          return { document: decodeDocument(updated ?? existing), created: false };
        });
      }
      return { document: decodeDocument(existing), created: false };
    }

    const extraction = await extractText(content, input.mimeType, input.filename);
    const analysis: DocumentIntelligence = analyzeDocument({ filename: input.filename, text: extraction.text, textOrigin: extraction.origin ?? "text" });
    const stored = prepareStorage({ analysis, text: extraction.text, status: extraction.status, error: extraction.error, retentionDays: input.retentionDays });
    return db.transaction(async (tx) => {
      const [document] = await tx.insert(documentsTable).values({
        ownerKey: this.scope.ownerKey,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: content.length,
        sha256,
        source: input.source ?? "upload",
        extractionStatus: stored.extractionStatus,
        extractionError: stored.extractionError,
        extractedText: stored.extractedText,
        intelligence: stored.intelligence,
        retainUntil: stored.retainUntil,
        companyId: input.companyId ?? null,
        employeeId: input.employeeId ?? null,
        applicationId: input.applicationId ?? null,
        taskId: input.taskId ?? null,
      }).returning();
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: document!.id, action: "created",
        changes: { extractionStatus: { from: null, to: stored.extractionStatus } },
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
      // A document uploaded in a conversation is connected to it.
      if (this.scope.conversationId) {
        await tx.insert(documentLinksTable).values({
          ownerKey: this.scope.ownerKey, documentId: document!.id, targetKind: "conversation", targetId: this.scope.conversationId,
        }).onConflictDoNothing();
      }
      return { document: decodeDocument(document!), created: true };
    });
  }

  async list(filters: { query?: string; includeArchived?: boolean; limit?: number; offset?: number } = {}): Promise<DocumentRecord[]> {
    const like = filters.query ? `%${filters.query.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : undefined;
    const rows = await db.select().from(documentsTable).where(and(
      eq(documentsTable.ownerKey, this.scope.ownerKey),
      filters.includeArchived ? undefined : isNull(documentsTable.archivedAt),
      like ? or(ilike(documentsTable.filename, like), ilike(documentsTable.extractedText, like)) : undefined,
    )).orderBy(desc(documentsTable.updatedAt))
      .limit(Math.min(Math.max(filters.limit ?? 50, 1), 100))
      .offset(Math.max(filters.offset ?? 0, 0));
    return rows.map((row) => decodeDocument(row));
  }

  async get(id: string): Promise<DocumentRecord> {
    const [document] = await db.select().from(documentsTable)
      .where(and(eq(documentsTable.id, id), eq(documentsTable.ownerKey, this.scope.ownerKey)));
    if (!document) throw new RecordNotFoundError("Document");
    return decodeDocument(document);
  }

  /**
   * The owner's choice to stop keeping a document's text. The file's details, its
   * category and its audit history stay; the text and the extracted facts are removed.
   */
  async clearText(id: string): Promise<DocumentRecord> {
    const before = await this.get(id);
    const cleared = {
      extractionStatus: "failed" as const,
      extractionError: "The extracted text was cleared at the owner's request.",
      extractedText: null,
      aiSummary: null,
      // Built explicitly, never from the decoded row: spreading it would write a sensitive document's
      // decrypted facts and field values back to the database in clear text.
      intelligence: {
        version: INTELLIGENCE_VERSION,
        classification: (before.intelligence as { classification?: unknown } | null)?.classification ?? null,
        facts: { dates: [], deadlines: [], amounts: [] },
        structured: { fields: {}, missing: [] },
        textOrigin: null,
      },
      updatedAt: new Date(),
    };
    return db.transaction(async (tx) => {
      const [document] = await tx.update(documentsTable).set(cleared)
        .where(and(eq(documentsTable.id, id), eq(documentsTable.ownerKey, this.scope.ownerKey))).returning();
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: id, action: "text_cleared",
        changes: { extractionStatus: { from: before.extractionStatus, to: "failed" } },
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
      return document!;
    });
  }

  /** What this document is connected to, with a readable label for each target. */
  async links(id: string): Promise<DocumentLinkView[]> {
    await this.get(id);
    const rows = await db.select().from(documentLinksTable)
      .where(and(eq(documentLinksTable.documentId, id), eq(documentLinksTable.ownerKey, this.scope.ownerKey)))
      .orderBy(asc(documentLinksTable.createdAt));
    const views: DocumentLinkView[] = [];
    for (const row of rows) {
      let label = row.targetId;
      if (row.targetKind === "document") {
        const [doc] = await db.select({ filename: documentsTable.filename }).from(documentsTable)
          .where(and(eq(documentsTable.id, row.targetId), eq(documentsTable.ownerKey, this.scope.ownerKey)));
        label = doc?.filename ?? "(document no longer exists)";
      } else if (row.targetKind === "memory") {
        const [fact] = await db.select({ content: memoriesTable.content }).from(memoriesTable)
          .where(and(eq(memoriesTable.id, row.targetId), eq(memoriesTable.ownerKey, this.scope.ownerKey)));
        label = fact ? fact.content.slice(0, 120) : "(memory no longer exists)";
      }
      views.push({ id: row.id, kind: row.targetKind, target: row.targetId, label, note: row.note, createdAt: row.createdAt.toISOString() });
    }
    return views;
  }

  /** Connects a document to a project, goal, decision, event, saved memory or another document. */
  async addLink(id: string, raw: unknown): Promise<DocumentLinkView[]> {
    const input = parseInput(documentLinkInput, raw);
    await this.get(id);
    let target = input.target.trim();
    if (input.kind === "memory" || input.kind === "document") {
      if (!UUID.safeParse(target).success) throw new RecordInputError(`A ${input.kind} link needs the ${input.kind}'s id.`);
      target = target.toLowerCase();
      if (input.kind === "document" && target === id.toLowerCase()) throw new RecordInputError("A document cannot be linked to itself.");
      const found = input.kind === "document"
        ? await db.select({ id: documentsTable.id }).from(documentsTable).where(and(eq(documentsTable.id, target), eq(documentsTable.ownerKey, this.scope.ownerKey)))
        : await db.select({ id: memoriesTable.id }).from(memoriesTable).where(and(eq(memoriesTable.id, target), eq(memoriesTable.ownerKey, this.scope.ownerKey)));
      if (found.length === 0) throw new RecordNotFoundError(input.kind === "document" ? "Document" : "Memory");
    } else if (containsSecretValue(target)) {
      throw new RecordInputError("The name must not contain passwords, keys or tokens.");
    }
    await db.transaction(async (tx) => {
      const inserted = await tx.insert(documentLinksTable).values({
        ownerKey: this.scope.ownerKey, documentId: id, targetKind: input.kind, targetId: target, note: input.note ?? null,
      }).onConflictDoNothing().returning({ id: documentLinksTable.id });
      if (inserted.length === 0) return;
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: id, action: "link_added",
        changes: { link: { from: null, to: `${input.kind}: ${target}` } },
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
    });
    return this.links(id);
  }

  async removeLink(id: string, linkId: string): Promise<DocumentLinkView[]> {
    await this.get(id);
    await db.transaction(async (tx) => {
      const removed = await tx.delete(documentLinksTable)
        .where(and(eq(documentLinksTable.id, linkId), eq(documentLinksTable.documentId, id), eq(documentLinksTable.ownerKey, this.scope.ownerKey)))
        .returning({ kind: documentLinksTable.targetKind, target: documentLinksTable.targetId });
      if (removed.length === 0) throw new RecordNotFoundError("Link");
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: id, action: "link_removed",
        changes: { link: { from: `${removed[0]!.kind}: ${removed[0]!.target}`, to: null } },
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
    });
    return this.links(id);
  }

  /** Stores a summary as an AI interpretation, kept apart from the file's own text. Sealed for sensitive documents. */
  async saveSummary(id: string, summary: string): Promise<DocumentRecord> {
    const text = summary.trim();
    if (!text || text.length > 4_000) throw new RecordInputError("The summary must be 1 to 4000 characters.");
    const before = await this.get(id);
    const sensitive = (before.intelligence as { classification?: { sensitivity?: string } } | null)?.classification?.sensitivity === "sensitive";
    if (sensitive && sealingProblem()) {
      throw new RecordInputError("This sensitive document's summary was not saved: the encryption key (JARVIS_TOKEN_KEY) is not set.");
    }
    return db.transaction(async (tx) => {
      const [document] = await tx.update(documentsTable).set({ aiSummary: sensitive ? seal(text) : text, updatedAt: new Date() })
        .where(and(eq(documentsTable.id, id), eq(documentsTable.ownerKey, this.scope.ownerKey))).returning();
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: id, action: "summary_saved",
        changes: { aiSummary: { from: before.aiSummary ? "(earlier summary)" : null, to: "(saved)" } },
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
      return decodeDocument(document!);
    });
  }

  /** The owner sets how long the text is kept (1 to MAX_RETENTION_DAYS days), or null to keep it until removed. */
  async setRetention(id: string, retentionDays: number | null): Promise<DocumentRecord> {
    const before = await this.get(id);
    const retainUntil = retentionDays === null ? null : new Date(Date.now() + retentionDays * 86_400_000);
    return db.transaction(async (tx) => {
      const [document] = await tx.update(documentsTable).set({ retainUntil, updatedAt: new Date() })
        .where(and(eq(documentsTable.id, id), eq(documentsTable.ownerKey, this.scope.ownerKey))).returning();
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: id, action: "retention_changed",
        changes: { retainUntil: { from: before.retainUntil ?? null, to: retainUntil } },
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
      return decodeDocument(document!);
    });
  }

  /** Links a stored document to records (or clears a link with null). */
  async link(id: string, raw: unknown): Promise<DocumentRecord> {
    const links = parseInput(z.object({
      companyId: z.union([UUID, z.null()]).optional(),
      employeeId: z.union([UUID, z.null()]).optional(),
      applicationId: z.union([UUID, z.null()]).optional(),
      taskId: z.union([UUID, z.null()]).optional(),
    }).strict(), raw);
    await this.assertLinks({
      companyId: links.companyId ?? undefined, employeeId: links.employeeId ?? undefined,
      applicationId: links.applicationId ?? undefined, taskId: links.taskId ?? undefined,
    });
    const before = await this.get(id);
    return db.transaction(async (tx) => {
      const [document] = await tx.update(documentsTable).set({ ...links, updatedAt: new Date() })
        .where(and(eq(documentsTable.id, id), eq(documentsTable.ownerKey, this.scope.ownerKey))).returning();
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const [field, value] of Object.entries(links)) {
        const from = before[field as keyof DocumentRecord] ?? null;
        if (from !== value) changes[field] = { from, to: value };
      }
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: id, action: "linked", changes,
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
      return document!;
    });
  }
}
