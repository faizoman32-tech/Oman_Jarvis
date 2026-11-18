import "../documents/sealing-test-key";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { db, documentsTable, memoryEventsTable } from "@workspace/db";
import { DocumentStore, extractText } from "../documents";
import { RecallService } from "../recall";
import { RecordNotFoundError } from "../records";
import { compareDocumentsTool, documentOverviewTool, documentTextTool, DOCUMENT_TEXT_PAGE_CHARS } from "./document-tools";
import type { ToolExecutionContext } from "./types";

const owner = `doc-tools-${randomUUID()}`;
const other = `${owner}-other`;
const store = new DocumentStore({ ownerKey: owner, source: "test" });
const context: ToolExecutionContext = { scope: { ownerKey: owner, clientOwnerKey: owner } };
const otherContext: ToolExecutionContext = { scope: { ownerKey: other, clientOwnerKey: other } };

const text = (content: string) => Buffer.from(content, "utf8").toString("base64");
async function save(filename: string, content: string) {
  return (await store.register({ filename, mimeType: "text/plain", contentBase64: text(content) })).document;
}

after(async () => {
  for (const key of [owner, other]) {
    await db.delete(documentsTable).where(eq(documentsTable.ownerKey, key));
    await db.delete(memoryEventsTable).where(eq(memoryEventsTable.ownerKey, key));
  }
});

describe("document text tool", () => {
  it("returns one page of a long standard document, and the next offset to continue", async () => {
    const long = "Lesson paragraph. ".repeat(1000).trim();
    const document = await save("long-lesson.txt", long);
    const first = await documentTextTool.execute({ documentId: document.id }, context) as { available: boolean; text: string; nextOffset: number | null; totalChars: number };
    assert.equal(first.available, true);
    assert.equal(first.text.length, DOCUMENT_TEXT_PAGE_CHARS);
    assert.equal(first.nextOffset, DOCUMENT_TEXT_PAGE_CHARS);
    assert.equal(first.totalChars, long.length);
    const second = await documentTextTool.execute({ documentId: document.id, offset: first.nextOffset! }, context) as { text: string };
    assert.equal(second.text, long.slice(DOCUMENT_TEXT_PAGE_CHARS, DOCUMENT_TEXT_PAGE_CHARS * 2));
  });

  it("never returns the text of a sensitive document, only the reason", async () => {
    const document = await save("passport-scan.txt", "PASSPORT. Nationality: Jordanian. Date of birth: 04 Mar 1988. Passport number: K4417782.");
    const result = await documentTextTool.execute({ documentId: document.id }, context) as { available: boolean; text?: string; reason: string };
    assert.equal(result.available, false);
    assert.equal(result.text, undefined);
    assert.match(result.reason, /not sent to the model/);
  });

  it("another owner cannot read a document's text", async () => {
    const document = await save("private-lesson.txt", "Only the owner may read this.");
    await assert.rejects(async () => documentTextTool.execute({ documentId: document.id }, otherContext), /No saved document has that id/);
  });

  it("rejects an offset that is not a whole number", () => {
    assert.throws(() => documentTextTool.inputSchema.parse({ documentId: randomUUID(), offset: -1 }), /offset/);
  });
});

