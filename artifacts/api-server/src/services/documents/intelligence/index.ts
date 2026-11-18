import { classifyDocument, type Classification } from "./classify";
import { extractKeyFacts, type KeyFacts } from "./facts";
import { extractStructured, type StructuredResult } from "./structured";

export { classifyDocument, type Classification } from "./classify";
export { extractKeyFacts, type KeyFacts, type SourceFact } from "./facts";
export { extractStructured, type StructuredResult, type StructuredValue } from "./structured";
export {
  GENERAL_CATEGORY_ID,
  getDocumentCategory,
  listDocumentCategories,
  registerDocumentCategory,
  type DocumentCategory,
  type Sensitivity,
  type StructuredField,
} from "./categories";

export const INTELLIGENCE_VERSION = 2;

/** Stored with each document. Derived from the file, never written by a model. */
export type DocumentIntelligence = {
  version: typeof INTELLIGENCE_VERSION;
  classification: Classification;
  facts: KeyFacts;
  /** The category's fields, filled from the facts, and the ones the document does not show. */
  structured: StructuredResult;
  /** "text": read from the file's own text layer. "ocr": read from an image. */
  textOrigin: "text" | "ocr" | null;
};

/**
 * Domain-independent analysis of one document. Pure: no database, no network,
 * so it can run on any extracted text and be tested on its own.
 */
export function analyzeDocument(input: { filename: string; text: string | null; textOrigin?: "text" | "ocr" }): DocumentIntelligence {
  const classification = classifyDocument(input);
  const facts = extractKeyFacts(input.text);
  return {
    version: INTELLIGENCE_VERSION,
    classification,
    facts,
    structured: extractStructured(classification.categoryId, facts),
    textOrigin: input.text ? (input.textOrigin ?? "text") : null,
  };
}
