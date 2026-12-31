export function isTranscriptionConfigured(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim());
}

export async function transcribeVoice(audio: Uint8Array): Promise<string> {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) throw new Error("Voice transcription is not configured. Set GROQ_API_KEY on the Jarvis server.");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type: "audio/ogg" }), "voice.ogg");
  form.append("model", "whisper-large-v3-turbo");
  form.append("response_format", "json");
  try {
    const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: "Bearer " + key }, body: form, signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error();
    const result = await response.json() as { text?: unknown };
    if (typeof result.text !== "string" || !result.text.trim()) throw new Error();
    return result.text.trim();
  } catch {
    throw new Error("Voice transcription failed. Please try again or send a text message.");
  }
}
