import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBylaws, saveBylaws, MAX_BYLAWS_LENGTH } from "./index";

test("Bylaws persist and invalid files are reported", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-bylaws-"));
  const previous = process.env.JARVIS_BYLAWS_FILE;
  const file = join(directory, "bylaws.json");
  process.env.JARVIS_BYLAWS_FILE = file;
  try {
    assert.equal(await readBylaws(), "");
    await saveBylaws("Ask before changing a draft.");
    assert.equal(await readBylaws(), "Ask before changing a draft.");
    await assert.rejects(saveBylaws("x".repeat(MAX_BYLAWS_LENGTH + 1)));
    await writeFile(file, '{"text":42}');
    await assert.rejects(readBylaws());
  } finally {
    if (previous === undefined) delete process.env.JARVIS_BYLAWS_FILE;
    else process.env.JARVIS_BYLAWS_FILE = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
