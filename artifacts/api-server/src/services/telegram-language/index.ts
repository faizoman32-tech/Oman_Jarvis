import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const codes = "af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu ha haw he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo yue zh".split(" ");
const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
const languages = new Map<string, { code: string; name: string }>();
for (const code of codes) {
  const name = names.of(code);
  if (!name) continue;
  const language = { code, name };
  languages.set(code, language);
  languages.set(name.toLowerCase(), language);
}
export function parseReplyLanguage(value: string): { code: string; name: string } | undefined {
  return languages.get(value.trim().toLowerCase());
}

const file = () => resolve(process.env.JARVIS_TELEGRAM_LANGUAGE_FILE || ".jarvis/telegram-language.json");
let queue: Promise<unknown> = Promise.resolve();

async function read(): Promise<Record<string, string>> {
  try {
    const value: unknown = JSON.parse(await readFile(file(), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid language preferences.");
    return value as Record<string, string>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function getTelegramLanguage(chatId: number) {
  await queue;
  const code = (await read())[String(chatId)];
  return code ? parseReplyLanguage(code) : undefined;
}

export function setTelegramLanguage(chatId: number, value: string): Promise<void> {
  const language = value.toLowerCase() === "auto" ? undefined : parseReplyLanguage(value);
  if (!language && value.toLowerCase() !== "auto") return Promise.reject(new Error("Unknown language."));
  const operation = queue.then(async () => {
    const preferences = await read();
    if (language) preferences[String(chatId)] = language.code;
    else delete preferences[String(chatId)];
    const target = file();
    await mkdir(dirname(target), { recursive: true });
    const temporary = target + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(preferences), "utf8");
    await rename(temporary, target);
  });
  queue = operation.catch(() => undefined);
  return operation;
}
