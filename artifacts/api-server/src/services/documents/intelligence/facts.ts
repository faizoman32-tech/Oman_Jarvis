/**
 * Pulls dates, deadlines and money amounts out of document text. Every value keeps
 * its position and a short excerpt, so an answer can say where it came from.
 * Identity numbers are deliberately not extracted (data minimisation).
 */

export type SourceFact = {
  /** Normalised value: an ISO date for dates, the exact text for amounts. */
  value: string;
  /** The nearby wording that gives the value its meaning ("expires", "total"), or null. */
  label: string | null;
  /** Character offset in the extracted text. */
  sourceOffset: number;
  excerpt: string;
};

export type KeyFacts = {
  dates: SourceFact[];
  deadlines: SourceFact[];
  amounts: SourceFact[];
};

const MAX_FACTS = 40;
const EXCERPT_CHARS = 160;
const LABEL_WINDOW = 80;
const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const LABEL_CUE = /(total amount|amount due|total|balance|fee|price|salary|payment|invoice|rent|premium)\b/gi;
/** What a date is for: the words just before it. Deadline wording is one kind of label. */
const DATE_LABEL_CUE = /(date of birth|date of issue|issued(?: on)?|start date|commencing|effective(?: from)?|signed(?: on)?|term ends|probation period ends|follow-?up|appointment|next visit|expir\w*|valid (?:until|till|through)|due (?:on|by|date)?|deadline|renew\w*|last day|ends? on|starts? on)\b/gi;
const DEADLINE_WORD = /^(expir\w*|valid (?:until|till|through)|due\b.*|deadline|renew\w*|last day|ends? on|term ends|probation period ends)$/i;
const MONTH = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const DATE_PATTERNS: RegExp[] = [
  /\b(\d{4})-(\d{2})-(\d{2})\b/g,
  /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g,
  new RegExp(`\\b(\\d{1,2})\\s+${MONTH}\\s*,?\\s+(\\d{4})\\b`, "gi"),
  new RegExp(`\\b${MONTH}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "gi"),
];
const AMOUNT = /(?:AED|USD|EUR|SAR|GBP|\$|€|£)\s?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\b\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?\s?(?:AED|USD|EUR|SAR|GBP)\b/g;

const DATE_SHAPED = /^(\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}-\d{4})$/;

/**
 * Masks identifier-like tokens (passport, ID and licence numbers) that sit near a
 * date, so an excerpt never carries them. Dates and amounts are left readable.
 */
export function maskIdentifiers(text: string): string {
  return text.replace(/\b[A-Za-z0-9][A-Za-z0-9-]{4,}\b/g, (token) => {
    if (DATE_SHAPED.test(token)) return token;
    const digits = (token.match(/\d/g) ?? []).length;
    const mixed = /[A-Za-z]/.test(token) && digits >= 4;
    // Plain years ("2026") have four digits and no letters, so they stay readable.
    return mixed || digits >= 7 ? "[number]" : token;
  });
}

function excerptAt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + length + 60);
  const collapsed = maskIdentifiers(text.slice(start, end).replace(/\s+/g, " ").trim());
  return collapsed.length > EXCERPT_CHARS ? `${collapsed.slice(0, EXCERPT_CHARS)}…` : collapsed;
}

/** The last matching cue in the words just before a value. */
function labelBefore(text: string, index: number, cue: RegExp): string | null {
  const before = text.slice(Math.max(0, index - LABEL_WINDOW), index);
  let found: string | null = null;
  for (const match of before.matchAll(new RegExp(cue.source, "gi"))) found = match[1]?.toLocaleLowerCase() ?? match[0].toLocaleLowerCase();
  return found;
}

function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** Reads one date match into ISO form. Day-first numeric dates are used (common in the Gulf and Europe). */
function normaliseDate(match: RegExpExecArray, pattern: number): string | null {
  if (pattern === 0) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  if (pattern === 1) return isoDate(Number(match[3]), Number(match[2]), Number(match[1]));
  if (pattern === 2) return isoDate(Number(match[3]), MONTHS[match[2]!.slice(0, 3).toLowerCase()]!, Number(match[1]));
  return isoDate(Number(match[3]), MONTHS[match[1]!.slice(0, 3).toLowerCase()]!, Number(match[2]));
}

export function extractKeyFacts(text: string | null): KeyFacts {
  const empty: KeyFacts = { dates: [], deadlines: [], amounts: [] };
  if (!text) return empty;
  const dates: SourceFact[] = [];
  const seen = new Set<number>();
  DATE_PATTERNS.forEach((pattern, index) => {
    for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
      const value = normaliseDate(match as RegExpExecArray, index);
      if (!value || match.index === undefined || seen.has(match.index)) continue;
      seen.add(match.index);
      dates.push({
        value,
        label: labelBefore(text, match.index, DATE_LABEL_CUE) ?? null,
        sourceOffset: match.index,
        excerpt: excerptAt(text, match.index, match[0].length),
      });
    }
  });
  dates.sort((left, right) => left.sourceOffset - right.sourceOffset);

  const amounts: SourceFact[] = [];
  for (const match of text.matchAll(AMOUNT)) {
    if (match.index === undefined) continue;
    amounts.push({
      value: match[0].trim(),
      label: labelBefore(text, match.index, LABEL_CUE),
      sourceOffset: match.index,
      excerpt: excerptAt(text, match.index, match[0].length),
    });
  }

  // A deadline is a date whose label is deadline wording; other labelled dates (birth, visits, start) are not deadlines.
  const deadlines = dates.filter((date) => date.label !== null && DEADLINE_WORD.test(date.label.trim()));
  return {
    dates: dates.slice(0, MAX_FACTS),
    deadlines: deadlines.slice(0, MAX_FACTS),
    amounts: amounts.slice(0, MAX_FACTS),
  };
}
