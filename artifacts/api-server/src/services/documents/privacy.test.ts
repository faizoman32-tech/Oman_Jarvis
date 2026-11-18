import "./sealing-test-key";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db, documentsTable, memoryEventsTable } from "@workspace/db";
import { DocumentStore } from "./index";
import { SENSITIVE_DEFAULT_RETENTION_DAYS, purgeExpiredDocuments, seal, unseal } from "./storage";

const owner = `privacy-${randomUUID()}`;
const store = new DocumentStore({ ownerKey: owner, source: "test" });
const SECRET_LINE = "Blood test: haemoglobin normal. Prescription dosage 500 mg. Clinic follow-up due by 2026-12-01.";
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

async function rawRow(id: string) {
  const [row] = await db.select().from(documentsTable).where(eq(documentsTable.id, id));
  return row!;
}

after(async () => {
  await db.delete(documentsTable).where(eq(documentsTable.ownerKey, owner));
  await db.delete(memoryEventsTable).where(eq(memoryEventsTable.ownerKey, owner));
});

describe("sealing", () => {
  it("seals and opens text, and leaves plain text alone", () => {
    const sealed = seal("secret words");
    assert.ok(sealed.startsWith("enc:"));
    assert.ok(!sealed.includes("secret"), "the sealed form hides the words");
    assert.equal(unseal(sealed), "secret words");
    assert.equal(unseal("plain text"), "plain text");
  });
});

describe("encryption at rest for sensitive documents", () => {
  it("stores a sensitive document's text and facts sealed, and returns them readable", async () => {
    const { document } = await store.register({ filename: "lab-results.txt", mimeType: "text/plain", contentBase64: b64(SECRET_LINE) });
    const raw = await rawRow(document.id);
    assert.ok(raw.extractedText?.startsWith("enc:"), "the database holds sealed text");
    assert.ok(!raw.extractedText?.includes("haemoglobin"), "no readable medical words in the database");
    const sealedIntelligence = JSON.stringify(raw.intelligence);
    assert.ok(!sealedIntelligence.includes("2026-12-01"), "the facts are sealed too");
    // The store returns the document readable to its owner.
    const readable = await store.get(document.id);
    assert.ok(readable.extractedText?.includes("haemoglobin normal"));
    const facts = (readable.intelligence as { facts: { deadlines: Array<{ value: string }> } }).facts;
    assert.ok(facts.deadlines.some((fact) => fact.value === "2026-12-01"));
  });

  it("does not seal standard documents (they stay searchable)", async () => {
    const { document } = await store.register({ filename: "lesson.txt", mimeType: "text/plain", contentBase64: b64("Chapter 2 lesson notes.") });
    const raw = await rawRow(document.id);
    assert.equal(raw.extractedText, "Chapter 2 lesson notes.");
  });

  it("does not store sensitive text at all when the encryption key is missing", async () => {
    const saved = process.env.JARVIS_TOKEN_KEY;
    delete process.env.JARVIS_TOKEN_KEY;
    try {
      // Unique content: an identical file would be recognised as the one already stored.
      const { document } = await store.register({ filename: "lab-nokey.txt", mimeType: "text/plain", contentBase64: b64(`${SECRET_LINE} Case ${randomUUID()}`) });
      assert.equal(document.extractedText, null, "nothing is stored in clear");
      assert.equal(document.extractionStatus, "failed");
      assert.match(document.extractionError ?? "", /encryption key/);
      const raw = await rawRow(document.id);
      assert.ok(!JSON.stringify(raw).includes("haemoglobin"), "no trace of the sensitive text in the row");
    } finally {
      if (saved !== undefined) process.env.JARVIS_TOKEN_KEY = saved;
    }
  });

  it("leaves nothing readable in the database when a sensitive document's text is cleared", async () => {
    const { document } = await store.register({
      filename: "lab-clear.txt", mimeType: "text/plain",
      contentBase64: b64(`Laboratory report. Blood test: haemoglobin normal. Clinic follow-up on 2026-12-01. Case ${randomUUID()}`),
    });
    // Before clearing, the structured follow-up date exists (readable to the owner, sealed in the database).
    const before = (await store.get(document.id)).intelligence as { structured: { fields: { next_visit: { value: string } | null } } };
    assert.equal(before.structured.fields.next_visit?.value, "2026-12-01");
    await store.clearText(document.id);
    const raw = await rawRow(document.id);
    const stored = JSON.stringify(raw);
    assert.ok(!stored.includes("2026-12-01"), "the follow-up date is not left in clear text");
    assert.ok(!stored.includes("haemoglobin"), "no sensitive words are left");
    assert.ok(!stored.includes("sealedFacts"), "no sealed copy is left either");
    assert.equal(raw.extractedText, null);
    const after = await store.get(document.id);
    const intelligence = after.intelligence as { classification: { categoryId: string }; structured: { fields: object } };
    assert.equal(intelligence.classification.categoryId, "health", "the category is kept");
    assert.deepEqual(intelligence.structured.fields, {}, "the field values are gone");
  });

  it("reports a document whose sealed text cannot be opened, instead of guessing", async () => {
    const { document } = await store.register({ filename: "lab-corrupt.txt", mimeType: "text/plain", contentBase64: b64(SECRET_LINE) });
    await db.update(documentsTable).set({ extractedText: "enc:v1.bad.bad.bad" }).where(eq(documentsTable.id, document.id));
    const readable = await store.get(document.id);
    assert.equal(readable.extractedText, null);
    assert.match(readable.extractionError ?? "", /could not be decrypted/);
  });
});

