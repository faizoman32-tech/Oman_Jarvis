import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";

function projectRoot(): string | undefined {
  let current = resolve(process.cwd());
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(current, "scripts", "voice", "transcribe.py"))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function localVoice() {
  const root = projectRoot();
  if (!root) return undefined;
  const python = process.env.JARVIS_VOICE_PYTHON || join(root, ".jarvis", "voice-tools", "venv",
    ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]));
  return existsSync(python) ? { python, script: join(root, "scripts", "voice", "transcribe.py") } : undefined;
}

function voiceProvider(): "local" | "groq" | undefined {
  const choice = process.env.JARVIS_TRANSCRIPTION_PROVIDER?.trim().toLowerCase();
  if (choice === "local") return localVoice() ? "local" : undefined;
  if (choice === "groq") return process.env.GROQ_API_KEY?.trim() ? "groq" : undefined;
  if (localVoice()) return "local";
  return process.env.GROQ_API_KEY?.trim() ? "groq" : undefined;
}

export function isTranscriptionConfigured(): boolean {
  return Boolean(voiceProvider());
}

export type VoiceFormat = "ogg" | "mp3" | "m4a" | "wav" | "webm";
async function transcribeLocally(audio: Uint8Array, format: VoiceFormat): Promise<string> {
  const local = localVoice();
  if (!local) throw new Error("Local voice tools are not installed.");
  return new Promise((resolveText, reject) => {
    const child = spawn(local.python, [local.script, format], {
      windowsHide: true, env: { ...process.env, PYTHONUTF8: "1" }, stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Local transcription timed out.")); }, 300000);
    child.stdout.on("data", (chunk: Buffer) => { if (output.length < 100000) output += chunk.toString("utf8"); });
    child.stderr.resume();
    child.stdin.on("error", () => undefined);
    child.on("error", () => { clearTimeout(timer); reject(new Error("Local transcription could not start.")); });
    child.on("close", code => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw new Error();
        const result = JSON.parse(output) as { text?: unknown };
        if (typeof result.text !== "string" || !result.text.trim()) throw new Error();
        resolveText(result.text.trim());
      } catch { reject(new Error("Local voice transcription failed.")); }
    });
    child.stdin.end(Buffer.from(audio));
  });
}

export async function transcribeVoice(audio: Uint8Array, format: VoiceFormat = "ogg"): Promise<string> {
  if (voiceProvider() === "local") return transcribeLocally(audio, format);
  const key = process.env.GROQ_API_KEY?.trim();
  if (voiceProvider() !== "groq" || !key) throw new Error("Voice transcription is not configured.");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type: "audio/" + format }), "voice." + format);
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
