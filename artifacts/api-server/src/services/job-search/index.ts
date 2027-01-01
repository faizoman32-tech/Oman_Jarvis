export function jobSearchQuery(text: string): string | undefined {
  const command = /^\/jobs(?:\s+(.+))?$/i.exec(text.trim());
  if (command) return command[1]?.trim() || "typing centre jobs Dubai";
  if (/\b(job|jobs|vacanc(?:y|ies)|hiring|employment|recruitment)\b/i.test(text) &&
      /\b(check|find|search|available|availability|current|cuurent|today|latest|hiring|vacanc(?:y|ies))\b/i.test(text)) {
    return text.trim().slice(0, 400);
  }
  return undefined;
}

export function jobFilters(query: string): { keywords: string; emirate?: string } {
  let text = query.toLowerCase()
    .replace(/\btypins\s+t\b/g, "typing centre")
    .replace(/\b(?:cuurent|availabltiy)\b/g, "")
    .replace(/\b(?:please|check|find|search|current|today|latest|availability|available|jobs?|vacanc(?:y|ies)|hiring|employment|recruitment|for|of|in|the|me)\b/g, " ")
    .replace(/[?.,!]/g, " ");
  const cities = ["abu dhabi", "ras al khaimah", "umm al quwain", "dubai", "sharjah", "ajman", "fujairah"];
  const city = cities.find(value => text.includes(value));
  if (city) text = text.replace(city, " ");
  return { keywords: text.replace(/\s+/g, " ").trim().slice(0, 100), ...(city ? { emirate: city.replace(/ /g, "-") } : {}) };
}

type Job = { title?: unknown; employer?: unknown; location?: unknown; posted?: unknown; url?: unknown };

export function matchesJobTitle(title: unknown, keywords: string): boolean {
  if (typeof title !== "string") return false;
  const normalized = title.toLowerCase();
  if (/^typing cent(?:re|er)$|^typist$|^typing$/i.test(keywords)) return /\b(?:typist|typing)\b/i.test(normalized);
  const words = keywords.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every(word => normalized.includes(word));
}
const plain = (value: unknown, max: number) => typeof value === "string" ? value.replace(/[\r\n]+/g, " ").trim().slice(0, max) : "";

export function profileOverlap(title: string, profile: string): number {
  const words = (value: string) => new Set(value.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const known = words(profile);
  return [...words(title)].filter(word => known.has(word)).length;
}

export async function searchJobs(query: string, profile?: string): Promise<string> {
  const { keywords, emirate } = jobFilters(query);
  if (!keywords) return "Please include a job title, for example /jobs accountant Dubai.";
  const url = new URL("https://gulfjobsites.com/uae/api/jobs.json");
  const searchTerm = /^typing cent(?:re|er)$/i.test(keywords) ? "typist" : keywords;
  url.searchParams.set("q", searchTerm);
  if (emirate) url.searchParams.set("emirate", emirate);
  url.searchParams.set("posted", "30d");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error();
    const data = await response.json() as { jobs?: Job[]; see_all?: unknown };
    if (!Array.isArray(data.jobs)) throw new Error();
    const jobs = data.jobs.filter(job => {
      if (!matchesJobTitle(job.title, keywords)) return false;
      try { return typeof job.url === "string" && new URL(job.url).hostname === "gulfjobsites.com" && new URL(job.url).protocol === "https:"; }
      catch { return false; }
    });
    if (profile) jobs.sort((a, b) => profileOverlap(plain(b.title, 180), profile) - profileOverlap(plain(a.title, 180), profile));
    const results = jobs.slice(0, 5);
    const search = new URL("https://gulfjobsites.com/uae/search/");
    search.search = url.search;
    if (!results.length) return "No matching listings in the last 30 days on GulfJobSites for " + keywords + (emirate ? " in " + emirate : "") + ".\nTry a related title or browse " + search.toString();
    return [
      "Jobs listed in the last 30 days on GulfJobSites for " + keywords + (emirate ? " in " + emirate : "") + ".",
      ...results.map((job, i) => (i + 1) + ". " + plain(job.title, 180) + " — " + plain(job.employer, 120) +
        "\n" + plain(job.location, 100) + " · " + plain(job.posted, 20) + "\n" + job.url),
      (profile ? "Ranked by simple title and Profile Pack word overlap. Review each result. " : "") + "Check each listing for current availability. Source: GulfJobSites.",
    ].join("\n\n");
  } catch {
    return "The UAE job feed is temporarily unavailable. Please try again later.";
  }
}