describe("retention", () => {
  it("keeps sensitive documents a year by default and standard documents until removed", async () => {
    const sensitive = (await store.register({ filename: "lab-default.txt", mimeType: "text/plain", contentBase64: b64(SECRET_LINE) })).document;
    const standard = (await store.register({ filename: "notes-default.txt", mimeType: "text/plain", contentBase64: b64("Study notes on cells.") })).document;
    const days = (until: Date | null) => (until ? Math.round((until.getTime() - Date.now()) / 86_400_000) : null);
    assert.equal(days(sensitive.retainUntil), SENSITIVE_DEFAULT_RETENTION_DAYS);
    assert.equal(standard.retainUntil, null);
  });

  it("uses the retention the owner chooses on upload", async () => {
    const { document } = await store.register({ filename: "week-note.txt", mimeType: "text/plain", contentBase64: b64("Short lived note."), retentionDays: 7 });
    const days = Math.round((document.retainUntil!.getTime() - Date.now()) / 86_400_000);
    assert.equal(days, 7);
  });

  it("the owner can change retention, and the change is recorded", async () => {
    const { document } = await store.register({ filename: "change-retention.txt", mimeType: "text/plain", contentBase64: b64("Some study text.") });
    const updated = await store.setRetention(document.id, 30);
    assert.ok(updated.retainUntil, "retention is set");
    const cleared = await store.setRetention(document.id, null);
    assert.equal(cleared.retainUntil, null);
    const events = await db.select().from(memoryEventsTable).where(eq(memoryEventsTable.entityId, document.id));
    assert.equal(events.filter((event) => event.action === "retention_changed").length, 2);
  });

  it("removes text, facts and summary once the retention period has ended, and keeps the record", async () => {
    const { document } = await store.register({ filename: "expired.txt", mimeType: "text/plain", contentBase64: b64("Old study text to remove.") });
    await db.update(documentsTable).set({ retainUntil: new Date(Date.now() - 1000), aiSummary: "old summary" }).where(eq(documentsTable.id, document.id));
    const purged = await purgeExpiredDocuments(new Date());
    assert.ok(purged >= 1);
    const after = await store.get(document.id);
    assert.equal(after.extractedText, null);
    assert.equal(after.aiSummary, null);
    assert.equal(after.extractionStatus, "failed");
    assert.match(after.extractionError ?? "", /retention period/);
    assert.equal(after.filename, "expired.txt", "the file's record stays");
    const events = await db.select().from(memoryEventsTable).where(eq(memoryEventsTable.entityId, document.id));
    assert.ok(events.some((event) => event.action === "retention_purged"), "the removal is in the history");
  });

  it("does not remove documents whose retention has not ended", async () => {
    const { document } = await store.register({ filename: "still-kept.txt", mimeType: "text/plain", contentBase64: b64("Keep me.") });
    await db.update(documentsTable).set({ retainUntil: new Date(Date.now() + 86_400_000) }).where(eq(documentsTable.id, document.id));
    await purgeExpiredDocuments(new Date());
    assert.equal((await store.get(document.id)).extractedText, "Keep me.");
  });
});
