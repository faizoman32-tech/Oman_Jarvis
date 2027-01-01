import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOrbitStore, codeSearchReply } from "./index";
import { profileOverlap, searchJobs } from "../job-search";

test("Orbit tracks, deduplicates and updates opportunities across instances", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-orbit-"));
  try {
    const file = join(dir, "orbits.json");
    const store = createOrbitStore(file);
    const first = await store.add("Example", "Typist", "https://example.com/one");
    assert.equal((await store.add("Example", "Typist", "https://example.com/one")).id, first.id);
    await assert.rejects(store.add("Example", "Typist", "http://example.com"));
    await assert.rejects(store.update("missing", "sent"));
    await store.update(first.id, "sent");
    assert.equal((await createOrbitStore(file).list())[0]?.state, "sent");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Profile Pack overlap ranks returned opportunities locally", async () => {
  assert.equal(profileOverlap("Arabic Typist", "Arabic typing and typist experience"), 2);
  const fetchMock = mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.searchParams.get("q"), "office");
    assert.equal(url.toString().includes("private"), false);
    return new Response(JSON.stringify({ jobs: [
      { title: "Office Clerk", url: "https://gulfjobsites.com/one" },
      { title: "Office Typist", url: "https://gulfjobsites.com/two" },
    ] }));
  });
  try {
    const reply = codeSearchReply(await searchJobs("office Dubai", "private typist"));
    assert.ok(reply.indexOf("Office Typist") < reply.indexOf("Office Clerk"));
    assert.match(reply, /Opportunities listed/);
  } finally { fetchMock.mock.restore(); }
});
