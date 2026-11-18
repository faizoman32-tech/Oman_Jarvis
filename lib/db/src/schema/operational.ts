import { sql } from "drizzle-orm";
import { date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { conversationsTable } from "./conversations";

/**
 * Phase 7 operational memory: structured, owner-scoped records with stable ids
 * and foreign keys. History is never overwritten in place: every change is also
 * written to jarvis_memory_events.
 */

export const taskStatusValues = [
  "pending",
  "in_progress",
  "waiting_for_documents",
  "under_review",
  "completed",
  "rejected",
  "cancelled",
] as const;
export type TaskStatus = (typeof taskStatusValues)[number];

export const applicationStatusValues = [
  "pending",
  "in_progress",
  "waiting_for_documents",
  "submitted",
  "under_review",
  "approved",
  "completed",
  "rejected",
  "cancelled",
] as const;
export type ApplicationStatus = (typeof applicationStatusValues)[number];

export const authorityValues = ["FTA", "MOHRE", "ICP", "GDRFA", "DED", "OTHER"] as const;
export type Authority = (typeof authorityValues)[number];

export const extractionStatusValues = ["extracted", "unsupported", "failed"] as const;
export type ExtractionStatus = (typeof extractionStatusValues)[number];

const timestamps = {
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const companiesTable = pgTable("jarvis_companies", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  name: text("name").notNull(),
  /** Normalised name used to stop duplicates ("ACME Trading LLC" = "acme trading llc"). */
  nameKey: text("name_key").notNull(),
  tradeLicenceNumber: text("trade_licence_number"),
  tradeLicenceExpiry: date("trade_licence_expiry", { mode: "string" }),
  notes: text("notes"),
  ...timestamps,
}, (table) => ({
  ownerName: uniqueIndex("jarvis_companies_owner_name_idx").on(table.ownerKey, table.nameKey),
  ownerUpdated: index("jarvis_companies_owner_updated_idx").on(table.ownerKey, table.updatedAt),
}));

export const employeesTable = pgTable("jarvis_employees", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  companyId: uuid("company_id").references(() => companiesTable.id, { onDelete: "restrict" }),
  fullName: text("full_name").notNull(),
  nameKey: text("name_key").notNull(),
  position: text("position"),
  visaExpiry: date("visa_expiry", { mode: "string" }),
  emiratesIdExpiry: date("emirates_id_expiry", { mode: "string" }),
  labourCardExpiry: date("labour_card_expiry", { mode: "string" }),
  notes: text("notes"),
  ...timestamps,
}, (table) => ({
  ownerCompanyName: uniqueIndex("jarvis_employees_owner_company_name_idx").on(table.ownerKey, table.companyId, table.nameKey),
  ownerUpdated: index("jarvis_employees_owner_updated_idx").on(table.ownerKey, table.updatedAt),
  company: index("jarvis_employees_company_idx").on(table.companyId),
}));

export const applicationsTable = pgTable("jarvis_applications", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  /** What the application is for, e.g. "visa", "emirates id", "fta amendment". */
  kind: text("kind").notNull(),
  authority: text("authority").$type<Authority>().notNull(),
  companyId: uuid("company_id").references(() => companiesTable.id, { onDelete: "restrict" }),
  employeeId: uuid("employee_id").references(() => employeesTable.id, { onDelete: "restrict" }),
  referenceNumber: text("reference_number"),
  status: text("status").$type<ApplicationStatus>().notNull().default("pending"),
  submittedOn: date("submitted_on", { mode: "string" }),
  decidedOn: date("decided_on", { mode: "string" }),
  rejectionReason: text("rejection_reason"),
  notes: text("notes"),
  ...timestamps,
}, (table) => ({
  ownerReference: uniqueIndex("jarvis_applications_owner_reference_idx")
    .on(table.ownerKey, table.authority, table.referenceNumber)
    .where(sql`${table.referenceNumber} is not null`),
  ownerUpdated: index("jarvis_applications_owner_updated_idx").on(table.ownerKey, table.updatedAt),
  ownerStatus: index("jarvis_applications_owner_status_idx").on(table.ownerKey, table.status),
  company: index("jarvis_applications_company_idx").on(table.companyId),
  employee: index("jarvis_applications_employee_idx").on(table.employeeId),
}));

