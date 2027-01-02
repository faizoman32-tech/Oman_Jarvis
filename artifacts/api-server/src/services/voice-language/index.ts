import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { parseReplyLanguage } from "../telegram-language";

const file = () => resolve(process.env.JARVIS_VOICE_LANGUAGE_FILE || ".jarvis/voice-language.json");
let queue: Promise<unknown> = Promise.resolve();

async function read(): Promise<Record<string, string>> {
  try {
    const value: unknown = JSON.parse(await readFile(file(), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid voice preferences.");
    return value as Record<string, string>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function getVoiceLanguage(chatId: number): Promise<string> {
  await queue;
  const value = (await read())[String(chatId)] ?? process.env.JARVIS_VOICE_LANGUAGE ?? "ml";
  return value.toLowerCase() === "auto" ? "auto" : parseReplyLanguage(value)?.code ?? "ml";
}

export function setVoiceLanguage(chatId: number, value: string): Promise<void> {
  const code = value.toLowerCase() === "auto" ? "auto" : parseReplyLanguage(value)?.code;
  if (!code) return Promise.reject(new Error("Unknown voice language."));
  const operation = queue.then(async () => {
    const preferences = await read();
    preferences[String(chatId)] = code;
    const target = file();
    await mkdir(dirname(target), { recursive: true });
    const temporary = target + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(preferences), "utf8");
    await rename(temporary, target);
  });
  queue = operation.catch(() => undefined);
  return operation;
}
