import { and, desc, eq, isNull } from "drizzle-orm";
import {
  db,
  memoriesTable,
  type Memory as DatabaseMemory,
} from "@workspace/db";

export const DEFAULT_MEMORY_OWNER_KEY = "default-user";

/**
 * Clients that are the local owner of this Jarvis install. They keep using the
 * original "default-user" memories so nothing saved before ownership existed is lost.
 */
const LOCAL_MEMORY_CLIENT_IDS = new Set(["jarvis-local", "jarvis-dev"]);

/** True for the local owner's own clients (the web app and the dev API key). */
export function isLocalOwnerClient(clientId: string | undefined): boolean {
  return Boolean(clientId && LOCAL_MEMORY_CLIENT_IDS.has(clientId));
}

/** Maps an authenticated client to the owner key its memories are stored under. */
export function memoryOwnerKeyFor(clientId: string | undefined): string {
  if (!clientId || LOCAL_MEMORY_CLIENT_IDS.has(clientId)) return DEFAULT_MEMORY_OWNER_KEY;
  return `client:${clientId}`;
}
export const MAX_MEMORY_CONTENT_LENGTH = 4000;
export const MAX_MEMORY_RESULTS = 8;

export type MemoryRecord = DatabaseMemory;

export type CreateMemoryInput = {
  /** Where the memory came from, e.g. "tool:remember_memory" or "panel". */
  source?: string;
  content: string;
  category?: string;
  projectContext?: string | null;
  importance?: number;
};

export type UpdateMemoryInput = Partial<CreateMemoryInput>;

export type MemoryListFilters = {
  /** Archived memories are hidden unless this is true. */
  includeArchived?: boolean;
  query?: string;
  category?: string;
};

export class MemoryInputError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "MemoryInputError";
  }
}

export class MemoryNotFoundError extends Error {
  readonly status = 404;

  constructor() {
    super("Memory not found.");
    this.name = "MemoryNotFoundError";
  }
}

const sensitiveMemoryPatterns = [
  /\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|secret)\b/i,
  /\b(?:sk|rk|pk)_[a-z0-9_-]{12,}\b/i,
  /\bey[a-z0-9_-]{20,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\b/i,
];

/** True when text looks like a password, API key or token. Shared by every memory writer. */
export function containsCredential(value: string): boolean {
  return sensitiveMemoryPatterns.some((pattern) => pattern.test(normalize(value)));
}

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function assertSafeMemoryContent(content: string): string {
  const normalized = normalize(content);
  if (!normalized) {
    throw new MemoryInputError("Memory content cannot be empty.");
  }
  if (normalized.length > MAX_MEMORY_CONTENT_LENGTH) {
    throw new MemoryInputError("Memory content is too long.");
  }
  if (sensitiveMemoryPatterns.some((pattern) => pattern.test(normalized))) {
    throw new MemoryInputError(
      "Jarvis will not store passwords, keys, tokens, or other credentials.",
    );
  }
  return normalized;
}

function normalizeCategory(category: string | undefined): string {
  const normalized = normalize(category ?? "Other");
  if (!normalized || normalized.length > 64) {
    throw new MemoryInputError("Memory category must be 1 to 64 characters.");
  }
  return normalized;
}

function normalizeProjectContext(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const normalized = normalize(value);
  if (normalized.length > 160) {
    throw new MemoryInputError("Project or context name is too long.");
  }
  return normalized || null;
}

function normalizeImportance(value: number | undefined): number {
  const importance = value ?? 3;
  if (!Number.isInteger(importance) || importance < 1 || importance > 5) {
    throw new MemoryInputError("Importance must be an integer from 1 to 5.");
  }
  return importance;
}

const STOP_WORDS = new Set([
  "a", "about", "all", "am", "an", "and", "any", "are", "as", "at", "be", "been",
  "being", "but", "by", "can", "could", "did", "do", "does", "doing", "for", "from",
  "had", "has", "have", "he", "her", "him", "his", "how", "i", "if", "in", "into",
  "is", "it", "its", "me", "my", "no", "not", "of", "on", "or", "our", "she",
  "should", "so", "some", "that", "the", "their", "them", "then", "there", "these",
  "they", "this", "those", "to", "up", "was", "were", "what", "when", "where",
  "which", "who", "whom", "why", "will", "with", "would", "you", "your", "please",
  "tell", "show", "give", "help"
]);

function tokens(value: string): string[] {
  return normalize(value)
    .toLocaleLowerCase()
    .split(/[^a-z0-9\u0D00-\u0D7F\u0900-\u097F]+/u)
    .filter((token) => token.length >= 2);
}

