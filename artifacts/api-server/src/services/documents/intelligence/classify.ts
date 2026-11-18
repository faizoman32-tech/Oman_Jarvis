import { GENERAL_CATEGORY_ID, listDocumentCategories, type Sensitivity } from "./categories";

export type Classification = {
  categoryId: string;
  label: string;
  sensitivity: Sensitivity;
  /** 0 to 1. Low when the evidence is weak or two categories compete. */
  confidence: number;
  /** The cue words that matched, most frequent first. Never the document text itself. */
  evidence: string[];
  runnerUpId: string | null;
};

const SCAN_CHARS = 20_000;
/** The opening lines (title and first heading) say what a document is: their cues count double. */
const OPENING_CHARS = 300;
const MIN_SCORE = 2;
const MAX_OCCURRENCES_PER_CUE = 5;
const MAX_EVIDENCE = 8;

/** File types that hint at a domain, added as extra technology evidence. */
const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|py|java|go|rs|rb|php|cs|cpp|c|h|sql|ya?ml|toml|ini|xml|log)$/i;

/** Whole-word, so "api" does not match "capital" and "tax" does not match "taxi". */
function cuePattern(cue: string): RegExp {
  const escaped = cue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");
}

function countOccurrences(haystack: string, cue: string): number {
  return Math.min(haystack.match(cuePattern(cue))?.length ?? 0, MAX_OCCURRENCES_PER_CUE);
}

/**
 * Decides what kind of document this is from its name and opening text. It is
 * deterministic and explainable: the result lists the cues that matched. The
 * category set comes from the registry, so new domains need no change here.
 */
export function classifyDocument(input: { filename: string; text: string | null }): Classification {
  const haystack = `${input.filename}\n${(input.text ?? "").slice(0, SCAN_CHARS)}`.toLocaleLowerCase();
  const opening = `${input.filename}\n${(input.text ?? "").slice(0, OPENING_CHARS)}`.toLocaleLowerCase();
  const scores = listDocumentCategories()
    .filter((category) => category.id !== GENERAL_CATEGORY_ID)
    .map((category) => {
      const matches = category.cues
        .map((cue) => ({ cue, body: countOccurrences(haystack, cue), opening: countOccurrences(opening, cue) }))
        .filter((match) => match.body > 0)
        .sort((left, right) => right.body + right.opening - (left.body + left.opening));
      const byFileType = category.id === "technology" && CODE_FILE.test(input.filename);
      // Evidence is judged on the whole text first. A category that is easy to mistake for a mention
      // (an identity or health document versus a letter that merely names one) needs several different cues.
      const bodyScore = matches.reduce((sum, match) => sum + match.body, 0) + (byFileType ? 3 : 0);
      const distinct = matches.length + (byFileType ? 1 : 0);
      const qualifies = bodyScore >= MIN_SCORE && distinct >= (category.minDistinctCues ?? 1);
      // The title and opening lines then count extra, but only for a category that already qualifies.
      const score = qualifies ? bodyScore + matches.reduce((sum, match) => sum + match.opening, 0) : 0;
      return { category, score, evidence: matches.map((match) => match.cue) };
    })
    .sort((left, right) => right.score - left.score);

  const top = scores[0];
  const runnerUp = scores[1];
  if (!top || top.score < MIN_SCORE) {
    const general = listDocumentCategories().find((category) => category.id === GENERAL_CATEGORY_ID)!;
    return { categoryId: general.id, label: general.label, sensitivity: general.sensitivity, confidence: 0, evidence: [], runnerUpId: null };
  }
  const runnerScore = runnerUp?.score ?? 0;
  const confidence = Math.round((top.score / (top.score + runnerScore)) * 100) / 100;
  return {
    categoryId: top.category.id,
    label: top.category.label,
    sensitivity: top.category.sensitivity,
    confidence,
    evidence: [...top.evidence, ...(top.category.id === "technology" && CODE_FILE.test(input.filename) ? ["file type"] : [])].slice(0, MAX_EVIDENCE),
    runnerUpId: runnerUp && runnerUp.score >= MIN_SCORE ? runnerUp.category.id : null,
  };
}
