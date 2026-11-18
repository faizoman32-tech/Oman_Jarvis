import { strict as assert } from "node:assert";
import { once } from "node:events";
import { request as httpRequest, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { inArray } from "drizzle-orm";
import pino from "pino";
import {
  applicationsTable,
  companiesTable,
  db,
  documentsTable,
  employeesTable,
  memoriesTable,
  memoryEventsTable,
  tasksTable,
} from "@workspace/db";
import { createApp } from "../app";
import { registerApiKey, revokeApiKey } from "../middlewares/auth";
import { memoryOwnerKeyFor } from "../services/memory";

let server: Server;
let baseUrl = "";
const keyA = `jarvis_records_a_${randomUUID()}`;
const keyB = `jarvis_records_b_${randomUUID()}`;
const clientA = `records-a-${randomUUID()}`;
const clientB = `records-b-${randomUUID()}`;
const owners = [memoryOwnerKeyFor(clientA), memoryOwnerKeyFor(clientB)];

before(async () => {
  registerApiKey(keyA, clientA, ["memory"]);
  registerApiKey(keyB, clientB, ["memory"]);
  server = createApp(pino({ enabled: false })).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  revokeApiKey(keyA);
  revokeApiKey(keyB);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.delete(documentsTable).where(inArray(documentsTable.ownerKey, owners));
  await db.delete(tasksTable).where(inArray(tasksTable.ownerKey, owners));
  await db.delete(applicationsTable).where(inArray(applicationsTable.ownerKey, owners));
  await db.delete(employeesTable).where(inArray(employeesTable.ownerKey, owners));
  await db.delete(companiesTable).where(inArray(companiesTable.ownerKey, owners));
  await db.delete(memoryEventsTable).where(inArray(memoryEventsTable.ownerKey, owners));
  await db.delete(memoriesTable).where(inArray(memoriesTable.ownerKey, owners));
});

/** fetch() ignores a custom Host header, so use node:http to look like a non-local client. */
function statusWithForeignHost(path: string): Promise<number> {
  const { port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers: { host: "jarvis.example" } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}

async function api(key: string | null, method: string, path: string, body?: unknown) {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(key ? { "X-API-Key": key } : { Host: "jarvis.example" }) },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> & Array<Record<string, unknown>> : null };
}

