import "../documents/sealing-test-key";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { db, documentLinksTable, documentsTable, memoryEventsTable } from "@workspace/db";
import { DocumentStore } from "../documents";
import { analyzeDocument, classifyDocument, registerDocumentCategory } from "../documents/intelligence";
import { RecallService } from "../recall";
import { RecordInputError, RecordNotFoundError } from "../records";
import { documentPassagesTool, saveDocumentSummaryTool, summarizeDocumentLocallyTool } from "./document-ai-tools";
import { clearDocumentTextTool, compareDocumentsTool, documentOverviewTool, linkDocumentTool, setDocumentRetentionTool } from "./document-tools";
import type { ToolExecutionContext } from "./types";

const owner = `doc-knowledge-${randomUUID()}`;
const other = `${owner}-other`;
const store = new DocumentStore({ ownerKey: owner, source: "test" });
const context: ToolExecutionContext = { scope: { ownerKey: owner, clientOwnerKey: owner } };
const otherContext: ToolExecutionContext = { scope: { ownerKey: other, clientOwnerKey: other } };
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const save = async (filename: string, content: string, target: DocumentStore = store) =>
  (await target.register({ filename, mimeType: "text/plain", contentBase64: b64(content) })).document;

after(async () => {
  for (const key of [owner, other]) {
    await db.delete(documentsTable).where(eq(documentsTable.ownerKey, key));
    await db.delete(memoryEventsTable).where(eq(memoryEventsTable.ownerKey, key));
  }
});

describe("structured extraction and missing information", () => {
  it("fills a finance statement's fields, preferring the total over a plain balance", () => {
    const result = analyzeDocument({ filename: "stmt.txt", text: "Bank statement. Opening balance AED 12,450.00. Total amount due AED 3,200.50. Payment due by 2026-12-05." });
    assert.equal(result.structured.fields.total_due?.value, "AED 3,200.50");
    assert.equal(result.structured.fields.due_date?.value, "2026-12-05");
    assert.deepEqual(result.structured.missing, []);
    assert.ok(result.structured.fields.total_due!.excerpt.includes("Total amount due"), "the source is kept");
  });

  it("reports a field the document does not show, instead of guessing", () => {
    const result = analyzeDocument({ filename: "stmt.txt", text: "Bank statement. Balance AED 900." });
    assert.equal(result.structured.fields.total_due?.value, "AED 900");
    assert.equal(result.structured.fields.due_date, null);
    assert.deepEqual(result.structured.missing, ["due_date"]);
  });

  it("reads an identity document's date of birth and expiry as separate fields", () => {
    const result = analyzeDocument({ filename: "passport.txt", text: "PASSPORT. Nationality: Jordanian. Date of birth: 04 Mar 1988. Date of expiry: 2031-06-30" });
    assert.equal(result.structured.fields.date_of_birth?.value, "1988-03-04");
    assert.equal(result.structured.fields.expiry?.value, "2031-06-30");
    assert.ok(!result.facts.deadlines.some((fact) => fact.value === "1988-03-04"), "a date of birth is not a deadline");
  });

  it("reads a contract's salary and reports the start and end dates it does not give", () => {
    const result = analyzeDocument({ filename: "offer.txt", text: "Employment contract between the employer and the candidate. Salary: AED 9,000 per month. Clause 4 lists responsibilities." });
    assert.equal(result.classification.categoryId, "business_career");
    assert.equal(result.structured.fields.salary?.value, "AED 9,000");
    assert.deepEqual(result.structured.missing, ["start_date", "end_date"]);
  });

  it("reads a medical follow-up date and a study assignment's due date", () => {
    const health = analyzeDocument({ filename: "lab.txt", text: "Laboratory report. Blood test normal. Clinic follow-up on 2026-12-01." });
    assert.equal(health.structured.fields.next_visit?.value, "2026-12-01");
    const lesson = analyzeDocument({ filename: "ch3.txt", text: "Chapter 3 lesson. The course assignment is due on 15/03/2026." });
    assert.equal(lesson.structured.fields.due_date?.value, "2026-03-15");
  });

  it("supports a new category's fields without changing the pipeline", () => {
    registerDocumentCategory({
      id: "warranty", label: "Warranty", sensitivity: "standard", cues: ["warranty"],
      fields: [{ name: "coverage_ends", label: "Coverage ends", kind: "date", labels: ["ends on", "expires"] }],
      guidance: "Say what is covered and until when.",
    });
    const result = analyzeDocument({ filename: "card.txt", text: "Warranty card. Warranty coverage ends on 2028-01-31." });
    assert.equal(result.classification.categoryId, "warranty");
    assert.equal(result.structured.fields.coverage_ends?.value, "2028-01-31");
    assert.throws(() => registerDocumentCategory({ id: "bad_fields", label: "x", sensitivity: "standard", cues: ["x"], fields: [{ name: "Bad Name", label: "x", kind: "date", labels: ["x"] }] }), /Invalid field name/);
    assert.throws(() => registerDocumentCategory({ id: "no_labels", label: "x", sensitivity: "standard", cues: ["x"], fields: [{ name: "ok_name", label: "x", kind: "date", labels: [] }] }), /at least one label/);
  });
});

