import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReminderStore } from "./index";

test("reminders persist and can be removed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-reminders-"));
  try {
    const file = join(directory, "reminders.json");
    const store = createReminderStore(file);
    const reminder = await store.add("Wake up", new Date(Date.now() + 60000).toISOString());
    assert.equal((await createReminderStore(file).list())[0]?.text, "Wake up");
    assert.equal(await store.remove(reminder.id), true);
    assert.deepEqual(await store.list(), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
