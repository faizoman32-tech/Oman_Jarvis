import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";
import pino from "pino";
import {
  decideForget,
  DEFAULT_MEMORY_OWNER_KEY,
  memoryOwnerKeyFor,
  PersistentMemoryStore,
  rankMemories,
  type MemoryRecord,
} from "./index";
import { forgetMemoryTool, rememberMemoryTool } from "../tools/memory-tools";
import { createApp } from "../../app";
import { registerApiKey, revokeApiKey } from "../../middlewares/auth";

const NOW = Date.parse("2026-11-05T00:00:00Z");
const DAY = 86_400_000;

function memory(content: string, extra: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: randomUUID(),
    ownerKey: "test",
    content,
    category: "Other",
    projectContext: null,
    importance: 3,
    source: null,
    archivedAt: null,
    createdAt: new Date(NOW - DAY),
    updatedAt: new Date(NOW - DAY),
    ...extra,
  };
}

describe("memory ranking", () => {
  it("matches whole words and word prefixes, not arbitrary substrings", () => {
    const google = memory("Faiz works at Google on search infrastructure");
    const golang = memory("Faiz prefers Go for backend services");
    const dentist = memory("Dentist appointment is every March");

    assert.deepEqual(rankMemories([google, golang], "go language", 5, NOW).map((m) => m.id), [golang.id]);
    assert.deepEqual(rankMemories([dentist, google], "dentists", 5, NOW).map((m) => m.id), [dentist.id]);
    assert.deepEqual(rankMemories([google, golang, dentist], "what is the weather", 5, NOW), []);
  });

  it("prefers more matching words, then importance and recency", () => {
    const both = memory("Project Atlas deadline is Friday");
    const one = memory("Atlas is the codename", { importance: 5 });
    const oldSame = memory("Project Atlas deadline moved", { updatedAt: new Date(NOW - 400 * DAY) });
    const ranked = rankMemories([one, oldSame, both], "atlas deadline", 5, NOW);
    assert.deepEqual(ranked.map((m) => m.id), [both.id, oldSame.id, one.id]);
  });

  it("matches Malayalam words", () => {
    const malayalam = memory("അമ്മയുടെ പിറന്നാൾ മെയ് 5 ആണ്");
    assert.deepEqual(rankMemories([memory("unrelated")], "പിറന്നാൾ", 5, NOW), []);
    assert.deepEqual(rankMemories([malayalam], "പിറന്നാൾ", 5, NOW).map((m) => m.id), [malayalam.id]);
  });
});

describe("forget decisions", () => {
  const dentist = memory("Dentist appointment is every March");
  const doctor = memory("Doctor appointment is on Monday");
  const coffee = memory("Faiz likes black coffee");

  it("deletes only when exactly one memory matches every word", () => {
    assert.deepEqual(decideForget([dentist, doctor, coffee], "dentist appointment"), { status: "match", memory: dentist });
  });

  it("returns candidates instead of guessing when the request is unclear", () => {
    const decision = decideForget([dentist, doctor, coffee], "appointment");
    assert.equal(decision.status, "ambiguous");
    assert(decision.status === "ambiguous");
    assert.deepEqual(new Set(decision.candidates.map((m) => m.id)), new Set([dentist.id, doctor.id]));

    const partial = decideForget([dentist, doctor], "dentist visit in june");
    assert.equal(partial.status, "ambiguous");
  });

  it("reports not found when nothing matches", () => {
    assert.deepEqual(decideForget([coffee], "dentist"), { status: "not_found" });
  });
});

describe("memory ownership mapping", () => {
  it("keeps the local app and dev key on the original memories and separates other clients", () => {
    assert.equal(memoryOwnerKeyFor(undefined), DEFAULT_MEMORY_OWNER_KEY);
    assert.equal(memoryOwnerKeyFor("jarvis-local"), DEFAULT_MEMORY_OWNER_KEY);
    assert.equal(memoryOwnerKeyFor("jarvis-dev"), DEFAULT_MEMORY_OWNER_KEY);
    assert.equal(memoryOwnerKeyFor("phone-app"), "client:phone-app");
  });
});

