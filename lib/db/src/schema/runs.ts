import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const runStatusValues = ["running", "awaiting_approval", "completed", "failed", "cancelled"] as const;
export type RunStatus = (typeof runStatusValues)[number];

export const runStepStatusValues = ["running", "completed", "failed", "awaiting_approval", "skipped"] as const;
export type RunStepStatus = (typeof runStepStatusValues)[number];

/** One tool step of a run. Holds no tool arguments or results, only what happened. */
export type RunStep = {
  id: string;
  toolName: string;
  status: RunStepStatus;
  errorCode?: string;
  startedAt: string;
  finishedAt?: string;
};

/** One agent task: a chat request and everything it did, including after approvals. */
export const agentRunsTable = pgTable("jarvis_agent_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  conversationId: uuid("conversation_id"),
  clientRequestId: text("client_request_id"),
  status: text("status").$type<RunStatus>().notNull().default("running"),
  steps: jsonb("steps").$type<RunStep[]>().notNull().default([]),
  reply: text("reply"),
  error: text("error"),
  approvalId: uuid("approval_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  ownerRequestIndex: uniqueIndex("jarvis_agent_runs_owner_request_idx").on(table.ownerKey, table.clientRequestId),
  ownerConversationIndex: index("jarvis_agent_runs_owner_conversation_idx").on(table.ownerKey, table.conversationId, table.createdAt),
  statusIndex: index("jarvis_agent_runs_status_idx").on(table.status),
}));

export type AgentRun = typeof agentRunsTable.$inferSelect;
