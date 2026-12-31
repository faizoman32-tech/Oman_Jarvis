import { nextDaily, defaultTimeZone } from "../reminder-time";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { getOwnerNotifier } from "../integrations";

export type Reminder = {
  id: string;
  text: string;
  dueAt: string;
  state: "pending" | "sent" | "failed";
  detail?: string;
  repeat?: "daily";
  timeZone?: string;
  personalized?: boolean;
};

export function createReminderStore(file = resolve(process.env.JARVIS_REMINDERS_FILE || ".jarvis/reminders.json")) {
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }
  async function read(): Promise<Reminder[]> {
    try {
      const data: unknown = JSON.parse(await readFile(file, "utf8"));
      if (!Array.isArray(data)) throw new Error("Invalid reminders file.");
      return data as Reminder[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  async function write(items: Reminder[]) {
    await mkdir(dirname(file), { recursive: true });
    const temporary = file + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(items), "utf8");
    await rename(temporary, file);
  }
  return {
    list: () => serial(read),
    add: (text: string, dueAt: string, options: { repeat?: "daily"; timeZone?: string; personalized?: boolean } = {}) => serial(async () => {
      const items = await read();
      if (items.length >= 500) throw new Error("Reminder limit reached.");
      const item: Reminder = { id: randomUUID(), text, dueAt, state: "pending", ...options };
      items.push(item);
      await write(items);
      return item;
    }),
    remove: (id: string) => serial(async () => {
      const items = await read();
      const remaining = items.filter(item => item.id !== id);
      if (remaining.length === items.length) return false;
      await write(remaining);
      return true;
    }),
    deliverDue: () => serial(async () => {
      const notify = getOwnerNotifier();
      if (!notify) return;
      const items = await read();
      let changed = false;
      for (const item of items) {
        if (item.state !== "pending" || Date.parse(item.dueAt) > Date.now()) continue;
        // Persist the attempt first so a restart cannot send the same reminder twice.
        item.state = "failed";
        item.detail = "Delivery was interrupted.";
        await write(items);
        try {
          const result = await notify(item.personalized ? item.text : "Jarvis reminder: " + item.text);
          item.state = result.delivered > 0 ? "sent" : "failed";
          item.detail = result.failed ? "Some Telegram deliveries failed." : undefined;
          if (item.repeat === "daily" && result.delivered > 0) {
            let next = new Date(item.dueAt);
            do { next = nextDaily(next, item.timeZone || defaultTimeZone()); } while (next.getTime() <= Date.now());
            item.dueAt = next.toISOString();
            item.state = "pending";
          }
        } catch {
          item.detail = "Telegram delivery failed.";
        }
        changed = true;
        await write(items);
      }
      return changed;
    }),
  };
}

export const reminderStore = createReminderStore();
export function startReminderTimer(onError: () => void) {
  const tick = () => { void reminderStore.deliverDue().catch(onError); };
  tick();
  const timer = setInterval(tick, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}
