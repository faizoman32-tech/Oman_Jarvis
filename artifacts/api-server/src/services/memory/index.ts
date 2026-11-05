import { and, desc, eq } from "drizzle-orm";
import {
  db,
  memoriesTable,
  type Memory as DatabaseMemory,
} from "@workspace/db";

export const DEFAULT_MEMORY_OWNER_KEY = "default-user";
export const MAX_MEMORY_CONTENT_LENGTH = 4000;
export const MAX_MEMORY_RESULTS = 8;

export type MemoryRecord = DatabaseMemory;

export type CreateMemoryInput = {
  content: string;
  category?: string;
  projectContext?: string | null;
  importance?: number;
};

export type UpdateMemoryInput = Partial<CreateMemoryInput>;

export type MemoryListFilters = {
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

function scoreMemory(memory: MemoryRecord, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;
  const searchable = [
    memory.content,
    memory.category,
    memory.projectContext ?? "",
  ]
    .join(" ")
    .toLocaleLowerCase();
  const content = memory.content.toLocaleLowerCase();
  let score = 0;

  for (const token of queryTokens) {
    if (content.includes(token)) score += 3;
    else if (searchable.includes(token)) score += 1;
  }

  return score + memory.importance * 0.05;
}

function sortByRelevance(
  memories: MemoryRecord[],
  query: string,
  limit: number,
): MemoryRecord[] {
  const queryTokens = significantTokens(query);
  if (queryTokens.length === 0) return [];

  return memories
    .map((memory) => ({ memory, score: scoreMemory(memory, queryTokens) }))
    .filter(({ score }) => score >= 1)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map(({ memory }) => memory);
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
      .where(eq(memoriesTable.ownerKey, this.ownerKey))
      .orderBy(desc(memoriesTable.updatedAt))
      .limit(500);

    return rows.filter((memory) => matchesFilter(memory, filters));
  }

  async getRelevantContext(query: string): Promise<MemoryRecord[]> {
    const rows = await this.getAll();
    return sortByRelevance(rows, query, MAX_MEMORY_RESULTS);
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
      })
      .returning();

    if (!memory) throw new Error("Memory could not be saved.");
    return memory;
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

  async delete(id: string): Promise<void> {
    const deleted = await db
      .delete(memoriesTable)
      .where(
        and(eq(memoriesTable.id, id), eq(memoriesTable.ownerKey, this.ownerKey)),
      )
      .returning({ id: memoriesTable.id });

    if (deleted.length === 0) throw new MemoryNotFoundError();
  }

  async forget(query: string, memoryId?: string): Promise<MemoryRecord | null> {
    let targetId = memoryId;
    if (!targetId) {
      const [candidate] = sortByRelevance(await this.getAll(), query, 1);
      targetId = candidate?.id;
    }
    if (!targetId) return null;

    const [deleted] = await db
      .delete(memoriesTable)
      .where(
        and(
          eq(memoriesTable.id, targetId),
          eq(memoriesTable.ownerKey, this.ownerKey),
        ),
      )
      .returning();
    return deleted ?? null;
  }

  async clear(): Promise<number> {
    const deleted = await db
      .delete(memoriesTable)
      .where(eq(memoriesTable.ownerKey, this.ownerKey))
      .returning({ id: memoriesTable.id });
    return deleted.length;
  }
}

export function createPersistentMemoryStore(): PersistentMemoryStore {
  return new PersistentMemoryStore();
}