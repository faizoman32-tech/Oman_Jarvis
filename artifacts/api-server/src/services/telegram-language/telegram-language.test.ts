import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTelegramLanguage, parseReplyLanguage, setTelegramLanguage } from "./index";

test("Telegram reply language persists per chat and resets to auto", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-language-"));
  const previous = process.env.JARVIS_TELEGRAM_LANGUAGE_FILE;
  process.env.JARVIS_TELEGRAM_LANGUAGE_FILE = join(directory, "language.json");
  try {
    assert.equal(parseReplyLanguage("Malayalam")?.code, "ml");
    assert.equal(parseReplyLanguage("hi")?.name, "Hindi");
    assert.equal(parseReplyLanguage("unknown-language"), undefined);
    await setTelegramLanguage(12, "ml");
    assert.equal((await getTelegramLanguage(12))?.name, "Malayalam");
    assert.equal(await getTelegramLanguage(13), undefined);
    await assert.rejects(setTelegramLanguage(12, "invalid"));
    await setTelegramLanguage(12, "auto");
    assert.equal(await getTelegramLanguage(12), undefined);
  } finally {
    if (previous === undefined) delete process.env.JARVIS_TELEGRAM_LANGUAGE_FILE;
    else process.env.JARVIS_TELEGRAM_LANGUAGE_FILE = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
