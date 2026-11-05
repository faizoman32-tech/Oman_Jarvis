import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileOpsTool, MAX_READ_BYTES, SANDBOX_DIR } from "./file-ops";
import { ToolRegistry } from "./registry";
import { ToolHandlerError } from "./types";

// Each run works in its own sandbox subfolder and removes it afterwards.
const testDir = `__file-ops-test-${randomUUID()}`;

async function run(input: unknown) {
  return fileOpsTool.execute(fileOpsTool.inputSchema.parse(input), {});
}

async function assertDenied(input: unknown): Promise<void> {
  await assert.rejects(run(input), (error: unknown) => {
    assert(error instanceof ToolHandlerError);
    assert.equal(error.code, "permission_denied");
    return true;
  });
}

describe("file_ops tool", () => {
  after(async () => {
    await rm(resolve(SANDBOX_DIR, testDir), { recursive: true, force: true });
  });

  it("keeps the sandbox inside the workspace's artifacts folder", () => {
    assert.match(SANDBOX_DIR.replace(/\\/g, "/"), /\/artifacts\/jarvis-sandbox$/);
    assert(existsSync(resolve(SANDBOX_DIR, "..", "..", "pnpm-workspace.yaml")));
  });

  it("writes, reads, lists, overwrites and deletes a nested file", async () => {
    const path = `${testDir}/notes/todo.md`;

    const created = await run({ operation: "write", path, content: "first" });
    assert.deepEqual(created, { path, size: 5, created: true });

    const overwritten = await run({ operation: "write", path, content: "second line" });
    assert.deepEqual(overwritten, { path, size: 11, created: false });

    const read = await run({ operation: "read", path });
    assert.deepEqual(read, { path, content: "second line", size: 11 });

    const listing = await run({ operation: "list", path: `${testDir}/notes` });
    assert(listing && "entries" in listing);
    assert.deepEqual(listing.entries.map((entry) => [entry.name, entry.type]), [["todo.md", "file"]]);

    assert.deepEqual(await run({ operation: "delete", path }), { path, deleted: true });
    await assert.rejects(run({ operation: "read", path }), /File not found/);
  });

  it("refuses to read files over the size limit instead of loading them", async () => {
    const path = `${testDir}/big.txt`;
    await run({ operation: "write", path, content: "x".repeat(MAX_READ_BYTES + 1) });

    await assert.rejects(run({ operation: "read", path }), (error: unknown) => {
      assert(error instanceof ToolHandlerError);
      assert.match(error.message, /too large to read/);
      return true;
    });
    await assert.rejects(run({ operation: "read", path: `${testDir}` }), /Not a file/);
  });

  it("denies every path that escapes the sandbox", async () => {
    for (const path of [
      "../outside.txt",
      "..\\outside.txt",
      `${testDir}/../../outside.txt`,
      "nested/../../outside.txt",
      "/etc/passwd",
      "C:\\Windows\\System32\\drivers\\etc\\hosts",
      "c:/Windows/win.ini",
      "\\\\server\\share\\file.txt",
    ]) {
      await assertDenied({ operation: "read", path });
      await assertDenied({ operation: "write", path, content: "x" });
      await assertDenied({ operation: "delete", path });
    }
    await assertDenied({ operation: "list", path: ".." });
    await assertDenied({ operation: "delete", path: "." });
  });

  it("rejects malformed arguments before execution", () => {
    const parse = fileOpsTool.inputSchema.parse;
    assert.throws(() => parse(null));
    assert.throws(() => parse([]));
    assert.throws(() => parse({ operation: "chmod", path: "a" }));
    assert.throws(() => parse({ operation: "read" }));
    assert.throws(() => parse({ operation: "read", path: "a", extra: true }));
    assert.throws(() => parse({ operation: "write", path: "a" }));
    assert.throws(() => parse({ operation: "read", path: "a", encoding: "utf16le" }));
  });

  it("requires user confirmation through the registry", async () => {
    const registry = new ToolRegistry();
    registry.register(fileOpsTool);
    const path = `${testDir}/unapproved.txt`;

    const result = await registry.execute("file_ops", { operation: "write", path, content: "x" });

    assert.equal(result.ok, false);
    assert(!result.ok);
    assert.equal(result.error.code, "approval_required");
    assert(!existsSync(resolve(SANDBOX_DIR, path)));
  });
});
