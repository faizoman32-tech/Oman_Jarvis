/**
 * Document categories are data, not code paths: each one has a name, a sensitivity level,
 * the cue words that suggest it, the fields it should contain, and how to process it.
 * New domains are added with registerDocumentCategory() without touching the pipeline.
 */

export type Sensitivity = "standard" | "sensitive";

/** A value the category expects to find, such as the expiry date or the total due. */
export type StructuredField = {
  /** Stable name, lowercase letters and underscores. */
  name: string;
  label: string;
  /** "date" or "amount": decides which extracted facts can fill the field. */
  kind: "date" | "amount";
  /** Lowercase words that sit next to the value in the text (for example "expires", "total"). */
  labels: readonly string[];
};

export type DocumentCategory = {
  /** Stable identifier stored with the document: lowercase letters and underscores. */
  id: string;
  label: string;
  /** Sensitive categories are flagged so answers and exports can be handled with care. */
  sensitivity: Sensitivity;
  /** Lowercase words or phrases that suggest this category. */
  cues: readonly string[];
  /**
   * How many different cues must appear. Defaults to 1. Categories that are easy to mistake for a
   * mention (a letter that names an Emirates ID is not an identity document) ask for more.
   */
  minDistinctCues?: number;
  /** Fields the category should contain. A missing one is reported, not guessed. */
  fields?: readonly StructuredField[];
  /** How a model should process this kind of document. */
  guidance?: string;
};

export const GENERAL_CATEGORY_ID = "general";

const BUILT_IN: readonly DocumentCategory[] = [
  {
    id: "personal_identity", label: "Identity document", sensitivity: "sensitive",
    cues: ["passport", "identity card", "emirates id", "national id", "date of birth", "place of birth", "nationality", "residence permit", "travel document"],
    minDistinctCues: 3,
    fields: [
      { name: "expiry", label: "Expiry date", kind: "date", labels: ["expiry", "expires", "expiry date", "valid until", "valid till", "valid through"] },
      { name: "date_of_birth", label: "Date of birth", kind: "date", labels: ["date of birth"] },
    ],
    guidance: "Confirm the document type and its validity. Report only what the owner asks; never repeat identity numbers.",
  },
  {
    id: "personal_record", label: "Personal record", sensitivity: "standard",
    cues: ["certificate of", "birth certificate", "marriage certificate", "power of attorney", "personal letter", "letter of", "agreement between", "receipt of"],
    guidance: "State who the record is for, what it certifies or agrees, and its date.",
  },
  {
    id: "education", label: "Education and learning", sensitivity: "standard",
    cues: ["chapter", "lesson", "assignment", "course", "syllabus", "textbook", "study notes", "exercise", "exam", "student", "diploma", "graduation", "lecture"],
    fields: [
      { name: "due_date", label: "Due date", kind: "date", labels: ["due", "due on", "due by", "deadline"] },
    ],
    guidance: "Explain the topic in plain language, build study notes from the headings, and list assignments with their due dates. Explain complex terms when asked.",
  },
  {
    id: "research", label: "Research paper", sensitivity: "standard",
    cues: ["abstract", "methodology", "hypothesis", "literature review", "doi", "et al.", "peer review", "references", "findings", "participants"],
    guidance: "Summarise the question, method, findings and limitations. Keep the paper's own claims separate from your comments.",
  },
  {
    id: "finance", label: "Finance", sensitivity: "standard",
    cues: ["bank statement", "invoice", "receipt", "balance", "debit", "credit", "amount due", "total amount", "vat", "iban", "budget", "investment", "tax", "statement of account", "expenses"],
    fields: [
      { name: "total_due", label: "Total due", kind: "amount", labels: ["total amount", "amount due", "total", "balance"] },
      { name: "due_date", label: "Payment due date", kind: "date", labels: ["due", "due on", "due by", "payment due"] },
    ],
    guidance: "List the amounts, the totals and the dates. Compare with other statements when asked, and flag any amount that differs from an earlier one.",
  },
  {
    id: "health", label: "Health and fitness", sensitivity: "sensitive",
    cues: ["patient", "diagnosis", "prescription", "laboratory", "lab report", "dosage", "blood", "clinic", "hospital", "medical", "symptoms", "fitness", "nutrition", "calories", "workout", "physician"],
    minDistinctCues: 2,
    fields: [
      { name: "next_visit", label: "Next visit or follow-up", kind: "date", labels: ["follow-up", "follow up", "appointment", "next visit"] },
    ],
    guidance: "Explain what the results and instructions say, in plain language. Do not diagnose or recommend treatment; point the owner to their clinician for decisions.",
  },
  {
    id: "business_career", label: "Business and career", sensitivity: "standard",
    cues: ["contract", "employment", "salary", "job description", "curriculum vitae", "resume", "proposal", "trade licence", "business report", "employer", "clause", "terms and conditions", "responsibilities", "candidate"],
    fields: [
      { name: "salary", label: "Salary", kind: "amount", labels: ["salary", "per month", "monthly"] },
      { name: "start_date", label: "Start date", kind: "date", labels: ["start date", "commencing", "effective", "starts on"] },
      { name: "end_date", label: "End or expiry date", kind: "date", labels: ["ends on", "term ends", "expires", "valid until"] },
    ],
    guidance: "Identify the parties, the obligations, the money and the dates. Flag clauses that deserve review (termination, penalties, exclusivity) without giving legal advice.",
  },
  {
    id: "technology", label: "Technology and development", sensitivity: "standard",
    cues: ["api", "endpoint", "authentication", "configuration", "stack trace", "traceback", "exception", "function", "parameter", "returns", "request", "response", "specification", "install", "npm", "changelog"],
    guidance: "Summarise the endpoints, parameters, responses and errors. For code, explain what each part does and what it depends on.",
  },
  {
    id: "creative", label: "Creative project", sensitivity: "standard",
    cues: ["storyboard", "screenplay", "fade in", "fade out", "voiceover", "shot list", "design brief", "content plan", "episode", "character", "scene", "script"],
    guidance: "Describe scenes, characters and the sequence. For briefs and plans, list the goals, deliverables and deadlines.",
  },
];

