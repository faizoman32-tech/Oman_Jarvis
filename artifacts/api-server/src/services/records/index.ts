import { and, asc, desc, eq, ilike, inArray, isNull, notInArray, or, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import {
  applicationStatusValues,
  applicationsTable,
  authorityValues,
  companiesTable,
  db,
  documentsTable,
  employeesTable,
  memoryEventsTable,
  taskStatusValues,
  tasksTable,
  type Application,
  type Company,
  type Employee,
  type MemoryEvent,
  type MemoryEventEntity,
  type Task,
} from "@workspace/db";
import { containsSecretValue } from "../security/secrets";

/** Who is writing, and from where. Supplied by the app, never by the model. */
export type RecordScope = {
  ownerKey: string;
  source: string;
  conversationId?: string;
  runId?: string;
};

export type RecordKind = "company" | "employee" | "application" | "task";
export type ListFilters = { query?: string; status?: string; includeArchived?: boolean; limit?: number; offset?: number };
type Changes = Record<string, { from: unknown; to: unknown }>;
export type SaveResult<T> = { record: T; created: boolean; changes: Changes };

export class RecordInputError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "RecordInputError";
  }
}

export class RecordNotFoundError extends Error {
  readonly status = 404;
  constructor(what = "Record") {
    super(`${what} not found.`);
    this.name = "RecordNotFoundError";
  }
}

export class RecordInUseError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = "RecordInUseError";
  }
}

const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "must be a record id");
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date like 2026-03-31").refine(
  (value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "must be a real date",
);
const safeText = (max: number) => z.string().trim().min(1).max(max).refine(
  (value) => !containsSecretValue(value), "must not contain passwords, keys or tokens",
);
const optionalText = (max: number) => safeText(max).nullable().optional();

export const companyInput = z.object({
  id: UUID.optional(),
  name: safeText(200),
  tradeLicenceNumber: optionalText(64),
  tradeLicenceExpiry: ISO_DATE.nullable().optional(),
  notes: optionalText(4000),
}).strict();

export const employeeInput = z.object({
  id: UUID.optional(),
  fullName: safeText(200),
  companyId: UUID.optional(),
  companyName: safeText(200).optional(),
  position: optionalText(120),
  visaExpiry: ISO_DATE.nullable().optional(),
  emiratesIdExpiry: ISO_DATE.nullable().optional(),
  labourCardExpiry: ISO_DATE.nullable().optional(),
  notes: optionalText(4000),
}).strict();

export const applicationInput = z.object({
  id: UUID.optional(),
  kind: safeText(80),
  authority: z.enum(authorityValues),
  companyId: UUID.optional(),
  companyName: safeText(200).optional(),
  employeeId: UUID.optional(),
  employeeName: safeText(200).optional(),
  referenceNumber: optionalText(80),
  status: z.enum(applicationStatusValues).optional(),
  submittedOn: ISO_DATE.nullable().optional(),
  decidedOn: ISO_DATE.nullable().optional(),
  rejectionReason: optionalText(2000),
  notes: optionalText(4000),
}).strict();

const actionList = z.array(safeText(300)).max(20);
export const taskInput = z.object({
  id: UUID.optional(),
  title: safeText(200),
  description: optionalText(4000),
  status: z.enum(taskStatusValues).optional(),
  assignee: optionalText(120),
  companyId: UUID.optional(),
  companyName: safeText(200).optional(),
  employeeId: UUID.optional(),
  employeeName: safeText(200).optional(),
  applicationId: UUID.optional(),
  deadline: ISO_DATE.nullable().optional(),
  addPendingActions: actionList.optional(),
  completeActions: actionList.optional(),
  dependsOn: z.array(UUID).max(20).optional(),
  lastError: optionalText(2000),
  note: safeText(1000).optional(),
}).strict();

