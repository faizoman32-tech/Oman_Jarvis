import { braveSearch, isWebSearchConfigured } from "../tools/web-search";

export function jobSearchQuery(text: string): string | undefined {
  const command = /^\/jobs(?:\s+(.+))?$/i.exec(text.trim());
  if (command) return command[1]?.trim() || "typing centre jobs Dubai";
  if (/\b(job|jobs|vacanc(?:y|ies)|hiring|employment|recruitment)\b/i.test(text) &&
      /\b(check|find|search|available|availability|current|today|latest|hiring|vacanc(?:y|ies))\b/i.test(text)) {
    return text.trim().slice(0, 400);
  }
  return undefined;
}

export async function searchJobs(query: string): Promise<string> {
  if (!isWebSearchConfigured()) return "Job search is unavailable until BRAVE_SEARCH_API_KEY is configured on the Jarvis server.";
  const normalized = query.replace(/\btypins\s+t\b/gi, "typing centre").replace(/\bcuurent\b/gi, "current").replace(/\bavailabltiy\b/gi, "availability").replace(/^.*?\b(?:job|jobs)\s+availability\s+(?:of|for)\s+/i, "");
  try {
    const results = await braveSearch(normalized + " job vacancies " + new Date().getFullYear(), 5);
    if (!results.length) return "I found no matching search results. Try a job title and city.";
    return [
      "Current web search results for " + normalized + ".",
      "These are search results. Check each listing for its date and whether applications are still open.",
      ...results.map((item, index) => (index + 1) + ". " + item.title + "\n" + item.snippet + "\n" + item.url),
    ].join("\n\n");
  } catch (error) {
    return error instanceof Error ? "Job search could not complete. " + error.message : "Job search could not complete. Please try again.";
  }
}
