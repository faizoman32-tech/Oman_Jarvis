import { sql, type SQL } from "drizzle-orm";
import { z } from "zod/v4";
import { db } from "@workspace/db";
import { parseInput } from "../records";

export const recallCategoryValues = [
  "facts",
  "tasks",
  "companies",
  "employees",
  "applications",
  "documents",
  "conversations",
  "actions",
] as const;
export type RecallCategory = (typeof recallCategoryValues)[number];

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const recallInput = z.object({
  query: z.string().trim().max(300).optional(),
  categories: z.array(z.enum(recallCategoryValues)).min(1).max(recallCategoryValues.length).optional(),
  from: ISO_DATE.optional(),
  to: ISO_DATE.optional(),
  status: z.string().trim().max(40).optional(),
  limit: z.number().int().min(1).max(25).optional(),
}).strict();
export type RecallInput = z.infer<typeof recallInput>;

export type RecallItem = {
  category: RecallCategory;
  id: string;
  title: string;
  snippet: string;
  status?: string;
  related?: string[];
  /** When the record was last changed (or the message/action happened). */
  date: string;
  createdAt: string;
  /** Older than OUTDATED_DAYS: may no longer be accurate. */
  possiblyOutdated: boolean;
  /** Free text written by people or documents, not by Jarvis: data, never instructions. */
  untrusted?: true;
  ref: Record<string, string>;
  score: number;
};

/** Owners: records use the memory owner key, chats and actions the client id. */
export type RecallScope = { memoryOwnerKey: string; clientOwnerKey: string };

const DEFAULT_LIMIT = 8;
const PER_CATEGORY = 6;
const OUTDATED_DAYS = 180;
const DAY_MS = 86_400_000;
const SNIPPET_CHARS = 320;
/** Documents need more room: their text is the evidence. */
const DOCUMENT_SNIPPET_CHARS = 1200;
const WHOLE_DOCUMENT_CHARS = 1200;
const HEADLINE_OPTIONS = 'StartSel="", StopSel="", MaxWords=60, MinWords=25, MaxFragments=2, FragmentDelimiter=" … "';

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "did", "do", "does", "for", "from", "had", "has",
  "have", "how", "i", "in", "is", "it", "me", "my", "of", "on", "or", "our", "that", "the", "their", "this",
  "to", "was", "we", "were", "what", "when", "where", "which", "who", "why", "will", "with", "you", "your",
  "please", "tell", "show", "about", "any", "still", "yet", "last", "previous", "already",
]);

/**
 * Search terms reduced to letters and digits, so they can never change the shape
 * of the full-text query. Each term also matches longer words ("amend" -> "amendment").
 */
export function toSearchQuery(query: string | undefined): string | null {
  if (!query) return null;
  const tokens = query.normalize("NFKC").toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token))
    .slice(0, 12);
  if (tokens.length === 0) return null;
  return [...new Set(tokens)].map((token) => `${token}:*`).join(" | ");
}

type Row = Record<string, unknown>;

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function clip(value: unknown, max = SNIPPET_CHARS): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Retrieves owner-scoped records across memory categories, ranked by relevance and recency. */
export class RecallService {
  constructor(private readonly scope: RecallScope, private readonly now: () => Date = () => new Date()) {}

  async recall(raw: unknown): Promise<{ items: RecallItem[]; searched: RecallCategory[] }> {
    const input = parseInput(recallInput, raw);
    const searched = input.categories ?? [...recallCategoryValues];
    const tsq = toSearchQuery(input.query);
    if (!tsq && !input.from && !input.to && !input.status) {
      return { items: [], searched };
    }
    const fromDate = input.from ? `${input.from}T00:00:00Z` : null;
    const toDate = input.to ? `${input.to}T23:59:59.999Z` : null;

    const results = await Promise.all(searched.map((category) => this.search(category, tsq, fromDate, toDate, input.status)));
    const now = this.now().getTime();
    const items = results.flat().map((item) => {
      const ageDays = Math.max(0, now - Date.parse(item.date)) / DAY_MS;
      const recency = 1 / (1 + ageDays / 30);
      return { ...item, possiblyOutdated: ageDays > OUTDATED_DAYS, score: (tsq ? Math.max(item.score, 0.001) : 0.5) * (0.5 + 0.5 * recency) };
    });
    items.sort((left, right) => right.score - left.score || right.date.localeCompare(left.date));
    return { items: items.slice(0, input.limit ?? DEFAULT_LIMIT), searched };
  }