describe("PersistentMemoryStore with the database", () => {
  const owners: PersistentMemoryStore[] = [];
  const store = (owner = `test-${randomUUID()}`) => {
    const created = new PersistentMemoryStore(owner);
    owners.push(created);
    return created;
  };

  after(async () => {
    await Promise.all(owners.map((owner) => owner.clear()));
  });

  it("does not create duplicates for the same content", async () => {
    const memories = store();
    const first = await memories.remember({ content: "Faiz prefers tea over coffee.", importance: 2 });
    const second = await memories.remember({ content: "  faiz prefers TEA over coffee  ", importance: 4 });

    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.memory.id, first.memory.id);
    assert.equal(second.memory.importance, 4);
    assert.equal((await memories.getAll()).length, 1);
  });

  it("forgets by clear description, asks when unclear, and stays within its owner", async () => {
    const mine = store();
    const theirs = store();
    const dentist = await mine.create({ content: "Dentist appointment is every March" });
    await mine.create({ content: "Doctor appointment is on Monday" });
    const theirDentist = await theirs.create({ content: "Dentist appointment is every March" });

    const unclear = await mine.forget("appointment");
    assert.equal(unclear.status, "ambiguous");
    assert.equal((await mine.getAll()).length, 2);

    const clear = await mine.forget("dentist appointment");
    assert.equal(clear.status, "match");
    assert(clear.status === "match" && clear.memory.id === dentist.id);
    assert.equal((await mine.getAll()).length, 1);

    assert.deepEqual(await mine.forget("", theirDentist.id), { status: "not_found" });
    assert.equal((await theirs.getAll()).length, 1);
  });

  it("returns forget candidates with ids through the tool, and deletes by id afterwards", async () => {
    const memories = store();
    await memories.create({ content: "Dentist appointment is every March" });
    const doctor = await memories.create({ content: "Doctor appointment is on Monday" });

    const unclear = await forgetMemoryTool.execute({ query: "appointment" }, { memory: memories }) as { ok: boolean; candidates?: Array<{ id: string }> };
    assert.equal(unclear.ok, false);
    assert.equal(unclear.candidates?.length, 2);

    const byId = await forgetMemoryTool.execute({ memoryId: doctor.id }, { memory: memories }) as { ok: boolean };
    assert.equal(byId.ok, true);
    assert.equal((await memories.getAll()).length, 1);
    assert.throws(() => forgetMemoryTool.inputSchema.parse({ memoryId: "not-an-id" }));

    const again = await rememberMemoryTool.execute({ content: "Dentist appointment is every March." }, { memory: memories }) as { message: string };
    assert.match(again.message, /already remembered/);
    assert.equal((await memories.getAll()).length, 1);
  });
});

describe("memory API ownership", () => {
  it("shows each client only its own memories and reports duplicates as 200", async () => {
    const server: Server = createApp(pino({ enabled: false })).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const keyA = `jarvis_memtest_a_${randomUUID()}`;
    const keyB = `jarvis_memtest_b_${randomUUID()}`;
    const clientA = `memtest-a-${randomUUID()}`;
    const clientB = `memtest-b-${randomUUID()}`;
    registerApiKey(keyA, clientA, ["memory"]);
    registerApiKey(keyB, clientB, ["memory"]);
    const call = (key: string, path: string, init: RequestInit = {}) =>
      fetch(`${baseUrl}/api${path}`, { ...init, headers: { "Content-Type": "application/json", "X-API-Key": key } });

    try {
      const created = await call(keyA, "/memory", { method: "POST", body: JSON.stringify({ content: "Client A likes chess" }) });
      assert.equal(created.status, 201);
      const createdBody = (await created.json()) as { id: string };
      const duplicate = await call(keyA, "/memory", { method: "POST", body: JSON.stringify({ content: "client a likes chess." }) });
      assert.equal(duplicate.status, 200);
      assert.equal(((await duplicate.json()) as { id: string }).id, createdBody.id);

      const listA = (await (await call(keyA, "/memory")).json()) as Array<{ content: string }>;
      const listB = (await (await call(keyB, "/memory")).json()) as Array<{ content: string }>;
      assert.deepEqual(listA.map((m) => m.content), ["Client A likes chess"]);
      assert.deepEqual(listB, []);

      assert.equal((await call(keyB, `/memory/${createdBody.id}`, { method: "DELETE" })).status, 404);
      assert.equal((await call(keyB, `/memory/${createdBody.id}`, { method: "PATCH", body: JSON.stringify({ importance: 5 }) })).status, 404);
      assert.deepEqual(await (await call(keyB, "/memory/clear", { method: "DELETE" })).json(), { deletedCount: 0 });
      assert.equal(((await (await call(keyA, "/memory")).json()) as unknown[]).length, 1);
    } finally {
      await new PersistentMemoryStore(memoryOwnerKeyFor(clientA)).clear();
      await new PersistentMemoryStore(memoryOwnerKeyFor(clientB)).clear();
      revokeApiKey(keyA);
      revokeApiKey(keyB);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
