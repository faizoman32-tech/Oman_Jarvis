import { randomUUID } from "node:crypto";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { readBylaws } from "../bylaws";
import type { AIProvider } from "../ai/types";
import { listFiles, readProjectFile, saveProjectFile, runProjectCommand, projectDirectory } from "../workspace";

type Change = { name: string; before: string | null; text: string };
export type CodingPlan = { id: string; summary: string; changes: Change[]; expiresAt: number };
const plans = new Map<string, CodingPlan>();
const MAX_FILES = 12;
const CHECKS = ["typecheck", "test", "build", "lint"] as const;
type Check = typeof CHECKS[number];

export function isCodeFile(name: string): boolean {
  return name.length <= 240 && /^[A-Za-z0-9_./-]+$/.test(name) &&
    name.split("/").every(part => part.length > 0 && !part.startsWith(".")) &&
    /\.(?:ts|tsx|js|jsx|mjs|cjs|json|css|html|md|py|txt|yaml|yml|toml|sql|go|rs|java|kt|dart|vue|svelte)$/i.test(name) &&
    !/(?:^|\/)(?:node_modules|dist|build|coverage)(?:\/|$)/i.test(name);
}

function jsonObject(content: string | null): Record<string, unknown> {
  const raw = (content ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid agent response.");
  return value as Record<string, unknown>;
}

async function currentFile(name: string): Promise<string | null> {
  try { return await readProjectFile(name); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function generateCodingPlan(goal: string, provider: AIProvider, feedback = "", signal?: AbortSignal): Promise<CodingPlan> {
  if (!goal.trim() || goal.length > 4000 || feedback.length > 12000) throw new Error("Enter a short project goal.");
  const files = (await listFiles()).filter(isCodeFile);
  const bylaws = await readBylaws();
  const selection = await provider.complete([
    { role: "system", content: "You are a software coding agent. Plan a small implementation. Return JSON only with summary (string) and files (array of up to 12 relative file paths to read or create). Choose existing files that need changes and any new files. User Bylaws within applicable limits: " + bylaws },
    { role: "user", content: JSON.stringify({ goal, feedback, projectFiles: files.slice(0, 500) }) },
  ], [], signal, { toolChoice: "none" });
  const outline = jsonObject(selection.content);
  if (!Array.isArray(outline.files) || !outline.files.length || outline.files.length > MAX_FILES ||
      outline.files.some(name => typeof name !== "string" || !isCodeFile(name)) ||
      new Set(outline.files).size !== outline.files.length) throw new Error("The agent returned an invalid file plan. Try a smaller goal.");
  const names = outline.files as string[];
  const originals = await Promise.all(names.map(currentFile));
  if (originals.some(text => text !== null && text.length > 80000) ||
      originals.reduce<number>((size, text) => size + (text?.length ?? 0), 0) > 200000) {
    throw new Error("The selected files are too large. Try a smaller goal.");
  }
  const generated = await provider.complete([
    { role: "system", content: "Implement the requested software change in the listed files. Return JSON only: {summary: string, changes: [{name: string, text: string}]}. Each text must be the complete file contents. Only use the provided file names. Omit unchanged files. Do not claim to have run anything. Follow active Bylaws within applicable limits: " + bylaws },
    { role: "user", content: JSON.stringify({ goal, feedback, outline: outline.summary, files: names.map((name, i) => ({ name, text: originals[i] })) }) },
  ], [], signal, { toolChoice: "none" });
  const result = jsonObject(generated.content);
  if (!Array.isArray(result.changes) || !result.changes.length || result.changes.length > MAX_FILES) throw new Error("The agent returned no usable changes.");
  const changes: Change[] = [];
  let size = 0;
  for (const value of result.changes) {
    if (!value || typeof value !== "object" || typeof value.name !== "string" ||
        !names.includes(value.name) || changes.some(change => change.name === value.name) ||
        typeof value.text !== "string" || value.text.length > 80000) throw new Error("The agent returned an invalid change.");
    size += value.text.length;
    if (size > 200000) throw new Error("The proposed changes are too large.");
    changes.push({ name: value.name, before: originals[names.indexOf(value.name)] ?? null, text: value.text });
  }
  if (signal?.aborted) throw new Error("Plan cancelled.");
  const now = Date.now();
  for (const [id, plan] of plans) if (plan.expiresAt <= now) plans.delete(id);
  if (plans.size >= 30) throw new Error("Too many pending plans. Try again later.");
  const plan: CodingPlan = { id: randomUUID(), summary: typeof result.summary === "string" ? result.summary.slice(0, 4000) : "Proposed changes", changes, expiresAt: now + 30 * 60_000 };
  plans.set(plan.id, plan);
  return plan;
}

export async function applyCodingPlan(id: string): Promise<{ applied: string[] }> {
  const plan = plans.get(id);
  if (!plan || plan.expiresAt <= Date.now()) throw new Error("This plan expired. Generate a new plan.");
  // Claim the plan before awaiting file operations so it cannot be applied twice.
  plans.delete(id);
  for (const change of plan.changes) {
    if (await currentFile(change.name) !== change.before) throw new Error("A file changed since the preview. Generate a new plan.");
  }
  const applied: string[] = [];
  try {
    for (const change of plan.changes) {
      await saveProjectFile(change.name, change.text);
      applied.push(change.name);
    }
  } catch {
    throw new Error("Could not finish writing. Files already written: " + (applied.join(", ") || "none") + ".");
  }
  return { applied };
}

export async function availableChecks(): Promise<Check[]> {
  const raw = await currentFile("package.json");
  if (!raw) return [];
  const pkg = jsonObject(raw);
  const scripts = pkg.scripts;
  if (!scripts || typeof scripts !== "object") return [];
  return CHECKS.filter(check => typeof (scripts as Record<string, unknown>)[check] === "string");
}

export async function runCodingCheck(check: string) {
  if (!(await availableChecks()).includes(check as Check)) throw new Error("That project check is unavailable.");
  const files = await listFiles();
  const manager = files.includes("pnpm-lock.yaml") ? "pnpm" : "npm";
  const command = manager + " run " + check;
  return { command, ...await runProjectCommand(command) };
}

export function getCodingPlan(id: string): CodingPlan | undefined {
  const plan = plans.get(id);
  return plan && plan.expiresAt > Date.now() ? plan : undefined;
}

type AppProcess = { child: ChildProcess; script: "start" | "dev"; output: string; state: "running" | "exited"; exitCode: number | null };
let app: AppProcess | undefined;
export function codingAppStatus() {
  return app ? { script: app.script, state: app.state, output: app.output, exitCode: app.exitCode } : { state: "stopped" as const };
}
export async function startCodingApp(script: string) {
  if (script !== "start" && script !== "dev") throw new Error("Choose a start or dev script.");
  if (app?.state === "running") throw new Error("A project app is already running.");
  const raw = await currentFile("package.json");
  const pkg = raw ? jsonObject(raw) : {};
  const scripts = pkg.scripts as Record<string, unknown> | undefined;
  if (typeof scripts?.[script] !== "string") throw new Error("That project script is unavailable.");
  const manager = (await listFiles()).includes("pnpm-lock.yaml") ? "pnpm" : "npm";
  const child = spawn(manager + " run " + script, { cwd: projectDirectory(), shell: true, windowsHide: true, detached: process.platform !== "win32" });
  const running: AppProcess = { child, script, output: "", state: "running", exitCode: null };
  app = running;
  const append = (chunk: Buffer) => { running.output = (running.output + chunk.toString()).slice(-40000); };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  child.on("error", error => { running.output = (running.output + error.message).slice(-40000); running.state = "exited"; });
  child.on("close", code => { running.state = "exited"; running.exitCode = code; });
  return { command: manager + " run " + script, ...codingAppStatus() };
}

export async function stopCodingApp() {
  const running = app;
  if (!running || running.state !== "running" || !running.child.pid) return codingAppStatus();
  if (process.platform === "win32") {
    await promisify(execFile)("taskkill", ["/PID", String(running.child.pid), "/T", "/F"]);
  } else {
    process.kill(-running.child.pid, "SIGTERM");
  }
  if (running.state === "running") {
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 5000);
      running.child.once("close", () => { clearTimeout(timer); resolve(); });
    });
  }
  return codingAppStatus();
}

export async function availableAppScripts(): Promise<Array<"start" | "dev">> {
  const raw = await currentFile("package.json");
  if (!raw) return [];
  const scripts = jsonObject(raw).scripts as Record<string, unknown> | undefined;
  return (["start", "dev"] as const).filter(name => typeof scripts?.[name] === "string");
}
export async function hasCodingPackage(): Promise<boolean> {
  return (await currentFile("package.json")) !== null;
}
export async function installCodingDependencies() {
  if (!(await hasCodingPackage())) throw new Error("No package manifest is available.");
  const manager = (await listFiles()).includes("pnpm-lock.yaml") ? "pnpm" : "npm";
  const command = manager + " install";
  return { command, ...await runProjectCommand(command) };
}
