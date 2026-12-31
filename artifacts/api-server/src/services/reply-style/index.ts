import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

function projectRoot(): string | undefined {
  let directory = resolve(process.cwd());
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(directory, "pnpm-workspace.yaml"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

function localStylePath(): string | undefined {
  if (process.env.JARVIS_REPLY_STYLE_LOCAL_FILE?.trim()) return resolve(process.env.JARVIS_REPLY_STYLE_LOCAL_FILE);
  const root = projectRoot();
  return root ? join(root, ".jarvis", "reply-style.md") : undefined;
}

export function replyStylePath(): string | undefined {
  const local = localStylePath();
  if (local && existsSync(local)) return local;
  if (process.env.JARVIS_REPLY_SKILL_FILE?.trim()) return resolve(process.env.JARVIS_REPLY_SKILL_FILE);
  const root = projectRoot();
  const file = root && join(root, "skills", "jarvis-reply-style", "SKILL.md");
  return file && existsSync(file) ? file : undefined;
}

export async function readReplyStyle(): Promise<string> {
  const file = replyStylePath();
  if (!file) return "";
  const content = await readFile(file, "utf8");
  if (content.length > 12000) throw new Error("The reply style skill exceeds 12000 characters.");
  return content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}

let writes: Promise<unknown> = Promise.resolve();
export function addReplyStyleRule(rule: string): Promise<void> {
  const operation = writes.then(async () => {
    const clean = rule.trim();
    if (!clean || clean.length > 2000) throw new Error("Enter a rule of up to 2000 characters.");
    const file = localStylePath();
    if (!file) throw new Error("Could not locate the Jarvis project folder.");
    const current = await readReplyStyle();
    const next = current + "\n\n- " + clean.replace(/\r?\n/g, "\n  ") + "\n";
    if (next.length > 12000) throw new Error("The reply style file is full.");
    await mkdir(dirname(file), { recursive: true });
    const temporary = file + "." + randomUUID() + ".tmp";
    await writeFile(temporary, next, "utf8");
    await rename(temporary, file);
  });
  writes = operation.catch(() => undefined);
  return operation;
}