describe("context-aware classification", () => {
  it("lets a document's title decide what it is when the body mentions other topics", () => {
    const text = `INVOICE\nTotal amount due AED 500\n${"x ".repeat(200)} lesson course chapter exercise.`;
    assert.equal(classifyDocument({ filename: "doc.txt", text }).categoryId, "finance");
  });

  it("gives the owner the processing guidance for the kind of document", async () => {
    const document = await save("contract.txt", "Employment contract between the employer and the candidate. Salary: AED 9,000 per month.");
    const overview = await documentOverviewTool.execute({ documentId: document.id }, context) as { processingGuidance: string; fields: { missing: string[] } };
    assert.match(overview.processingGuidance, /Identify the parties/);
    assert.deepEqual(overview.fields.missing, ["start_date", "end_date"]);
  });
});

describe("question answering over a document", () => {
  const filler = (word: string) => `${word} filler sentence about nothing in particular. `.repeat(40);

  it("finds the passage that answers a question, with where it came from", async () => {
    const body = `${filler("Intro")}The final exam takes place in room B12 on Monday morning. ${filler("Outro")}`;
    const document = await save("course-guide.txt", `Course guide. ${body}`);
    const result = await documentPassagesTool.execute({ documentId: document.id, question: "Where is the final exam?" }, context) as {
      available: boolean; passages: Array<{ offset: number; text: string }>;
    };
    assert.equal(result.available, true);
    assert.ok(result.passages[0]!.text.includes("room B12"), "the top passage holds the answer");
    assert.equal(typeof result.passages[0]!.offset, "number");
  });

  it("says plainly when the document does not answer the question", async () => {
    const document = await save("plain-lesson.txt", "Lesson on cells. Cells divide by mitosis and meiosis.");
    const result = await documentPassagesTool.execute({ documentId: document.id, question: "quantum chromodynamics" }, context) as { passages: unknown[]; note: string };
    assert.deepEqual(result.passages, []);
    assert.match(result.note, /does not answer it/);
  });

  it("answers a sensitive document's question with field values only, never passages", async () => {
    const document = await save("lab-follow.txt", "Laboratory report. Blood test: haemoglobin normal. Clinic follow-up on 2026-12-01.");
    const result = await documentPassagesTool.execute({ documentId: document.id, question: "When is my follow-up?" }, context) as {
      available: boolean; passages?: unknown; fields: { next_visit?: { value: string; excerpt: string } };
    };
    assert.equal(result.available, false);
    assert.equal(result.passages, undefined);
    assert.equal(result.fields.next_visit?.value, "2026-12-01");
    assert.equal(JSON.stringify(result).includes("haemoglobin"), false);
  });

  it("will not answer for another owner's document", async () => {
    const document = await save("owner-only.txt", "Course notes only the owner may read.");
    await assert.rejects(async () => documentPassagesTool.execute({ documentId: document.id, question: "what notes" }, otherContext), /No saved document has that id/);
  });
});