export type CompanyInput = z.infer<typeof companyInput>;
export type EmployeeInput = z.infer<typeof employeeInput>;
export type ApplicationInput = z.infer<typeof applicationInput>;
export type TaskInput = z.infer<typeof taskInput>;

/** Parses with a clear, safe message instead of a raw validation dump. */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(".") || "input";
    throw new RecordInputError(`Invalid ${field}: ${issue?.message ?? "invalid value"}.`);
  }
  return parsed.data;
}

/** Comparison key: case, spacing and punctuation differences ignored. */
export function normalizeKey(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const OPEN_TASK_EXCLUDED = ["completed", "rejected", "cancelled"] as const;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function diff(before: Record<string, unknown> | undefined, after: Record<string, unknown>, fields: string[]): Changes {
  const changes: Changes = {};
  for (const field of fields) {
    const from = before?.[field] ?? null;
    const to = after[field] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}

/** Copies only the fields the caller actually provided, so omitted fields stay as they are. */
function provided<T extends Record<string, unknown>>(input: T, fields: Array<keyof T & string>): Partial<T> {
  const out: Partial<T> = {};
  for (const field of fields) {
    if (input[field] !== undefined) out[field] = input[field];
  }
  return out;
}

/** Postgres error code anywhere in the cause chain (drizzle wraps driver errors). */
function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** 23503: foreign key violation; 23001: ON DELETE RESTRICT blocked the delete. */
function isForeignKeyViolation(error: unknown): boolean {
  const code = pgErrorCode(error);
  return code === "23503" || code === "23001";
}

function isUniqueViolation(error: unknown): boolean {
  return pgErrorCode(error) === "23505";
}

/**
 * Owner-scoped operational records with an audit trail. Every write runs in a
 * transaction together with its jarvis_memory_events row.
 */
export class OperationalStore {
  constructor(
    private readonly scope: RecordScope,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async event(tx: Tx, entityType: MemoryEventEntity, entityId: string, action: string, changes: Changes, note?: string): Promise<void> {
    await tx.insert(memoryEventsTable).values({
      ownerKey: this.scope.ownerKey,
      entityType,
      entityId,
      action,
      changes,
      note: note ?? null,
      source: this.scope.source,
      conversationId: this.scope.conversationId ?? null,
      runId: this.scope.runId ?? null,
    });
  }

  private actionFor(created: boolean, changes: Changes): string {
    if (created) return "created";
    return "status" in changes ? "status_changed" : "updated";
  }

  // ---- lookups --------------------------------------------------------------

  private async companyId(tx: Tx, id: string | undefined, name: string | undefined): Promise<string | null | undefined> {
    if (id) {
      const [row] = await tx.select({ id: companiesTable.id }).from(companiesTable)
        .where(and(eq(companiesTable.id, id), eq(companiesTable.ownerKey, this.scope.ownerKey)));
      if (!row) throw new RecordNotFoundError("Company");
      return row.id;
    }
    if (name) {
      const [row] = await tx.select({ id: companiesTable.id }).from(companiesTable)
        .where(and(eq(companiesTable.ownerKey, this.scope.ownerKey), eq(companiesTable.nameKey, normalizeKey(name))));
      if (!row) throw new RecordInputError(`No company named "${name}" is saved yet. Save the company first.`);
      return row.id;
    }
    return undefined;
  }

  private async employeeId(tx: Tx, id: string | undefined, name: string | undefined, companyId: string | null | undefined): Promise<string | null | undefined> {
    if (id) {
      const [row] = await tx.select({ id: employeesTable.id }).from(employeesTable)
        .where(and(eq(employeesTable.id, id), eq(employeesTable.ownerKey, this.scope.ownerKey)));
      if (!row) throw new RecordNotFoundError("Employee");
      return row.id;
    }
    if (name) {
      const rows = await tx.select({ id: employeesTable.id }).from(employeesTable).where(and(
        eq(employeesTable.ownerKey, this.scope.ownerKey),
        eq(employeesTable.nameKey, normalizeKey(name)),
        ...(companyId ? [eq(employeesTable.companyId, companyId)] : []),
      ));
      if (rows.length === 0) throw new RecordInputError(`No employee named "${name}" is saved yet. Save the employee first.`);
      if (rows.length > 1) throw new RecordInputError(`More than one employee is named "${name}". Give the company or the employee id.`);
      return rows[0]!.id;
    }
    return undefined;
  }

  // ---- saves (create or update) ---------------------------------------------

  async saveCompany(raw: unknown): Promise<SaveResult<Company>> {
    const input = parseInput(companyInput, raw);
    const fields = ["name", "tradeLicenceNumber", "tradeLicenceExpiry", "notes"] as const;
    return db.transaction(async (tx) => {
      const nameKey = normalizeKey(input.name);
      const [existing] = await tx.select().from(companiesTable).where(and(
        eq(companiesTable.ownerKey, this.scope.ownerKey),
        input.id ? eq(companiesTable.id, input.id) : eq(companiesTable.nameKey, nameKey),
      ));
      if (input.id && !existing) throw new RecordNotFoundError("Company");
      // Matched by name: "acme trading, llc" is the same company, keep its stored spelling.
      const name = existing && !input.id ? existing.name : input.name;
      const values = { ...provided(input, [...fields]), name, nameKey };
      const changes = diff(existing, { ...existing, ...values }, [...fields]);
      if (existing && Object.keys(changes).length === 0) return { record: existing, created: false, changes };
      const [record] = existing
        ? await tx.update(companiesTable).set({ ...values, updatedAt: this.now() }).where(eq(companiesTable.id, existing.id)).returning()
        : await tx.insert(companiesTable).values({ ...values, ownerKey: this.scope.ownerKey }).returning();
      await this.event(tx, "company", record!.id, this.actionFor(!existing, changes), changes);
      return { record: record!, created: !existing, changes };
    });
  }

  async saveEmployee(raw: unknown): Promise<SaveResult<Employee>> {
    const input = parseInput(employeeInput, raw);
    const fields = ["fullName", "companyId", "position", "visaExpiry", "emiratesIdExpiry", "labourCardExpiry", "notes"] as const;
    return db.transaction(async (tx) => {
      const companyId = await this.companyId(tx, input.companyId, input.companyName);
      const nameKey = normalizeKey(input.fullName);
      const [existing] = input.id
        ? await tx.select().from(employeesTable).where(and(eq(employeesTable.ownerKey, this.scope.ownerKey), eq(employeesTable.id, input.id)))
        : await tx.select().from(employeesTable).where(and(
            eq(employeesTable.ownerKey, this.scope.ownerKey),
            eq(employeesTable.nameKey, nameKey),
            companyId ? eq(employeesTable.companyId, companyId) : isNull(employeesTable.companyId),
          ));
      if (input.id && !existing) throw new RecordNotFoundError("Employee");
      const values = {
        ...provided(input, ["position", "visaExpiry", "emiratesIdExpiry", "labourCardExpiry", "notes"]),
        fullName: existing && !input.id ? existing.fullName : input.fullName,
        nameKey,
        ...(companyId !== undefined ? { companyId } : {}),
      };
      const changes = diff(existing, { ...existing, ...values }, [...fields]);
      if (existing && Object.keys(changes).length === 0) return { record: existing, created: false, changes };
      const [record] = existing
        ? await tx.update(employeesTable).set({ ...values, updatedAt: this.now() }).where(eq(employeesTable.id, existing.id)).returning()
        : await tx.insert(employeesTable).values({ ...values, ownerKey: this.scope.ownerKey }).returning();
      await this.event(tx, "employee", record!.id, this.actionFor(!existing, changes), changes);
      return { record: record!, created: !existing, changes };
    });
  }

  async saveApplication(raw: unknown): Promise<SaveResult<Application>> {
    const input = parseInput(applicationInput, raw);
    const fields = ["kind", "authority", "companyId", "employeeId", "referenceNumber", "status", "submittedOn", "decidedOn", "rejectionReason", "notes"] as const;
    return db.transaction(async (tx) => {
      const companyId = await this.companyId(tx, input.companyId, input.companyName);
      const employeeId = await this.employeeId(tx, input.employeeId, input.employeeName, companyId);
      const kind = input.kind.toLocaleLowerCase();
      const owner = eq(applicationsTable.ownerKey, this.scope.ownerKey);
      let existing: Application | undefined;
      if (input.id) {
        [existing] = await tx.select().from(applicationsTable).where(and(owner, eq(applicationsTable.id, input.id)));
        if (!existing) throw new RecordNotFoundError("Application");
      } else if (input.referenceNumber) {
        [existing] = await tx.select().from(applicationsTable).where(and(owner,
          eq(applicationsTable.authority, input.authority), eq(applicationsTable.referenceNumber, input.referenceNumber)));
      }
      if (!existing && !input.id) {
        // Same kind, authority and parties, still open: this is an update to it.
        [existing] = await tx.select().from(applicationsTable).where(and(owner,
          eq(applicationsTable.kind, kind), eq(applicationsTable.authority, input.authority),
          companyId ? eq(applicationsTable.companyId, companyId) : isNull(applicationsTable.companyId),
          employeeId ? eq(applicationsTable.employeeId, employeeId) : isNull(applicationsTable.employeeId),
          isNull(applicationsTable.archivedAt),
          notInArray(applicationsTable.status, ["completed", "rejected", "cancelled"]),
        )).orderBy(desc(applicationsTable.updatedAt)).limit(1);
      }
      const values = {
        ...provided(input, ["referenceNumber", "status", "submittedOn", "decidedOn", "rejectionReason", "notes"]),
        kind,
        authority: input.authority,
        ...(companyId !== undefined ? { companyId } : {}),
        ...(employeeId !== undefined ? { employeeId } : {}),
      };
      const changes = diff(existing, { ...existing, ...values }, [...fields]);
      if (existing && Object.keys(changes).length === 0) return { record: existing, created: false, changes };
      try {
        const [record] = existing
          ? await tx.update(applicationsTable).set({ ...values, updatedAt: this.now() }).where(eq(applicationsTable.id, existing.id)).returning()
          : await tx.insert(applicationsTable).values({ ...values, ownerKey: this.scope.ownerKey }).returning();
        await this.event(tx, "application", record!.id, this.actionFor(!existing, changes), changes);
        return { record: record!, created: !existing, changes };
      } catch (error) {
        if (isUniqueViolation(error)) throw new RecordInputError("Another application with this authority and reference number already exists.");
        throw error;
      }
    });
  }

  async saveTask(raw: unknown): Promise<SaveResult<Task>> {
    const input = parseInput(taskInput, raw);
    const fields = ["title", "description", "status", "assignee", "companyId", "employeeId", "applicationId", "deadline", "pendingActions", "completedActions", "dependsOn", "lastError"] as const;
    return db.transaction(async (tx) => {
      const companyId = await this.companyId(tx, input.companyId, input.companyName);
      const employeeId = await this.employeeId(tx, input.employeeId, input.employeeName, companyId);
      if (input.applicationId) {
        const [app] = await tx.select({ id: applicationsTable.id }).from(applicationsTable)
          .where(and(eq(applicationsTable.id, input.applicationId), eq(applicationsTable.ownerKey, this.scope.ownerKey)));
        if (!app) throw new RecordNotFoundError("Application");
      }
      const titleKey = normalizeKey(input.title);
      const owner = eq(tasksTable.ownerKey, this.scope.ownerKey);
      const [existing] = input.id
        ? await tx.select().from(tasksTable).where(and(owner, eq(tasksTable.id, input.id)))
        : await tx.select().from(tasksTable).where(and(owner, eq(tasksTable.titleKey, titleKey),
            isNull(tasksTable.archivedAt), notInArray(tasksTable.status, [...OPEN_TASK_EXCLUDED])));
      if (input.id && !existing) throw new RecordNotFoundError("Task");

      if (input.dependsOn?.length) {
        if (existing && input.dependsOn.includes(existing.id)) throw new RecordInputError("A task cannot depend on itself.");
        const found = await tx.select({ id: tasksTable.id }).from(tasksTable).where(and(owner, inArray(tasksTable.id, input.dependsOn)));
        if (found.length !== new Set(input.dependsOn).size) throw new RecordNotFoundError("Dependency task");
      }

      const pending = new Set(existing?.pendingActions ?? []);
      const completed = new Set(existing?.completedActions ?? []);
      for (const action of input.addPendingActions ?? []) if (!completed.has(action)) pending.add(action);
      for (const action of input.completeActions ?? []) {
        pending.delete(action);
        completed.add(action);
      }
      const values = {
        ...provided(input, ["description", "status", "assignee", "deadline", "lastError"]),
        title: existing && !input.id ? existing.title : input.title,
        titleKey,
        pendingActions: [...pending],
        completedActions: [...completed],
        ...(input.dependsOn ? { dependsOn: [...new Set(input.dependsOn)] } : {}),
        ...(companyId !== undefined ? { companyId } : {}),
        ...(employeeId !== undefined ? { employeeId } : {}),
        ...(input.applicationId ? { applicationId: input.applicationId } : {}),
        ...(!existing && this.scope.conversationId ? { conversationId: this.scope.conversationId } : {}),
      };
      const changes = diff(existing, { ...existing, ...values }, [...fields]);
      if (existing && Object.keys(changes).length === 0 && !input.note) return { record: existing, created: false, changes };
      try {
        const [record] = existing
          ? await tx.update(tasksTable).set({ ...values, updatedAt: this.now() }).where(eq(tasksTable.id, existing.id)).returning()
          : await tx.insert(tasksTable).values({ ...values, ownerKey: this.scope.ownerKey }).returning();
        await this.event(tx, "task", record!.id, Object.keys(changes).length === 0 ? "noted" : this.actionFor(!existing, changes), changes, input.note);
        return { record: record!, created: !existing, changes };
      } catch (error) {
        if (isUniqueViolation(error)) throw new RecordInputError("An open task with this title already exists.");
        throw error;
      }
    });
  }

  // ---- reading --------------------------------------------------------------

  async list(kind: "company", filters?: ListFilters): Promise<Company[]>;
  async list(kind: "employee", filters?: ListFilters): Promise<Employee[]>;
  async list(kind: "application", filters?: ListFilters): Promise<Application[]>;
  async list(kind: "task", filters?: ListFilters): Promise<Task[]>;
  async list(kind: RecordKind, filters?: ListFilters): Promise<Array<Company | Employee | Application | Task>>;
  async list(kind: RecordKind, filters: ListFilters = {}): Promise<Array<Company | Employee | Application | Task>> {
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
    const offset = Math.max(filters.offset ?? 0, 0);
    const like = filters.query ? `%${filters.query.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : undefined;
    const conditions = (table: { ownerKey: AnyPgColumn; archivedAt: AnyPgColumn }, text: SQL[]) => and(
      eq(table.ownerKey, this.scope.ownerKey),
      filters.includeArchived ? undefined : isNull(table.archivedAt),
      like ? or(...text) : undefined,
    );
    switch (kind) {
      case "company":
        return db.select().from(companiesTable)
          .where(conditions(companiesTable, like ? [ilike(companiesTable.name, like), ilike(companiesTable.notes, like), ilike(companiesTable.tradeLicenceNumber, like)] : []))
          .orderBy(desc(companiesTable.updatedAt)).limit(limit).offset(offset);
      case "employee":
        return db.select().from(employeesTable)
          .where(conditions(employeesTable, like ? [ilike(employeesTable.fullName, like), ilike(employeesTable.notes, like), ilike(employeesTable.position, like)] : []))
          .orderBy(desc(employeesTable.updatedAt)).limit(limit).offset(offset);
      case "application":
        return db.select().from(applicationsTable)
          .where(and(conditions(applicationsTable, like ? [ilike(applicationsTable.kind, like), ilike(applicationsTable.referenceNumber, like), ilike(applicationsTable.notes, like), ilike(applicationsTable.rejectionReason, like)] : []),
            filters.status ? eq(applicationsTable.status, filters.status as Application["status"]) : undefined))
          .orderBy(desc(applicationsTable.updatedAt)).limit(limit).offset(offset);
      case "task":
        return db.select().from(tasksTable)
          .where(and(conditions(tasksTable, like ? [ilike(tasksTable.title, like), ilike(tasksTable.description, like)] : []),
            filters.status ? eq(tasksTable.status, filters.status as Task["status"]) : undefined))
          .orderBy(desc(tasksTable.updatedAt)).limit(limit).offset(offset);
    }
  }

  async get(kind: "company", id: string): Promise<Company>;
  async get(kind: "employee", id: string): Promise<Employee>;
  async get(kind: "application", id: string): Promise<Application>;
  async get(kind: "task", id: string): Promise<Task>;
  async get(kind: RecordKind, id: string): Promise<Company | Employee | Application | Task>;
  async get(kind: RecordKind, id: string): Promise<Company | Employee | Application | Task> {
    const table = tableFor(kind);
    const [row] = await db.select().from(table).where(and(eq(table.id, id), eq(table.ownerKey, this.scope.ownerKey)));
    if (!row) throw new RecordNotFoundError(labelFor(kind));
    return row;
  }

  async history(entityType: MemoryEventEntity, id: string): Promise<MemoryEvent[]> {
    return db.select().from(memoryEventsTable)
      .where(and(eq(memoryEventsTable.ownerKey, this.scope.ownerKey), eq(memoryEventsTable.entityType, entityType), eq(memoryEventsTable.entityId, id)))
      .orderBy(asc(memoryEventsTable.createdAt))
      .limit(200);
  }

  // ---- archive, correct, delete ---------------------------------------------

  async setArchived(kind: RecordKind | "document", id: string, archived: boolean) {
    const table = kind === "document" ? documentsTable : tableFor(kind);
    return db.transaction(async (tx) => {
      const [row] = await tx.update(table)
        .set({ archivedAt: archived ? this.now() : null, updatedAt: this.now() })
        .where(and(eq(table.id, id), eq(table.ownerKey, this.scope.ownerKey)))
        .returning({ id: table.id });
      if (!row) throw new RecordNotFoundError(kind === "document" ? "Document" : labelFor(kind));
      await this.event(tx, kind, id, archived ? "archived" : "restored", {});
      return row;
    });
  }

  /** Deletes a record. Refused while other records still point at it. History is kept. */
  async delete(kind: RecordKind | "document", id: string): Promise<void> {
    const table = kind === "document" ? documentsTable : tableFor(kind);
    try {
      await db.transaction(async (tx) => {
        const [row] = await tx.delete(table).where(and(eq(table.id, id), eq(table.ownerKey, this.scope.ownerKey))).returning({ id: table.id });
        if (!row) throw new RecordNotFoundError(kind === "document" ? "Document" : labelFor(kind));
        await this.event(tx, kind, id, "deleted", {});
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new RecordInUseError("Other records still refer to this one. Archive it instead, or remove those links first.");
      }
      throw error;
    }
  }
}

function tableFor(kind: RecordKind) {
  switch (kind) {
    case "company": return companiesTable;
    case "employee": return employeesTable;
    case "application": return applicationsTable;
    case "task": return tasksTable;
  }
}

function labelFor(kind: RecordKind): string {
  return { company: "Company", employee: "Employee", application: "Application", task: "Task" }[kind];
}

