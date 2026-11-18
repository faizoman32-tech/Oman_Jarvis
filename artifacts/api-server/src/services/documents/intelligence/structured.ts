import { getDocumentCategory } from "./categories";
import type { KeyFacts, SourceFact } from "./facts";

/** A field's value with the place in the text it came from. */
export type StructuredValue = {
  value: string;
  label: string;
  sourceOffset: number;
  excerpt: string;
};

export type StructuredResult = {
  /** One entry per field the category defines. Null when the document does not contain it. */
  fields: Record<string, StructuredValue | null>;
  /** Fields the category expects but the document does not show. Reported, never guessed. */
  missing: string[];
};

/**
 * Fills a category's fields from the extracted facts. A field takes the first fact whose
 * label matches, trying the field's labels in the order the category lists them, so
 * "total amount" wins over a plain "balance".
 */
export function extractStructured(categoryId: string, facts: KeyFacts): StructuredResult {
  const category = getDocumentCategory(categoryId);
  const fields: Record<string, StructuredValue | null> = {};
  const missing: string[] = [];
  for (const field of category?.fields ?? []) {
    const pool: SourceFact[] = field.kind === "date" ? facts.dates : facts.amounts;
    let found: SourceFact | undefined;
    for (const wanted of field.labels) {
      found = pool.find((fact) => fact.label !== null && fact.label.toLowerCase().includes(wanted));
      if (found) break;
    }
    fields[field.name] = found
      ? { value: found.value, label: found.label!, sourceOffset: found.sourceOffset, excerpt: found.excerpt }
      : null;
    if (!found) missing.push(field.name);
  }
  return { fields, missing };
}
