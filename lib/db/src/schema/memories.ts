import { createInsertSchema } from "drizzle-zod";
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod/v4";

export const memoriesTable = pgTable(
  "jarvis_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerKey: text("owner_key").notNull().default("default-user"),
    content: text("content").notNull(),
    category: text("category").notNull().default("Other"),
    projectContext: text("project_context"),
    importance: integer("importance").notNull().default(3),
    /** Where the memory came from (e.g. "tool:remember_memory", "panel"). */
    source: text("source"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    ownerUpdatedIndex: index("jarvis_memories_owner_updated_idx").on(
      table.ownerKey,
      table.updatedAt,
    ),
    ownerCategoryIndex: index("jarvis_memories_owner_category_idx").on(
      table.ownerKey,
      table.category,
    ),
  }),
);

export const insertMemorySchema = createInsertSchema(memoriesTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const memoryContentSchema = z.string().trim().min(1).max(4000);
export const memoryCategorySchema = z.string().trim().min(1).max(64);
export const memoryImportanceSchema = z.number().int().min(1).max(5);

export type Memory = typeof memoriesTable.$inferSelect;
export type InsertMemory = typeof memoriesTable.$inferInsert;