describe("summaries", () => {
  it("builds a local summary from the document's own central sentences, in order", async () => {
    const sentences = [
      "Cell division is the process by which a cell copies itself into two cells.",
      "Mitosis produces two identical cells and is used for growth and repair in the body.",
      "Meiosis produces four different cells and is used to make sex cells for reproduction.",
      "The cell cycle has phases that prepare the cell and then divide the cell.",
      "Unrelated aside about the weather being rather pleasant on the day of the lecture.",
      "During division the cell copies its chromosomes so each new cell receives a full set.",
      "Errors in cell division can lead to cells that grow in an uncontrolled way.",
    ];
    const text = sentences.join(" ");
    const document = await save("cell-division.txt", text);
    const result = await summarizeDocumentLocallyTool.execute({ documentId: document.id }, context) as {
      method: string; sentences: Array<{ offset: number; text: string }>;
    };
    assert.equal(result.method, "extractive");
    assert.ok(result.sentences.length > 0 && result.sentences.length <= 6);
    assert.ok(result.sentences.every((sentence) => text.includes(sentence.text)), "only the document's own sentences");
    assert.deepEqual(result.sentences.map((s) => s.offset), [...result.sentences.map((s) => s.offset)].sort((a, b) => a - b), "original order");
  });

  it("gives a sensitive document's summary as category and fields only", async () => {
    const document = await save("lab-summary.txt", "Laboratory report. The blood test result is within the normal range for this patient. Clinic follow-up on 2026-12-01.");
    const result = await summarizeDocumentLocallyTool.execute({ documentId: document.id }, context) as Record<string, unknown>;
    assert.equal(result.method, "facts");
    assert.equal(result.sentences, undefined);
    assert.equal(JSON.stringify(result).includes("normal range"), false);
  });

  it("saves a summary only with approval, labelled as an AI interpretation", async () => {
    assert.equal(saveDocumentSummaryTool.permission, "confirmation_required");
    assert.match(saveDocumentSummaryTool.approvalPreview!({ documentId: randomUUID(), summary: "A short summary." }).summary, /may be wrong/);
    const document = await save("to-summarise.txt", "Lesson on photosynthesis in plants.");
    const result = await saveDocumentSummaryTool.execute({ documentId: document.id, summary: "Explains photosynthesis." }, context) as { saved: boolean };
    assert.equal(result.saved, true);
    assert.equal((await store.get(document.id)).aiSummary, "Explains photosynthesis.");
    const events = await db.select().from(memoryEventsTable).where(eq(memoryEventsTable.entityId, document.id));
    assert.ok(events.some((event) => event.action === "summary_saved"));
  });

  it("seals the saved summary of a sensitive document in the database", async () => {
    const document = await save("lab-sealed-summary.txt", "Laboratory report for a patient. Blood test normal. Prescription dosage 20 mg.");
    await saveDocumentSummaryTool.execute({ documentId: document.id, summary: "Normal blood test; one prescription." }, context);
    const [raw] = await db.select().from(documentsTable).where(eq(documentsTable.id, document.id));
    assert.ok(raw!.aiSummary?.startsWith("enc:"));
    assert.equal((await store.get(document.id)).aiSummary, "Normal blood test; one prescription.");
  });

  it("refuses an empty or oversized summary, and another owner's document", async () => {
    assert.throws(() => saveDocumentSummaryTool.inputSchema.parse({ documentId: randomUUID(), summary: "  " }), RecordInputError);
    assert.throws(() => saveDocumentSummaryTool.inputSchema.parse({ documentId: randomUUID(), summary: "x".repeat(4001) }), /1 to 4000/);
    const document = await save("not-yours.txt", "Lesson text.");
    await assert.rejects(async () => saveDocumentSummaryTool.execute({ documentId: document.id, summary: "x" }, otherContext), /No saved document has that id/);
  });
});

