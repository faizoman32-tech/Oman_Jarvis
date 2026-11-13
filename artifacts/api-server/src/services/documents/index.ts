import { createHash } from "node:crypto";
import { and, desc, eq, ilike, isNull, or } from "drizzle-orm";
import { z } from "zod/v4";
import {
  applicationsTable,
  companiesTable,
  db,
  documentsTable,
  employeesTable,
  memoryEventsTable,
  tasksTable,
  type DocumentRecord,
  type ExtractionStatus,
} from "@workspace/db";
import { parseInput, RecordInputError, RecordNotFoundError, type RecordScope } from "../records";
import { redactSecrets } from "../security/secrets";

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
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|json|eml|log)$/i;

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
}).strict();
export type DocumentUploadInput = z.infer<typeof documentUploadInput>;

type Extraction = { status: ExtractionStatus; text: string | null; error: string | null };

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

async function extractPdf(content: Buffer, timeoutMs: number): Promise<Extraction> {
  // Check the bytes, not just the name or type the uploader claimed.
  if (content.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return { status: "failed", text: null, error: "The file is not a valid PDF, so it could not be read." };
  }
  try {
    const { extractText: extractPdfText } = await import("unpdf");
    const { text, totalPages } = await withTimeout(extractPdfText(new Uint8Array(content), { mergePages: true }), timeoutMs);
    const result = finishText(
      text,
      `No text was found in this ${totalPages}-page PDF. It is probably a scanned image; OCR is not available, so its content was not read.`,
    );
    return result;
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
export async function extractText(content: Buffer, mimeType: string, filename: string, timeoutMs = PARSE_TIMEOUT_MS): Promise<Extraction> {
  if (isPdfFile(mimeType, filename)) return extractPdf(content, timeoutMs);
  if (isDocxFile(mimeType, filename)) return extractDocx(content, timeoutMs);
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
      if (existing.extractionStatus === "unsupported" && (isPdfFile(existing.mimeType, existing.filename) || isDocxFile(existing.mimeType, existing.filename))) {
        const retry = await extractText(content, existing.mimeType, existing.filename);
        return db.transaction(async (tx) => {
          const [updated] = await tx.update(documentsTable).set({
            extractionStatus: retry.status, extractionError: retry.error, extractedText: retry.text, updatedAt: new Date(),
          }).where(and(eq(documentsTable.id, existing.id), eq(documentsTable.ownerKey, this.scope.ownerKey))).returning();
          await tx.insert(memoryEventsTable).values({
            ownerKey: this.scope.ownerKey, entityType: "document", entityId: existing.id, action: "updated",
            changes: { extractionStatus: { from: existing.extractionStatus, to: retry.status } },
            source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
          });
          return { document: updated ?? existing, created: false };
        });
      }
      return { document: existing, created: false };
    }

    const extraction = await extractText(content, input.mimeType, input.filename);
    return db.transaction(async (tx) => {
      const [document] = await tx.insert(documentsTable).values({
        ownerKey: this.scope.ownerKey,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: content.length,
        sha256,
        source: input.source ?? "upload",
        extractionStatus: extraction.status,
        extractionError: extraction.error,
        extractedText: extraction.text,
        companyId: input.companyId ?? null,
        employeeId: input.employeeId ?? null,
        applicationId: input.applicationId ?? null,
        taskId: input.taskId ?? null,
      }).returning();
      await tx.insert(memoryEventsTable).values({
        ownerKey: this.scope.ownerKey, entityType: "document", entityId: document!.id, action: "created",
        changes: { extractionStatus: { from: null, to: extraction.status } },
        source: this.scope.source, conversationId: this.scope.conversationId ?? null, runId: this.scope.runId ?? null,
      });
      return { document: document!, created: true };
    });
  }

  async list(filters: { query?: string; includeArchived?: boolean; limit?: number; offset?: number } = {}): Promise<DocumentRecord[]> {
    const like = filters.query ? `%${filters.query.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : undefined;
    return db.select().from(documentsTable).where(and(
      eq(documentsTable.ownerKey, this.scope.ownerKey),
      filters.includeArchived ? undefined : isNull(documentsTable.archivedAt),
      like ? or(ilike(documentsTable.filename, like), ilike(documentsTable.extractedText, like)) : undefined,
    )).orderBy(desc(documentsTable.updatedAt))
      .limit(Math.min(Math.max(filters.limit ?? 50, 1), 100))
      .offset(Math.max(filters.offset ?? 0, 0));
  }

  async get(id: string): Promise<DocumentRecord> {
    const [document] = await db.select().from(documentsTable)
      .where(and(eq(documentsTable.id, id), eq(documentsTable.ownerKey, this.scope.ownerKey)));
    if (!document) throw new RecordNotFoundError("Document");
    return document;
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
