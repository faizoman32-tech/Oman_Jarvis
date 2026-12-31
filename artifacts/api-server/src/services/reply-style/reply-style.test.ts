import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addReplyStyleRule, readReplyStyle } from "./index";

test("Telegram rules are saved locally and become active", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-style-"));
  const base = join(directory, "SKILL.md");
  const previousBase = process.env.JARVIS_REPLY_SKILL_FILE;
  const previousLocal = process.env.JARVIS_REPLY_STYLE_LOCAL_FILE;
  process.env.JARVIS_REPLY_SKILL_FILE = base;
  process.env.JARVIS_REPLY_STYLE_LOCAL_FILE = join(directory, "local.md");
  try {
    await writeFile(base, "---\nname: test\n---\n# Rules\n- Be concise.");
    await addReplyStyleRule('When I say hi, reply Hello Oman.');
    assert.match(await readReplyStyle(), /Be concise/);
    assert.match(await readReplyStyle(), /Hello Oman/);
    await addReplyStyleRule("Use Malayalam when I speak Malayalam.");
    assert.match(await readReplyStyle(), /Use Malayalam/);
  } finally {
    if (previousBase === undefined) delete process.env.JARVIS_REPLY_SKILL_FILE;
    else process.env.JARVIS_REPLY_SKILL_FILE = previousBase;
    if (previousLocal === undefined) delete process.env.JARVIS_REPLY_STYLE_LOCAL_FILE;
    else process.env.JARVIS_REPLY_STYLE_LOCAL_FILE = previousLocal;
    await rm(directory, { recursive: true, force: true });
  }
});