describe("document comparison", () => {
  it("sets the facts of two documents side by side and flags a deadline that disagrees", async () => {
    const first = await save("statement-a.txt", "Bank statement. Payment due by 2026-12-05. Total amount due AED 3,200.50.");
    const second = await save("statement-b.txt", "Bank statement. Payment due by 2026-12-20. Total amount due AED 3,200.50.");
    const result = await compareDocumentsTool.execute({ documentIds: [first.id, second.id] }, context) as {
      documents: Array<{ documentId: string; category: string }>; conflicts: Array<{ kind: string; label: string; values: Array<{ value: string }> }>;
      categoriesDiffer: boolean;
    };
    assert.equal(result.documents.length, 2);
    assert.equal(result.documents[0]!.category, "Finance");
    const deadlineConflict = result.conflicts.find((conflict) => conflict.kind === "deadline");
    assert.ok(deadlineConflict, "the differing payment deadlines are flagged");
    assert.deepEqual(deadlineConflict!.values.map((entry) => entry.value).sort(), ["2026-12-05", "2026-12-20"]);
    assert.ok(!result.conflicts.some((conflict) => conflict.kind === "amount"), "the identical amounts are not flagged");
    assert.equal(result.categoriesDiffer, false);
  });

  it("refuses fewer than two documents, repeats, and unknown ids", async () => {
    const document = await save("single.txt", "Lesson notes on cells.");
    assert.throws(() => compareDocumentsTool.inputSchema.parse({ documentIds: [document.id] }), /2 to 5/);
    assert.throws(() => compareDocumentsTool.inputSchema.parse({ documentIds: [document.id, document.id] }), /only once/);
    await assert.rejects(async () => compareDocumentsTool.execute({ documentIds: [document.id, randomUUID()] }, context), /No saved document has that id/);
  });

  it("compares sensitive documents by their facts only", async () => {
    const medical = await save("lab-results.txt", "Laboratory report. Blood test: haemoglobin normal. Clinic follow-up due by 2026-12-01.");
    const lesson = await save("lesson-plan.txt", "Lesson plan: chapter 2 is due by 2026-12-02.");
    const result = await compareDocumentsTool.execute({ documentIds: [medical.id, lesson.id] }, context) as { documents: Array<Record<string, unknown>> };
    assert.equal(JSON.stringify(result).includes("haemoglobin"), false, "no sensitive text appears in the comparison");
  });
});

describe("knowledge and search", () => {
  it("finds a document by its category, not only its words", async () => {
    await save("q3-report.txt", "Quarterly summary of activity for the team.");
    await save("bank-april.txt", "Bank statement for April. Closing balance AED 900.");
    const recall = new RecallService({ memoryOwnerKey: owner, clientOwnerKey: owner });
    const found = await recall.recall({ query: "finance", categories: ["documents"], limit: 10 });
    assert.ok(found.items.some((item) => item.title === "Document: bank-april.txt"), "the finance document is found by its category");
  });

  it("withholds the text of a sensitive document from recall results", async () => {
    await save("lab-report-recall.txt", "Laboratory report. Blood test: haemoglobin normal.");
    const recall = new RecallService({ memoryOwnerKey: owner, clientOwnerKey: owner });
    // Found by its category, never by its sensitive words: that text is encrypted in the database and not searchable.
    const found = await recall.recall({ query: "health", categories: ["documents"], limit: 10 });
    const item = found.items.find((entry) => entry.title === "Document: lab-report-recall.txt");
    assert.ok(item, "the document is found by its category");
    assert.match(item!.snippet, /Sensitive document/);
    assert.equal(item!.snippet.includes("haemoglobin"), false, "the sensitive text is not in the recall snippet");
    const byWord = await recall.recall({ query: "haemoglobin", categories: ["documents"], limit: 10 });
    assert.equal(byWord.items.some((entry) => entry.title === "Document: lab-report-recall.txt"), false, "its words are not searchable");
  });
});

describe("universal extraction and clearing", () => {
  it("reads source and config files, which are text", async () => {
    const result = await extractText(Buffer.from("export function add(a: number, b: number) { return a + b; }"), "application/octet-stream", "math.ts");
    assert.equal(result.status, "extracted");
    assert.match(result.text ?? "", /export function add/);
  });

  it("never reads .env files, which hold secrets", async () => {
    const result = await extractText(Buffer.from("DATABASE_URL=postgres://x"), "application/octet-stream", "app.env");
    assert.equal(result.status, "unsupported");
  });

  it("clears the text at the owner's request and keeps the record and its history", async () => {
    const document = await save("to-clear.txt", "Payment due by 2026-12-05 for the invoice.");
    const cleared = await store.clearText(document.id);
    assert.equal(cleared.extractedText, null);
    assert.equal(cleared.extractionStatus, "failed");
    const overview = await documentOverviewTool.execute({ documentId: document.id }, context) as { deadlines: unknown[] };
    assert.equal(overview.deadlines.length, 0, "the extracted facts are gone too");
    const events = await db.select().from(memoryEventsTable).where(and(eq(memoryEventsTable.ownerKey, owner), eq(memoryEventsTable.entityId, document.id)));
    assert.ok(events.some((event) => event.action === "text_cleared"), "the clearing is recorded in the history");
    await assert.rejects(store.get(randomUUID()), RecordNotFoundError);
  });
});
