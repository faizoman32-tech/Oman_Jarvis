import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { transcribeVoice, isTranscriptionConfigured } from "./index";

test("voice transcription sends audio and returns text", async () => {
  const previous = process.env.GROQ_API_KEY;
  const previousProvider = process.env.JARVIS_TRANSCRIPTION_PROVIDER;
  process.env.JARVIS_TRANSCRIPTION_PROVIDER = "groq";
  process.env.GROQ_API_KEY = "test-key";
  const fetchMock = mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    assert.ok(init?.body instanceof FormData);
    assert.equal(init.body.get("model"), "whisper-large-v3-turbo");
    assert.ok(init.body.get("file") instanceof Blob);
    assert.equal(init.body.get("language"), "ml");
    return new Response(JSON.stringify({ text: "Find jobs in Dubai" }), { status: 200 });
  });
  try {
    assert.equal(isTranscriptionConfigured(), true);
    assert.equal(await transcribeVoice(new Uint8Array([1, 2, 3])), "Find jobs in Dubai");
  } finally {
    fetchMock.mock.restore();
    if (previousProvider === undefined) delete process.env.JARVIS_TRANSCRIPTION_PROVIDER;
    else process.env.JARVIS_TRANSCRIPTION_PROVIDER = previousProvider;
    if (previous === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previous;
  }
});