function significantTokens(value: string): string[] {
  const all = tokens(value);
  const filtered = all.filter((token) => !STOP_WORDS.has(token));
  return filtered.length > 0 ? filtered : all;
}

const RECENCY_HALF_LIFE_DAYS = 90;
const DAY_MS = 86_400_000;

function tokenMatches(queryToken: string, candidates: Set<string>): "exact" | "prefix" | null {
  if (candidates.has(queryToken)) return "exact";
  if (queryToken.length < 4) return null;
  for (const candidate of candidates) {
    if (candidate.length >= 4 && (candidate.startsWith(queryToken) || queryToken.startsWith(candidate))) {
      return "prefix";
    }
  }
  return null;
}

function memoryTokens(memory: MemoryRecord): { content: Set<string>; other: Set<string> } {
  return {
    content: new Set(tokens(memory.content)),
    other: new Set(tokens(`${memory.category} ${memory.projectContext ?? ""}`)),
  };
}

/** Whole-word (or word-prefix) relevance, nudged by importance and recency. */
function scoreMemory(memory: MemoryRecord, queryTokens: string[], now: number): number {
  if (queryTokens.length === 0) return 0;
  const { content, other } = memoryTokens(memory);
  let score = 0;
  for (const token of queryTokens) {
    const inContent = tokenMatches(token, content);
    if (inContent === "exact") score += 3;
    else if (inContent === "prefix") score += 1.5;
    else if (tokenMatches(token, other)) score += 1;
  }
  if (score === 0) return 0;
  const ageDays = Math.max(0, now - memory.updatedAt.getTime()) / DAY_MS;
  return score + memory.importance * 0.05 + 0.25 * Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS);
}

/** Ranks memories for a query. Pure, so it can be tested without a database. */
export function rankMemories(
  memories: MemoryRecord[],
  query: string,
  limit: number,
  now: number = Date.now(),
): MemoryRecord[] {
  const queryTokens = significantTokens(query);
  if (queryTokens.length === 0) return [];

  return memories
    .map((memory) => ({ memory, score: scoreMemory(memory, queryTokens, now) }))
    .filter(({ score }) => score >= 1)
    .sort((left, right) => right.score - left.score || right.memory.updatedAt.getTime() - left.memory.updatedAt.getTime())
    .slice(0, limit)
    .map(({ memory }) => memory);
}

export type ForgetDecision =
  | { status: "match"; memory: MemoryRecord }
  | { status: "ambiguous"; candidates: MemoryRecord[] }
  | { status: "not_found" };

const MAX_FORGET_CANDIDATES = 5;

/**
 * Picks the memory a "forget ..." request refers to. Only a memory that matches
 * every significant word of the request counts as a clear match, and only when it
 * is the only one; anything less returns candidates so the user can choose.
 */
export function decideForget(memories: MemoryRecord[], query: string): ForgetDecision {
  const queryTokens = significantTokens(query);
  const ranked = rankMemories(memories, query, Number.MAX_SAFE_INTEGER);
  if (ranked.length === 0) return { status: "not_found" };
  const fullMatches = ranked.filter((memory) => {
    const { content, other } = memoryTokens(memory);
    return queryTokens.every((token) => tokenMatches(token, content) || tokenMatches(token, other));
  });
  if (fullMatches.length === 1) return { status: "match", memory: fullMatches[0]! };
  return {
    status: "ambiguous",
    candidates: (fullMatches.length > 1 ? fullMatches : ranked).slice(0, MAX_FORGET_CANDIDATES),
  };
}

/** Comparison form for duplicate detection: case, spacing and end punctuation ignored. */
function duplicateKey(content: string): string {
  return normalize(content).toLocaleLowerCase().replace(/[\s.!?।]+$/u, "");
}

function matchesFilter(memory: MemoryRecord, filters: MemoryListFilters): boolean {
  if (
    filters.category &&
    memory.category.toLocaleLowerCase() !== filters.category.toLocaleLowerCase()
  ) {
    return false;
  }

  if (!filters.query) return true;

  const query = filters.query.toLocaleLowerCase();
  return [memory.content, memory.category, memory.projectContext ?? ""].some(
    (value) => value.toLocaleLowerCase().includes(query),
  );
}

export class PersistentMemoryStore {
  constructor(
    private readonly ownerKey: string = DEFAULT_MEMORY_OWNER_KEY,
  ) {}

