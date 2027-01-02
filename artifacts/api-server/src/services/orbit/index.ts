import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export const orbitStates = ["saved", "reviewing", "sent", "followup", "closed"] as const;
export type OrbitState = typeof orbitStates[number];
export type Orbit = { id: string; company: string; role: string; url: string; state: OrbitState; createdAt: string; updatedAt: string };

export function createOrbitStore(file = resolve(process.env.JARVIS_ORBIT_FILE || ".jarvis/orbits.json")) {
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(fn);
    queue = result.catch(() => undefined);
    return result;
  }
  async function read(): Promise<Orbit[]> {
    try {
      const data: unknown = JSON.parse(await readFile(file, "utf8"));
      if (!Array.isArray(data)) throw new Error("Invalid Orbit storage.");
      return data as Orbit[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  async function write(items: Orbit[]) {
    await mkdir(dirname(file), { recursive: true });
    const temp = file + "." + randomUUID() + ".tmp";
    await writeFile(temp, JSON.stringify(items), "utf8");
    await rename(temp, file);
  }
  return {
    list: () => serial(read),
    add: (company: string, role: string, address: string) => serial(async () => {
      company = company.trim(); role = role.trim();
      if (!company || !role || company.length > 120 || role.length > 120) throw new Error("Use a short company and role.");
      const url = new URL(address.trim());
      if (url.protocol !== "https:" || url.username || url.password || url.href.length > 1000) throw new Error("Use an HTTPS link.");
      const items = await read();
      const existing = items.find(item => item.url === url.href);
      if (existing) return existing;
      if (items.length >= 500) throw new Error("Orbit storage is full.");
      const now = new Date().toISOString();
      const item: Orbit = { id: randomUUID(), company, role, url: url.href, state: "saved", createdAt: now, updatedAt: now };
      items.push(item); await write(items); return item;
    }),
    transition: (id: string, state: OrbitState) => serial(async () => {
      const items = await read();
      const item = items.find(value => value.id === id);
      if (!item) throw new Error("Orbit not found.");
      if (!reviewTransitions(item.state).includes(state)) throw new Error("This action is no longer available. Open the review again.");
      item.state = state;
      item.updatedAt = new Date().toISOString();
      await write(items);
      return item;
    }),
    update: (id: string, state: OrbitState) => serial(async () => {
      if (!orbitStates.includes(state)) throw new Error("Unknown state.");
      const items = await read();
      const item = items.find(value => value.id === id);
      if (!item) throw new Error("Orbit not found. Use /orbit list for its full ID.");
      item.state = state; item.updatedAt = new Date().toISOString();
      await write(items); return item;
    }),
  };
}
export const orbitStore = createOrbitStore();

export function formatOrbit(item: Orbit) {
  return item.id + "\n" + item.company + " · " + item.role + "\n" + item.state + "\n" + item.url;
}
export function codeSearchReply(text: string) {
  return text.replace(/\bJobs listed\b/g, "Opportunities listed")
    .replace(/\bjob title\b/g, "role")
    .replace(/\bNo matching listings\b/g, "No matching opportunities")
    .replace(/\bjob feed\b/g, "opportunity feed")
    .replace(/\/jobs accountant Dubai/g, "/orbit find accountant Dubai");
}

export function reviewTransitions(state: OrbitState): OrbitState[] {
  switch (state) {
    case "saved": return ["reviewing", "closed"];
    case "reviewing": return ["followup", "closed"];
    case "sent": return ["followup", "closed"];
    case "followup": return ["closed"];
    default: return [];
  }
}

export const REVIEW_PAGE_SIZE = 8;
export function reviewPagination(items: Orbit[], requested = 0) {
  const open = items.filter(item => item.state !== "closed")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const totalPages = Math.max(1, Math.ceil(open.length / REVIEW_PAGE_SIZE));
  const page = Math.min(totalPages - 1, Math.max(0, Number.isSafeInteger(requested) ? requested : 0));
  return { page, totalPages, items: open.slice(page * REVIEW_PAGE_SIZE, (page + 1) * REVIEW_PAGE_SIZE) };
}

export function reviewPage(items: Orbit[]): Orbit[] {
  return reviewPagination(items).items;
}
