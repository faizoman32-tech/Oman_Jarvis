import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getVoiceLanguage, setVoiceLanguage } from "./index";

test("voice language defaults to Malayalam and persists independently per chat", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-voice-"));
  const previous = process.env.JARVIS_VOICE_LANGUAGE_FILE;
  const previousDefault = process.env.JARVIS_VOICE_LANGUAGE;
  process.env.JARVIS_VOICE_LANGUAGE_FILE = join(directory, "voice.json");
  delete process.env.JARVIS_VOICE_LANGUAGE;
  try {
    assert.equal(await getVoiceLanguage(1), "ml");
    await setVoiceLanguage(1, "auto");
    assert.equal(await getVoiceLanguage(1), "auto");
    assert.equal(await getVoiceLanguage(2), "ml");
    await setVoiceLanguage(1, "Malayalam");
    assert.equal(await getVoiceLanguage(1), "ml");
    await assert.rejects(setVoiceLanguage(1, "unknown"));
  } finally {
    if (previous === undefined) delete process.env.JARVIS_VOICE_LANGUAGE_FILE;
    else process.env.JARVIS_VOICE_LANGUAGE_FILE = previous;
    if (previousDefault === undefined) delete process.env.JARVIS_VOICE_LANGUAGE;
    else process.env.JARVIS_VOICE_LANGUAGE = previousDefault;
    await rm(directory, { recursive: true, force: true });
  }
});
