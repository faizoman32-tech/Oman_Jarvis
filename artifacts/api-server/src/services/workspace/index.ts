import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, relative, dirname, join, sep } from "node:path";
import { spawn } from "node:child_process";

const root = resolve(process.env.JARVIS_WORKSPACE_DIR || ".jarvis/projects/default");
const MAX_FILE = 1_000_000;

function filePath(name: string): string {
  if (!name || name.includes("\0") || name.includes("\\") || name.split("/").some(p => !p || p === "." || p === "..")) throw new Error("Invalid file name.");
  const path = resolve(root, name);
  if (!path.startsWith(root + sep)) throw new Error("Invalid file name.");
  return path;
}

export async function listFiles(): Promise<string[]> {
  await mkdir(root, { recursive: true });
  const files: string[] = [];
  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > 8 || files.length >= 1000) return;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path, depth + 1);
      else if (entry.isFile()) files.push(relative(root, path).split(sep).join("/"));
      if (files.length >= 1000) break;
    }
  }
  await visit(root, 0);
  return files.sort();
}

export async function readProjectFile(name: string): Promise<string> {
  const content = await readFile(filePath(name), "utf8");
  if (content.length > MAX_FILE) throw new Error("File is too large.");
  return content;
}
export async function saveProjectFile(name: string, text: string): Promise<void> {
  if (text.length > MAX_FILE) throw new Error("File is too large.");
  const path = filePath(name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

/** Runs a user-entered command in the selected local project directory. */
export async function runProjectCommand(command: string): Promise<{ output: string; exitCode: number | null }> {
  if (!command.trim() || command.length > 2000) throw new Error("Enter a command under 2000 characters.");
  await mkdir(root, { recursive: true });
  return new Promise(resolveResult => {
    const child = spawn(command, { cwd: root, shell: true, windowsHide: true });
    let output = "";
    const append = (chunk: Buffer) => { if (output.length < 100000) output += chunk.toString().slice(0, 100000 - output.length); };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const timer = setTimeout(() => { child.kill(); }, 60_000);
    child.on("error", error => { output += error.message; });
    child.on("close", exitCode => {
      clearTimeout(timer);
      resolveResult({ output, exitCode });
    });
  });
}

export function projectDirectory(): string { return root; }