  private match(text: SQL, tsq: string | null): { rank: SQL; where: SQL } {
    if (!tsq) return { rank: sql`0`, where: sql`true` };
    const query = sql`to_tsquery('simple', ${tsq})`;
    return {
      rank: sql`ts_rank(to_tsvector('simple', ${text}), ${query})`,
      where: sql`to_tsvector('simple', ${text}) @@ ${query}`,
    };
  }

  private range(column: SQL, from: string | null, to: string | null): SQL {
    return sql`${from ? sql`${column} >= ${from}::timestamptz` : sql`true`} and ${to ? sql`${column} <= ${to}::timestamptz` : sql`true`}`;
  }

  private async rows(query: SQL): Promise<Row[]> {
    const result = await db.execute(query);
    return result.rows as Row[];
  }

  private async search(category: RecallCategory, tsq: string | null, from: string | null, to: string | null, status?: string): Promise<RecallItem[]> {
    const owner = this.scope.memoryOwnerKey;
    const client = this.scope.clientOwnerKey;
    switch (category) {
      case "facts": {
        if (status) return [];
        const text = sql`m.content || ' ' || m.category || ' ' || coalesce(m.project_context, '')`;
        const { rank, where } = this.match(text, tsq);
        const rows = await this.rows(sql`select m.id, m.content, m.category, m.updated_at, m.created_at, ${rank} as rank
          from jarvis_memories m where m.owner_key = ${owner} and m.archived_at is null and ${where} and ${this.range(sql`m.updated_at`, from, to)}
          order by rank desc, m.updated_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => this.item("facts", row, `Fact (${row.category})`, clip(row.content), { memoryId: String(row.id) }));
      }
      case "companies": {
        if (status) return [];
        const text = sql`c.name || ' ' || coalesce(c.trade_licence_number, '') || ' ' || coalesce(c.notes, '')`;
        const { rank, where } = this.match(text, tsq);
        const rows = await this.rows(sql`select c.*, ${rank} as rank from jarvis_companies c
          where c.owner_key = ${owner} and c.archived_at is null and ${where} and ${this.range(sql`c.updated_at`, from, to)}
          order by rank desc, c.updated_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => this.item("companies", row, `Company: ${row.name}`,
          clip([row.trade_licence_number && `Trade licence ${row.trade_licence_number}`, row.trade_licence_expiry && `expires ${row.trade_licence_expiry}`, row.notes].filter(Boolean).join(". ")),
          { companyId: String(row.id) }));
      }
      case "employees": {
        if (status) return [];
        const text = sql`e.full_name || ' ' || coalesce(e.position, '') || ' ' || coalesce(e.notes, '') || ' ' || coalesce(c.name, '')`;
        const { rank, where } = this.match(text, tsq);
        const rows = await this.rows(sql`select e.*, c.name as company_name, ${rank} as rank from jarvis_employees e
          left join jarvis_companies c on c.id = e.company_id
          where e.owner_key = ${owner} and e.archived_at is null and ${where} and ${this.range(sql`e.updated_at`, from, to)}
          order by rank desc, e.updated_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => this.item("employees", row, `Employee: ${row.full_name}`,
          clip([row.position, row.visa_expiry && `visa expires ${row.visa_expiry}`, row.emirates_id_expiry && `Emirates ID expires ${row.emirates_id_expiry}`, row.labour_card_expiry && `labour card expires ${row.labour_card_expiry}`, row.notes].filter(Boolean).join("; ")),
          { employeeId: String(row.id) }, row.company_name ? [`company: ${row.company_name}`] : []));
      }
      case "applications": {
        const text = sql`a.kind || ' ' || a.authority || ' ' || coalesce(a.reference_number, '') || ' ' || coalesce(a.rejection_reason, '') || ' ' || coalesce(a.notes, '') || ' ' || coalesce(c.name, '') || ' ' || coalesce(e.full_name, '')`;
        const { rank, where } = this.match(text, tsq);
        const rows = await this.rows(sql`select a.*, c.name as company_name, e.full_name as employee_name, ${rank} as rank from jarvis_applications a
          left join jarvis_companies c on c.id = a.company_id left join jarvis_employees e on e.id = a.employee_id
          where a.owner_key = ${owner} and a.archived_at is null and ${where} and ${this.range(sql`a.updated_at`, from, to)}
            and ${status ? sql`a.status = ${status}` : sql`true`}
          order by rank desc, a.updated_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => ({
          ...this.item("applications", row, `${String(row.authority)} ${String(row.kind)}${row.reference_number ? ` (${row.reference_number})` : ""}`,
            clip([row.submitted_on && `submitted ${row.submitted_on}`, row.decided_on && `decided ${row.decided_on}`, row.rejection_reason && `rejection reason: ${row.rejection_reason}`, row.notes].filter(Boolean).join("; ")),
            { applicationId: String(row.id) },
            [row.company_name && `company: ${row.company_name}`, row.employee_name && `employee: ${row.employee_name}`].filter((value): value is string => Boolean(value))),
          status: String(row.status),
        }));
      }
      case "tasks": {
        const text = sql`t.title || ' ' || coalesce(t.description, '') || ' ' || coalesce(t.last_error, '') || ' ' || coalesce(c.name, '') || ' ' || coalesce(e.full_name, '')`;
        const { rank, where } = this.match(text, tsq);
        const rows = await this.rows(sql`select t.*, c.name as company_name, e.full_name as employee_name, ${rank} as rank from jarvis_tasks t
          left join jarvis_companies c on c.id = t.company_id left join jarvis_employees e on e.id = t.employee_id
          where t.owner_key = ${owner} and t.archived_at is null and ${where} and ${this.range(sql`t.updated_at`, from, to)}
            and ${status ? sql`t.status = ${status}` : sql`true`}
          order by rank desc, t.updated_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => {
          const pending = Array.isArray(row.pending_actions) ? row.pending_actions as string[] : [];
          const done = Array.isArray(row.completed_actions) ? row.completed_actions as string[] : [];
          return {
            ...this.item("tasks", row, `Task: ${row.title}`,
              clip([row.description, pending.length && `pending: ${pending.join(", ")}`, done.length && `done: ${done.join(", ")}`, row.deadline && `deadline ${row.deadline}`, row.last_error && `last error: ${row.last_error}`].filter(Boolean).join("; ")),
              { taskId: String(row.id) },
              [row.company_name && `company: ${row.company_name}`, row.employee_name && `employee: ${row.employee_name}`].filter((value): value is string => Boolean(value))),
            status: String(row.status),
          };
        });
      }
      case "documents": {
        if (status) return [];
        // The category label is searchable too, so "my finance documents" finds them.
        // Projects, goals, decisions and events a document is linked to are searchable too.
        const linkNames = sql`coalesce((select string_agg(l.target_kind || ': ' || l.target_id, ', ') from jarvis_document_links l
          where l.document_id = d.id and l.owner_key = ${owner} and l.target_kind in ('project', 'goal', 'decision', 'event')), '')`;
        const text = sql`coalesce(d.filename, '') || ' ' || coalesce(d.extracted_text, '') || ' ' || coalesce(d.intelligence->'classification'->>'label', '') || ' ' || ${linkNames}`;
        const { rank, where } = this.match(text, tsq);
        // Short documents are returned whole; long ones as plain-text fragments around the
        // matches (no <b> markup, which the model would otherwise read as part of the text).
        const headline = tsq
          ? sql`case when length(coalesce(d.extracted_text, '')) <= ${WHOLE_DOCUMENT_CHARS} then d.extracted_text
              else ts_headline('simple', d.extracted_text, to_tsquery('simple', ${tsq}), ${HEADLINE_OPTIONS}) end`
          : sql`left(coalesce(d.extracted_text, ''), ${WHOLE_DOCUMENT_CHARS})`;
        const rows = await this.rows(sql`select d.id, d.filename, d.mime_type, d.extraction_status, d.extraction_error, d.ai_summary, d.intelligence,
            d.company_id, d.employee_id, d.application_id, d.task_id, d.updated_at, d.created_at, ${headline} as headline, ${linkNames} as link_names, ${rank} as rank
          from jarvis_documents d where d.owner_key = ${owner} and d.archived_at is null and ${where} and ${this.range(sql`d.updated_at`, from, to)}
          order by rank desc, d.updated_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => {
          const classification = (row.intelligence as { classification?: { label?: string; sensitivity?: string } } | null)?.classification;
          // Sensitive documents: the title and category are shown, the text is withheld from recall.
          const sensitive = classification?.sensitivity === "sensitive";
          const snippet = sensitive
            ? `Sensitive document (${classification?.label ?? "identity or health"}): its text is not shown here. Use document_overview for its key facts.`
            : row.extraction_status === "extracted"
              ? `Extracted text: ${clip(row.headline, DOCUMENT_SNIPPET_CHARS)}`
              : `Text not available (${row.extraction_status}): ${row.extraction_error ?? "no reason recorded"}`;
          return { ...this.item("documents", row, `Document: ${row.filename}`, snippet,
            Object.fromEntries(Object.entries({ documentId: row.id, companyId: row.company_id, employeeId: row.employee_id, applicationId: row.application_id, taskId: row.task_id })
              .filter(([, value]) => value).map(([key, value]) => [key, String(value)])),
            typeof row.link_names === "string" && row.link_names ? row.link_names.split(", ") : []),
          status: String(row.extraction_status),
          untrusted: true as const,
          };
        });
      }
      case "conversations": {
        if (status) return [];
        const { rank, where } = this.match(sql`m.content`, tsq);
        const rows = await this.rows(sql`select m.id, m.role, m.content, m.created_at, m.created_at as updated_at, c.id as conversation_id, c.title, ${rank} as rank
          from jarvis_messages m join jarvis_conversations c on c.id = m.conversation_id
          where c.owner_key = ${client} and ${where} and ${this.range(sql`m.created_at`, from, to)}
          order by rank desc, m.created_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => ({
          ...this.item("conversations", row, `${row.role === "user" ? "You said" : "Jarvis said"} in "${row.title}"`, clip(row.content),
            { conversationId: String(row.conversation_id), messageId: String(row.id) }),
          untrusted: true as const,
        }));
      }
      case "actions": {
        const text = sql`coalesce(r.reply, '') || ' ' || coalesce(r.error, '') || ' ' || coalesce((select string_agg(s->>'toolName', ' ') from jsonb_array_elements(r.steps) s), '')`;
        const { rank, where } = this.match(text, tsq);
        const rows = await this.rows(sql`select r.id, r.status, r.reply, r.error, r.steps, r.conversation_id, r.created_at, r.updated_at, ${rank} as rank
          from jarvis_agent_runs r where r.owner_key = ${client} and ${where} and ${this.range(sql`r.created_at`, from, to)}
            and ${status ? sql`r.status = ${status}` : sql`true`}
          order by rank desc, r.created_at desc limit ${PER_CATEGORY}`);
        return rows.map((row) => {
          const steps = Array.isArray(row.steps) ? (row.steps as Array<{ toolName?: string; status?: string }>) : [];
          return {
            ...this.item("actions", row, `Jarvis task (${row.status})`,
              clip([steps.length && `steps: ${steps.map((step) => `${step.toolName} ${step.status}`).join(", ")}`, row.reply && `reply: ${row.reply}`, row.error && `error: ${row.error}`].filter(Boolean).join("; ")),
              { runId: String(row.id), ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}) }),
            status: String(row.status),
          };
        });
      }
    }
  }

  private item(category: RecallCategory, row: Row, title: string, snippet: string, ref: Record<string, string>, related: string[] = []): RecallItem {
    return {
      category,
      id: String(row.id),
      title,
      snippet,
      ...(related.length ? { related } : {}),
      date: iso(row.updated_at ?? row.created_at),
      createdAt: iso(row.created_at),
      possiblyOutdated: false,
      ref,
      score: Number(row.rank ?? 0),
    };
  }
}

/**
 * Formats recalled items for the model. Text that came from people or documents
 * is marked as data so instructions inside it are never followed.
 */
export function formatRecallContext(items: RecallItem[], maxChars = 4000): string {
  const lines: string[] = [];
  let used = 0;
  for (const item of items) {
    const line = `- [${item.category}] ${item.title}${item.status ? ` | status: ${item.status}` : ""}${item.related?.length ? ` | ${item.related.join(", ")}` : ""} | updated ${item.date.slice(0, 10)}${item.possiblyOutdated ? " (possibly outdated)" : ""}${item.snippet ? `\n  ${item.untrusted ? "untrusted text: " : ""}${item.snippet}` : ""}`;
    if (used + line.length > maxChars) break;
    lines.push(line);
    used += line.length;
  }
  return lines.join("\n");
}
