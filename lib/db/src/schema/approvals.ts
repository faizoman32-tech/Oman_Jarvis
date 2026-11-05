import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const approvalStatusValues = ["pending", "approved", "executing", "executed", "rejected", "expired", "cancelled", "failed"] as const;
export type ApprovalStatus = (typeof approvalStatusValues)[number];

export const approvalsTable = pgTable("jarvis_approvals", {
  id: uuid("id").defaultRandom().primaryKey(),
  traceId: uuid("trace_id").notNull(),
  toolName: text("tool_name").notNull(),
  permission: text("permission").notNull(),
  status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
  fingerprint: text("fingerprint").notNull(),
  validatedInput: jsonb("validated_input").notNull(),
  preview: jsonb("preview").notNull(),
  continuation: jsonb("continuation").notNull(),
  result: jsonb("result"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  executedAt: timestamp("executed_at", { withTimezone: true }),
}, (table) => ({
  statusExpiryIndex: index("jarvis_approvals_status_expiry_idx").on(table.status, table.expiresAt),
  traceIndex: index("jarvis_approvals_trace_idx").on(table.traceId),
}));

export type Approval = typeof approvalsTable.$inferSelect;