const registry = new Map<string, DocumentCategory>();

const ID_PATTERN = /^[a-z][a-z_]{1,39}$/;

/** Adds a category. Throws for an invalid or duplicate id, so categories cannot silently override each other. */
export function registerDocumentCategory(category: DocumentCategory): void {
  if (!ID_PATTERN.test(category.id)) throw new Error(`Invalid document category id "${category.id}".`);
  if (registry.has(category.id)) throw new Error(`Document category "${category.id}" is already registered.`);
  if (category.cues.length === 0) throw new Error(`Document category "${category.id}" needs at least one cue.`);
  for (const field of category.fields ?? []) {
    if (!ID_PATTERN.test(field.name)) throw new Error(`Invalid field name "${field.name}" in category "${category.id}".`);
    if (field.labels.length === 0) throw new Error(`Field "${field.name}" in category "${category.id}" needs at least one label.`);
  }
  registry.set(category.id, {
    ...category,
    minDistinctCues: Math.max(1, category.minDistinctCues ?? 1),
    cues: category.cues.map((cue) => cue.toLocaleLowerCase()),
    fields: (category.fields ?? []).map((field) => ({ ...field, labels: field.labels.map((label) => label.toLocaleLowerCase()) })),
    guidance: category.guidance ?? "",
  });
}

for (const category of BUILT_IN) registerDocumentCategory(category);
registerDocumentCategory({ id: GENERAL_CATEGORY_ID, label: "General document", sensitivity: "standard", cues: ["general"] });

export function listDocumentCategories(): DocumentCategory[] {
  return [...registry.values()];
}

export function getDocumentCategory(id: string): DocumentCategory | undefined {
  return registry.get(id);
}