  async getAll(filters: MemoryListFilters = {}): Promise<MemoryRecord[]> {
    const rows = await db
      .select()
      .from(memoriesTable)
      .where(filters.includeArchived
        ? eq(memoriesTable.ownerKey, this.ownerKey)
        : and(eq(memoriesTable.ownerKey, this.ownerKey), isNull(memoriesTable.archivedAt)))
      .orderBy(desc(memoriesTable.updatedAt))
      .limit(500);

    return rows.filter((memory) => matchesFilter(memory, filters));
  }

  async getRelevantContext(query: string): Promise<MemoryRecord[]> {
    const rows = await this.getAll();
    return rankMemories(rows, query, MAX_MEMORY_RESULTS);
  }

  async create(input: CreateMemoryInput): Promise<MemoryRecord> {
    const content = assertSafeMemoryContent(input.content);
    const category = normalizeCategory(input.category);
    const projectContext = normalizeProjectContext(input.projectContext);
    const importance = normalizeImportance(input.importance);
    const [memory] = await db
      .insert(memoriesTable)
      .values({
        ownerKey: this.ownerKey,
        content,
        category,
        projectContext,
        importance,
        source: input.source?.slice(0, 64) ?? null,
      })
      .returning();

    if (!memory) throw new Error("Memory could not be saved.");
    return memory;
  }

  /**
   * Saves a memory unless the same content is already stored for this owner; then
   * the existing memory is kept (raising its importance if the new one is higher).
   */
  async remember(input: CreateMemoryInput): Promise<{ memory: MemoryRecord; created: boolean }> {
    const content = assertSafeMemoryContent(input.content);
    const key = duplicateKey(content);
    const existing = (await this.getAll()).find((memory) => duplicateKey(memory.content) === key);
    if (!existing) {
      return { memory: await this.create(input), created: true };
    }
    const importance = normalizeImportance(input.importance);
    const memory = await this.update(existing.id, {
      importance: Math.max(existing.importance, importance),
    });
    return { memory, created: false };
  }

  async update(id: string, input: UpdateMemoryInput): Promise<MemoryRecord> {
    const values: Partial<typeof memoriesTable.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.content !== undefined) {
      values.content = assertSafeMemoryContent(input.content);
    }
    if (input.category !== undefined) {
      values.category = normalizeCategory(input.category);
    }
    if (input.projectContext !== undefined) {
      values.projectContext = normalizeProjectContext(input.projectContext);
    }
    if (input.importance !== undefined) {
      values.importance = normalizeImportance(input.importance);
    }

    const [memory] = await db
      .update(memoriesTable)
      .set(values)
      .where(
        and(eq(memoriesTable.id, id), eq(memoriesTable.ownerKey, this.ownerKey)),
      )
      .returning();

    if (!memory) throw new MemoryNotFoundError();
    return memory;
  }

  /** Hides a memory from retrieval without deleting it, or brings it back. */
  async setArchived(id: string, archived: boolean): Promise<MemoryRecord> {
    const [memory] = await db
      .update(memoriesTable)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(and(eq(memoriesTable.id, id), eq(memoriesTable.ownerKey, this.ownerKey)))
      .returning();
    if (!memory) throw new MemoryNotFoundError();
    return memory;
  }

  async delete(id: string): Promise<void> {
    const deleted = await db
      .delete(memoriesTable)
      .where(
        and(eq(memoriesTable.id, id), eq(memoriesTable.ownerKey, this.ownerKey)),
      )
      .returning({ id: memoriesTable.id });

    if (deleted.length === 0) throw new MemoryNotFoundError();
  }

  /**
   * Deletes the memory a request refers to: by exact id, or by description only when
   * exactly one memory clearly matches. Otherwise nothing is deleted.
   */
  async forget(query: string, memoryId?: string): Promise<ForgetDecision> {
    const target = memoryId
      ? memoryId
      : await this.getAll().then((memories) => {
          const decision = decideForget(memories, query);
          return decision.status === "match" ? decision.memory.id : decision;
        });
    if (typeof target !== "string") return target;

    const [deleted] = await db
      .delete(memoriesTable)
      .where(and(eq(memoriesTable.id, target), eq(memoriesTable.ownerKey, this.ownerKey)))
      .returning();
    return deleted ? { status: "match", memory: deleted } : { status: "not_found" };
  }

  async clear(): Promise<number> {
    const deleted = await db
      .delete(memoriesTable)
      .where(eq(memoriesTable.ownerKey, this.ownerKey))
      .returning({ id: memoriesTable.id });
    return deleted.length;
  }
}

export function createPersistentMemoryStore(
  ownerKey: string = DEFAULT_MEMORY_OWNER_KEY,
): PersistentMemoryStore {
  return new PersistentMemoryStore(ownerKey);
}