export const tasksTable = pgTable("jarvis_tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  title: text("title").notNull(),
  titleKey: text("title_key").notNull(),
  description: text("description"),
  status: text("status").$type<TaskStatus>().notNull().default("pending"),
  assignee: text("assignee"),
  companyId: uuid("company_id").references(() => companiesTable.id, { onDelete: "restrict" }),
  employeeId: uuid("employee_id").references(() => employeesTable.id, { onDelete: "restrict" }),
  applicationId: uuid("application_id").references(() => applicationsTable.id, { onDelete: "restrict" }),
  deadline: date("deadline", { mode: "string" }),
  pendingActions: jsonb("pending_actions").$type<string[]>().notNull().default([]),
  completedActions: jsonb("completed_actions").$type<string[]>().notNull().default([]),
  dependsOn: jsonb("depends_on").$type<string[]>().notNull().default([]),
  lastError: text("last_error"),
  conversationId: uuid("conversation_id").references(() => conversationsTable.id, { onDelete: "set null" }),
  ...timestamps,
}, (table) => ({
  // One open task per title: a repeated request updates it instead of duplicating it.
  ownerOpenTitle: uniqueIndex("jarvis_tasks_owner_open_title_idx")
    .on(table.ownerKey, table.titleKey)
    .where(sql`${table.archivedAt} is null and ${table.status} not in ('completed', 'rejected', 'cancelled')`),
  ownerUpdated: index("jarvis_tasks_owner_updated_idx").on(table.ownerKey, table.updatedAt),
  ownerStatus: index("jarvis_tasks_owner_status_idx").on(table.ownerKey, table.status),
}));

export const documentsTable = pgTable("jarvis_documents", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  sha256: text("sha256").notNull(),
  source: text("source").notNull().default("upload"),
  extractionStatus: text("extraction_status").$type<ExtractionStatus>().notNull(),
  extractionError: text("extraction_error"),
  /** Text taken directly from the file (source facts). Never AI-written. */
  extractedText: text("extracted_text"),
  /** Optional AI interpretation, always kept apart from the source text. */
  aiSummary: text("ai_summary"),
  /** Derived from the file by the document intelligence engine: category, sensitivity, key facts with source excerpts. Null for documents saved before Phase 9. */
  intelligence: jsonb("intelligence").$type<Record<string, unknown>>(),
  /** When the stored text, facts and summary are removed. Null means kept until the owner removes them. */
  retainUntil: timestamp("retain_until", { withTimezone: true }),
  companyId: uuid("company_id").references(() => companiesTable.id, { onDelete: "restrict" }),
  employeeId: uuid("employee_id").references(() => employeesTable.id, { onDelete: "restrict" }),
  applicationId: uuid("application_id").references(() => applicationsTable.id, { onDelete: "restrict" }),
  taskId: uuid("task_id").references(() => tasksTable.id, { onDelete: "restrict" }),
  ...timestamps,
}, (table) => ({
  ownerHash: uniqueIndex("jarvis_documents_owner_sha_idx").on(table.ownerKey, table.sha256),
  ownerUpdated: index("jarvis_documents_owner_updated_idx").on(table.ownerKey, table.updatedAt),
  textSearch: index("jarvis_documents_text_search_idx").using(
    "gin",
    sql`to_tsvector('simple', coalesce(${table.filename}, '') || ' ' || coalesce(${table.extractedText}, ''))`,
  ),
}));

/**
 * What a document can be connected to. "conversation", "memory" and "document" point at a stored
 * record by id; the others name a project, goal, decision or event in the owner's words.
 */
export const documentLinkKindValues = ["conversation", "memory", "document", "project", "goal", "decision", "event"] as const;
export type DocumentLinkKind = (typeof documentLinkKindValues)[number];

export const documentLinksTable = pgTable("jarvis_document_links", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  documentId: uuid("document_id").notNull().references(() => documentsTable.id, { onDelete: "cascade" }),
  targetKind: text("target_kind").$type<DocumentLinkKind>().notNull(),
  /** A record id for conversation, memory and document links; a name for the others. */
  targetId: text("target_id").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  unique: uniqueIndex("jarvis_document_links_unique_idx").on(table.ownerKey, table.documentId, table.targetKind, table.targetId),
  byTarget: index("jarvis_document_links_target_idx").on(table.ownerKey, table.targetKind, table.targetId),
}));
export type DocumentLink = typeof documentLinksTable.$inferSelect;

export const memoryEventEntityValues = ["fact", "company", "employee", "application", "task", "document"] as const;
export type MemoryEventEntity = (typeof memoryEventEntityValues)[number];

/** Append-only audit trail. No foreign keys, so history survives deletion. */
export const memoryEventsTable = pgTable("jarvis_memory_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  entityType: text("entity_type").$type<MemoryEventEntity>().notNull(),
  entityId: uuid("entity_id").notNull(),
  action: text("action").notNull(),
  changes: jsonb("changes").$type<Record<string, { from: unknown; to: unknown }>>().notNull().default({}),
  note: text("note"),
  source: text("source").notNull(),
  conversationId: uuid("conversation_id"),
  runId: uuid("run_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  entity: index("jarvis_memory_events_entity_idx").on(table.ownerKey, table.entityType, table.entityId, table.createdAt),
  ownerCreated: index("jarvis_memory_events_owner_created_idx").on(table.ownerKey, table.createdAt),
}));

export type Company = typeof companiesTable.$inferSelect;
export type Employee = typeof employeesTable.$inferSelect;
export type Application = typeof applicationsTable.$inferSelect;
export type Task = typeof tasksTable.$inferSelect;
export type DocumentRecord = typeof documentsTable.$inferSelect;
export type MemoryEvent = typeof memoryEventsTable.$inferSelect;
