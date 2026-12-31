import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export const MAX_BYLAWS_LENGTH = 12000;
const location = () => resolve(process.env.JARVIS_BYLAWS_FILE || ".jarvis/bylaws.json");

export async function readBylaws(): Promise<string> {
  try {
    const data: unknown = JSON.parse(await readFile(location(), "utf8"));
    if (!data || typeof data !== "object" || !("text" in data) ||
        typeof data.text !== "string" || data.text.length > MAX_BYLAWS_LENGTH) {
      throw new Error("The Bylaws file is invalid.");
    }
    return data.text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export async function saveBylaws(text: string): Promise<void> {
  if (text.length > MAX_BYLAWS_LENGTH) throw new Error("Bylaws are too long.");
  const file = location();
  await mkdir(dirname(file), { recursive: true });
  const temporary = file + "." + randomUUID() + ".tmp";
  await writeFile(temporary, JSON.stringify({ text }), "utf8");
  await rename(temporary, file);
}