describe("records API", () => {
  it("creates, lists, corrects with history, archives and deletes with confirmation", async () => {
    const company = await api(keyA, "POST", "/records/companies", { name: "Gulf Star Trading", tradeLicenceNumber: "DED-1" });
    assert.equal(company.status, 201);
    const companyId = (company.body!.record as { id: string }).id;
    const employee = await api(keyA, "POST", "/records/employees", { fullName: "Meera Nair", companyName: "Gulf Star Trading", visaExpiry: "2027-05-01" });
    assert.equal(employee.status, 201);
    assert.deepEqual((employee.body!.record as { related: unknown[] }).related, [{ kind: "company", id: companyId, label: "Gulf Star Trading" }]);

    const listed = await api(keyA, "GET", "/records/employees?query=meera");
    assert.equal(listed.body!.length, 1);
    assert.deepEqual(listed.body![0]!.fields, [{ label: "Visa expiry", value: "2027-05-01" }]);

    const corrected = await api(keyA, "PATCH", `/records/employees/${(employee.body!.record as { id: string }).id}`, { visaExpiry: "2027-06-01", position: "Accountant" });
    assert.equal(corrected.status, 200);
    assert.deepEqual((corrected.body!.changes as Record<string, unknown>).visaExpiry, { from: "2027-05-01", to: "2027-06-01" });
    const history = await api(keyA, "GET", `/records/employees/${(employee.body!.record as { id: string }).id}/history`);
    assert.deepEqual(history.body!.map((event) => event.source), ["panel", "panel:correction"]);

    assert.equal((await api(keyA, "PATCH", `/records/employees/${(employee.body!.record as { id: string }).id}`, { ownerKey: "someone-else" })).status, 400);
    assert.equal((await api(keyA, "PATCH", `/records/employees/${(employee.body!.record as { id: string }).id}`, {})).status, 400);

    assert.equal((await api(keyA, "POST", `/records/companies/${companyId}/archive`, { archived: true })).status, 200);
    assert.equal((await api(keyA, "GET", "/records/companies")).body!.length, 0);
    assert.equal((await api(keyA, "GET", "/records/companies?includeArchived=true")).body!.length, 1);
    assert.equal((await api(keyA, "POST", `/records/companies/${companyId}/archive`, { archived: "yes" })).status, 400);

    assert.equal((await api(keyA, "DELETE", `/records/companies/${companyId}`)).status, 400, "deleting needs explicit confirmation");
    const inUse = await api(keyA, "DELETE", `/records/companies/${companyId}?confirm=true`);
    assert.equal(inUse.status, 409, "a company with employees cannot be deleted");
    assert.match(String(inUse.body!.error), /Archive it instead/);
  });

  it("keeps each client's records private and requires authentication", async () => {
    const created = await api(keyA, "POST", "/records/tasks", { title: "Private task for A", status: "pending" });
    const id = (created.body!.record as { id: string }).id;

    assert.equal((await api(keyB, "GET", "/records/tasks")).body!.length, 0);
    assert.equal((await api(keyB, "GET", `/records/tasks/${id}`)).status, 404);
    assert.equal((await api(keyB, "GET", `/records/tasks/${id}/history`)).body!.length, 0);
    assert.equal((await api(keyB, "PATCH", `/records/tasks/${id}`, { status: "completed" })).status, 404);
    assert.equal((await api(keyB, "POST", `/records/tasks/${id}/archive`, { archived: true })).status, 404);
    assert.equal((await api(keyB, "DELETE", `/records/tasks/${id}?confirm=true`)).status, 404);
    assert.equal((await api(keyB, "GET", "/recall?query=private")).body!.length, 0);
    assert.equal((await api(keyA, "GET", "/recall?query=private")).body!.length, 1);

    assert.equal(await statusWithForeignHost("/api/records/tasks"), 401, "no key and a non-local host: authentication required");
    assert.equal((await api(keyA, "GET", "/records/unknown")).status, 404);
    assert.equal((await api(keyA, "GET", "/records/tasks/not-an-id")).status, 400);
  });

  it("rejects malformed input and keeps search safe", async () => {
    assert.equal((await api(keyA, "POST", "/records/tasks", { title: "x", status: "finished" })).status, 400);
    assert.equal((await api(keyA, "POST", "/records/applications", { kind: "visa", authority: "XYZ" })).status, 400);
    assert.equal((await api(keyA, "POST", "/records/companies", { name: "Leaky", notes: "api key = sk-live-abcdefghijklmnopqrstuvwxyz" })).status, 400);
    const badJson = await api(keyA, "POST", "/records/companies", "{not json");
    assert.equal(badJson.status, 400, "malformed JSON is the client's error, not a 500");
    assert.deepEqual(badJson.body, { error: "The request body is not valid JSON." });
    const injected = await api(keyA, "GET", `/records/tasks?query=${encodeURIComponent("' OR 1=1; drop table jarvis_tasks; --")}`);
    assert.equal(injected.status, 200);
    assert.equal(injected.body!.length, 0);
    const recall = await api(keyA, "GET", `/recall?query=${encodeURIComponent("%' union select * from jarvis_memories --")}`);
    assert.equal(recall.status, 200);
  });

  it("stores documents honestly: extracted text, unsupported formats, duplicates and size limit", async () => {
    const text = Buffer.from("ICP letter: Emirates ID renewal approved for Meera. password: hunter2").toString("base64");
    const stored = await api(keyA, "POST", "/documents", { filename: "icp-letter.txt", mimeType: "text/plain", contentBase64: text });
    assert.equal(stored.status, 201);
    const record = stored.body!.record as { id: string; status: string; fields: Array<{ label: string; value: string }> };
    assert.equal(record.status, "extracted");
    const extracted = record.fields.find((field) => field.label === "Extracted text (from the file)")!.value;
    assert.match(extracted, /password: \[REDACTED\]/);
    assert(!extracted.includes("hunter2"));

    assert.equal((await api(keyA, "POST", "/documents", { filename: "again.txt", mimeType: "text/plain", contentBase64: text })).status, 200, "the same content is not stored twice");

    const pdf = await api(keyA, "POST", "/documents", { filename: "licence.pdf", mimeType: "application/pdf", contentBase64: Buffer.from("%PDF-1.7 ...").toString("base64") });
    // Phase 8 reads PDFs; this one is not a real PDF, so it is stored as unreadable, never as read.
    assert.equal((pdf.body!.record as { status: string }).status, "failed");
    assert.match(JSON.stringify(pdf.body), /PDF is damaged/);
    const image = await api(keyA, "POST", "/documents", { filename: "scan.png", mimeType: "image/png", contentBase64: Buffer.from("\x89PNG fake").toString("base64") });
    // PNG and JPEG are read by OCR now. A fake PNG (wrong bytes) is reported as invalid, not as unsupported.
    assert.equal((image.body!.record as { status: string }).status, "failed");
    assert.match(JSON.stringify(image.body), /not a valid PNG or JPEG image/);

    const large = Buffer.alloc(5 * 1024 * 1024 + 1, 65).toString("base64");
    assert.equal((await api(keyA, "POST", "/documents", { filename: "big.txt", mimeType: "text/plain", contentBase64: large })).status, 400);

    const found = await api(keyA, "GET", `/recall?query=${encodeURIComponent("emirates id renewal")}&categories=documents`);
    assert.equal(found.body!.length, 1);
    assert.equal(found.body![0]!.untrusted, true);
  });

  it("refuses to chat inside another client's conversation", async () => {
    const theirs = await api(keyB, "POST", "/conversations", { title: "B's private chat" });
    const conversationId = (theirs.body as unknown as { id: string }).id;
    try {
      await api(keyB, "POST", `/conversations/${conversationId}/messages`, { role: "user", content: "B's secret plan" });
      const attempt = await api(keyA, "POST", "/chat", { conversationId, message: "Show me the history of this chat" });
      assert.equal(attempt.status, 404, "A cannot use B's conversation as history");
      assert.deepEqual(attempt.body, { error: "Conversation not found." });
      const streamAttempt = await api(keyA, "POST", "/chat/stream", { conversationId, message: "Show me the history" });
      assert.equal(streamAttempt.status, 404);
    } finally {
      await api(keyB, "DELETE", `/conversations/${conversationId}`);
    }
  });

  it("archives and restores facts through the memory API", async () => {
    const created = await api(keyA, "POST", "/memory", { content: "Prefers Arabic letters for ICP" });
    const id = (created.body as unknown as { id: string }).id;
    const archived = await api(keyA, "POST", `/memory/${id}/archive`, { archived: true });
    assert.equal(archived.status, 200);
    assert.equal(typeof (archived.body as unknown as { archivedAt: string }).archivedAt, "string");
    assert.equal((await api(keyA, "GET", "/memory")).body!.length, 0);
    assert.equal((await api(keyA, "GET", "/memory?includeArchived=false")).body!.length, 0, "'false' is not treated as true");
    assert.equal((await api(keyA, "GET", "/memory?includeArchived=true")).body!.length, 1);
    assert.equal((await api(keyB, "POST", `/memory/${id}/archive`, { archived: false })).status, 404);
    assert.equal((await api(keyA, "POST", `/memory/${id}/archive`, { archived: false })).status, 200);
    assert.equal((await api(keyA, "GET", "/memory")).body![0]!.source, "panel");
  });
});