describe("comparison by field", () => {
  it("flags the same field with different values in two documents", async () => {
    const first = await save("stmt-a.txt", "Bank statement. Total amount due AED 3,200.50. Payment due by 2026-12-05.");
    const second = await save("stmt-b.txt", "Bank statement. Total amount due AED 3,500.00. Payment due by 2026-12-05.");
    const result = await compareDocumentsTool.execute({ documentIds: [first.id, second.id] }, context) as {
      conflicts: Array<{ kind: string; label: string; values: Array<{ value: string }> }>;
    };
    const conflict = result.conflicts.find((entry) => entry.kind === "field" && entry.label === "total_due");
    assert.ok(conflict, "the two totals are flagged");
    assert.deepEqual(conflict!.values.map((entry) => entry.value).sort(), ["AED 3,200.50", "AED 3,500.00"]);
    assert.ok(!result.conflicts.some((entry) => entry.kind === "field" && entry.label === "due_date"), "the matching due dates are not flagged");
  });
});

describe("knowledge links", () => {
  it("connects a document to a project, finds it by that project, and shows the link as related", async () => {
    assert.equal(linkDocumentTool.permission, "confirmation_required");
    const document = await save("rollout-plan.txt", "Plan for the rollout. Milestones and owners listed below.");
    await linkDocumentTool.execute({ documentId: document.id, kind: "project", target: "Falcon rollout", note: "Main plan" }, context);
    await linkDocumentTool.execute({ documentId: document.id, kind: "project", target: "Falcon rollout" }, context);
    const links = await store.links(document.id);
    assert.equal(links.filter((link) => link.kind === "project").length, 1, "linking twice makes one link");
    const recall = new RecallService({ memoryOwnerKey: owner, clientOwnerKey: owner });
    const found = await recall.recall({ query: "Falcon", categories: ["documents"], limit: 10 });
    const item = found.items.find((entry) => entry.title === "Document: rollout-plan.txt");
    assert.ok(item, "found by the project name");
    assert.ok(item!.related?.includes("project: Falcon rollout"));
    const overview = await documentOverviewTool.execute({ documentId: document.id }, context) as { links: Array<{ kind: string; label: string }> };
    assert.deepEqual(overview.links.map((link) => `${link.kind}: ${link.label}`), ["project: Falcon rollout"]);
  });

  it("connects two documents, shows the other's filename, and refuses self-links and unknown targets", async () => {
    const first = await save("spec-v1.txt", "Specification version one for the API.");
    const second = await save("spec-v2.txt", "Specification version two for the API.");
    const links = await store.addLink(first.id, { kind: "document", target: second.id });
    assert.equal(links[0]!.label, "spec-v2.txt");
    await assert.rejects(store.addLink(first.id, { kind: "document", target: first.id }), /itself/);
    await assert.rejects(store.addLink(first.id, { kind: "document", target: randomUUID() }), RecordNotFoundError);
    await assert.rejects(store.addLink(first.id, { kind: "memory", target: "not-an-id" }), /id/);
    await assert.rejects(store.addLink(first.id, { kind: "memory", target: randomUUID() }), RecordNotFoundError);
    await assert.rejects(store.addLink(first.id, { kind: "project", target: "password: hunter2 and token abc" }), RecordInputError);
  });

  it("refuses to link another owner's document", async () => {
    const mine = await save("mine.txt", "Lesson text of mine.");
    const foreign = new DocumentStore({ ownerKey: other, source: "test" });
    const theirs = await save("theirs.txt", "Lesson text that belongs to someone else.", foreign);
    await assert.rejects(store.addLink(mine.id, { kind: "document", target: theirs.id }), RecordNotFoundError);
    await assert.rejects(foreign.links(mine.id), RecordNotFoundError);
  });

  it("links a document uploaded in a chat to that conversation, and lets the owner remove a link", async () => {
    const conversationId = randomUUID();
    const inChat = new DocumentStore({ ownerKey: owner, source: "test", conversationId });
    const document = await save("chat-upload.txt", "Study notes uploaded in a chat.", inChat);
    const links = await store.links(document.id);
    assert.deepEqual(links.map((link) => [link.kind, link.target]), [["conversation", conversationId]]);
    const after = await store.removeLink(document.id, links[0]!.id);
    assert.deepEqual(after, []);
    await assert.rejects(store.removeLink(document.id, randomUUID()), RecordNotFoundError);
    const events = await db.select().from(memoryEventsTable).where(and(eq(memoryEventsTable.entityId, document.id), eq(memoryEventsTable.action, "link_removed")));
    assert.equal(events.length, 1);
  });

  it("removes a document's links when the document is deleted", async () => {
    const document = await save("to-delete.txt", "Notes to delete soon.");
    await store.addLink(document.id, { kind: "goal", target: "Finish the course" });
    await db.delete(documentsTable).where(eq(documentsTable.id, document.id));
    const left = await db.select().from(documentLinksTable).where(eq(documentLinksTable.documentId, document.id));
    assert.equal(left.length, 0);
  });
});

