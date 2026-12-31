import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export function replyStylePath(): string | undefined {
  if (process.env.JARVIS_REPLY_SKILL_FILE?.trim()) return resolve(process.env.JARVIS_REPLY_SKILL_FILE);
  let directory = resolve(process.cwd());
  for (let i = 0; i < 6; i++) {
    const file = join(directory, "skills", "jarvis-reply-style", "SKILL.md");
    if (existsSync(file)) return file;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

export async function readReplyStyle(): Promise<string> {
  const file = replyStylePath();
  if (!file) return "";
  const content = await readFile(file, "utf8");
  if (content.length > 12000) throw new Error("The reply style skill exceeds 12000 characters.");
  return content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}
