export const defaultTimeZone = () => process.env.JARVIS_TIMEZONE?.trim() || "Asia/Dubai";

function parts(date: Date, zone: string) {
  const values = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(values.find(value => value.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

function localInstant(year: number, month: number, day: number, hour: number, minute: number, zone: string): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const p = parts(new Date(guess), zone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const delta = target - shown;
    if (!delta) break;
    guess += delta;
  }
  const result = new Date(guess);
  const p = parts(result, zone);
  if (p.year !== year || p.month !== month || p.day !== day || p.hour !== hour || p.minute !== minute) {
    throw new Error("That local time does not exist in this time zone.");
  }
  return result;
}

export function nextDaily(date: Date, zone: string): Date {
  const p = parts(date, zone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return localInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), p.hour, p.minute, zone);
}

export type ParsedReminder = { task: string; dueAt: string; repeat?: "daily"; timeZone: string };
export function parseReminder(text: string, now = new Date(), zone = defaultTimeZone()): ParsedReminder | undefined {
  const words: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12" };
  const normalized = text.toLowerCase().replace(/\b([ap])\s*\.?\s*m\.?(?=\s|$)/g, "$1m")
    .replace(/^\s*remind me at (.+?) to (.+?)\s*$/, "remind me to $2 at $1")
    .replace(/\bat (one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g, (_, word: string) => "at " + words[word])
    .replace(/\s+in the morning\b/g, " am").replace(/\s+in the (?:afternoon|evening)\b/g, " pm");
  const match = /^\s*(?:\/remind(?:@\w+)?|remind me(?: to)?)\s+(.+?)\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(today|tomorrow|every day|daily)?\s*[.!]?\s*$/i.exec(normalized);
  if (!match) return undefined;
  let task = match[1]!.trim();
  const daily = /\b(?:every day|daily)\b/i.test(task + " " + (match[5] ?? ""));
  task = task.replace(/\b(?:every day|daily|today|tomorrow)\b/gi, "").trim();
  let hour = Number(match[2]), minute = Number(match[3] ?? 0);
  const ampm = match[4]?.toLowerCase();
  if (!task || task.length > 900 || minute > 59 || (ampm ? hour < 1 || hour > 12 : hour > 23)) return undefined;
  if (ampm) hour = hour % 12 + (ampm === "pm" ? 12 : 0);
  try {
    const p = parts(now, zone);
    const tomorrow = match[5]?.toLowerCase() === "tomorrow" || /\btomorrow\b/i.test(match[1] ?? "");
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day + (tomorrow ? 1 : 0)));
    let due = localInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, minute, zone);
    if (due <= now) {
      if (match[5]?.toLowerCase() === "today") return undefined;
      due = nextDaily(due, zone);
    }
    return { task, dueAt: due.toISOString(), ...(daily ? { repeat: "daily" as const } : {}), timeZone: zone };
  } catch { return undefined; }
}
