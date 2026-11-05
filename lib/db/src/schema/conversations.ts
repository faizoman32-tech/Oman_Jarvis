import { pgTable, text, timestamp, uuid, index } from "drizzle-orm/pg-core";

export const conversationsTable = pgTable("jarvis_conversations", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull().default("jarvis-local"),
  title: text("title").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  titleIndex: index("jarvis_conversations_title_idx").on(table.title),
  updatedAtIndex: index("jarvis_conversations_updated_at_idx").on(table.updatedAt),
  ownerUpdatedAtIndex: index("jarvis_conversations_owner_updated_at_idx").on(table.ownerKey, table.updatedAt),
}));

export type Conversation = typeof conversationsTable.$inferSelect;
export type InsertConversation = typeof conversationsTable.$inferInsert;
