import { pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { conversationsTable } from "./conversations";

/**
 * Links an outside chat (e.g. one Telegram chat) to the Jarvis conversation it
 * currently writes into. "/new" on the channel points it at a fresh conversation.
 */
export const channelLinksTable = pgTable("jarvis_channel_links", {
  id: uuid("id").defaultRandom().primaryKey(),
  channel: text("channel").notNull(),
  externalChatId: text("external_chat_id").notNull(),
  ownerKey: text("owner_key").notNull(),
  conversationId: uuid("conversation_id").notNull().references(() => conversationsTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  channelChat: uniqueIndex("jarvis_channel_links_channel_chat_idx").on(table.channel, table.externalChatId),
}));

export type ChannelLink = typeof channelLinksTable.$inferSelect;
