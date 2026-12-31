import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("project files and local command output", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-workspace-"));
  const previous = process.env.JARVIS_WORKSPACE_DIR;
  process.env.JARVIS_WORKSPACE_DIR = directory;
  try {
    const workspace = await import("./index");
    await workspace.saveProjectFile("src/example.txt", "Hello");
    assert.equal(await workspace.readProjectFile("src/example.txt"), "Hello");
    assert.deepEqual(await workspace.listFiles(), ["src/example.txt"]);
    const result = await workspace.runProjectCommand("node --version");
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /v\d+/);
  } finally {
    if (previous === undefined) delete process.env.JARVIS_WORKSPACE_DIR;
    else process.env.JARVIS_WORKSPACE_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
