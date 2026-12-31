import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getResume, saveResume } from "./index";

test("CV storage replaces the previous file and rejects unsupported files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-cv-test-"));
  const previous = process.env.JARVIS_RESUME_DIR;
  process.env.JARVIS_RESUME_DIR = directory;
  try {
    assert.equal(await getResume(), undefined);
    await saveResume("cv.pdf", Buffer.from("first"));
    const first = (await getResume())!;
    assert.equal((await readFile(first.path)).toString(), "first");
    await assert.rejects(saveResume("cv.exe", Buffer.from("bad")));
    await assert.rejects(saveResume("cv.pdf", new Uint8Array(10 * 1024 * 1024 + 1)));
    await saveResume("updated.docx", Buffer.from("second"));
    const second = (await getResume())!;
    assert.equal(second.name, "updated.docx");
    assert.notEqual(first.version, second.version);
    await assert.rejects(readFile(first.path));
  } finally {
    if (previous === undefined) delete process.env.JARVIS_RESUME_DIR;
    else process.env.JARVIS_RESUME_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
