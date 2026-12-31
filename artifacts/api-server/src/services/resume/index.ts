import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const MAX_BYTES = 10 * 1024 * 1024;
const directory = () => resolve(process.env.JARVIS_RESUME_DIR || ".jarvis/resume");
const extensions = new Set([".pdf", ".doc", ".docx"]);
type ResumeMetadata = { version: string; name: string; extension: string; size: number };

export async function getResume() {
  try {
    const meta = JSON.parse(await readFile(join(directory(), "current.json"), "utf8")) as ResumeMetadata;
    if (!/^[0-9a-f-]{36}$/i.test(meta.version) || !extensions.has(meta.extension)) throw new Error("Invalid saved CV.");
    const path = join(directory(), meta.version + meta.extension);
    const file = await stat(path);
    if (!file.isFile() || file.size !== meta.size) throw new Error("The saved CV is unavailable.");
    return { ...meta, path };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

let queue: Promise<unknown> = Promise.resolve();
export function saveResume(name: string, data: Uint8Array): Promise<{ name: string; size: number }> {
  const operation = queue.then(async () => {
    const safeName = basename(name.replace(/\\/g, "/")).slice(0, 180);
    const extension = extname(safeName).toLowerCase();
    if (!extensions.has(extension) || !data.length || data.length > MAX_BYTES) {
      throw new Error("Send a PDF, DOC or DOCX file under 10 MB.");
    }
    const previous = await getResume();
    await mkdir(directory(), { recursive: true });
    const meta: ResumeMetadata = { version: randomUUID(), name: safeName, extension, size: data.length };
    const path = join(directory(), meta.version + extension);
    await writeFile(path, data);
    const temporary = join(directory(), meta.version + ".json.tmp");
    await writeFile(temporary, JSON.stringify(meta), "utf8");
    await rename(temporary, join(directory(), "current.json"));
    if (previous) await unlink(previous.path).catch(() => undefined);
    return { name: meta.name, size: meta.size };
  });
  queue = operation.catch(() => undefined);
  return operation;
}