describe("owner controls through the assistant", () => {
  it("changes how long a document is kept, only with approval", async () => {
    assert.equal(setDocumentRetentionTool.permission, "confirmation_required");
    const document = await save("keep-for-a-month.txt", "Lesson notes to keep for a month.");
    assert.match(setDocumentRetentionTool.approvalPreview!({ documentId: document.id, retentionDays: 30 }).summary, /30 days/);
    const kept = await setDocumentRetentionTool.execute({ documentId: document.id, retentionDays: 30 }, context) as { keptUntil: string };
    const days = Math.round((Date.parse(kept.keptUntil) - Date.now()) / 86_400_000);
    assert.equal(days, 30);
    const forever = await setDocumentRetentionTool.execute({ documentId: document.id, retentionDays: null }, context) as { keptUntil: string | null };
    assert.equal(forever.keptUntil, null);
  });

  it("refuses retention periods outside 1 to 3650 days", () => {
    for (const retentionDays of [0, 3651, 1.5, "30"]) {
      assert.throws(() => setDocumentRetentionTool.inputSchema.parse({ documentId: randomUUID(), retentionDays }), RecordInputError);
    }
  });

  it("removes a document's text, only with approval, and keeps the record", async () => {
    assert.equal(clearDocumentTextTool.permission, "confirmation_required");
    assert.match(clearDocumentTextTool.approvalPreview!({ documentId: randomUUID() }).summary, /cannot be undone/);
    const document = await save("clear-me.txt", "Study notes that the owner wants removed.");
    const result = await clearDocumentTextTool.execute({ documentId: document.id }, context) as { textRemoved: boolean };
    assert.equal(result.textRemoved, true);
    const after = await store.get(document.id);
    assert.equal(after.extractedText, null);
    assert.equal(after.filename, "clear-me.txt");
  });

  it("will not change or clear another owner's document", async () => {
    const document = await save("only-mine.txt", "Notes only the owner controls.");
    await assert.rejects(async () => setDocumentRetentionTool.execute({ documentId: document.id, retentionDays: 1 }, otherContext), /No saved document has that id/);
    await assert.rejects(async () => clearDocumentTextTool.execute({ documentId: document.id }, otherContext), /No saved document has that id/);
    assert.equal((await store.get(document.id)).extractedText, "Notes only the owner controls.");
  });
});
