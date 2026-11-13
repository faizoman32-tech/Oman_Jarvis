import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const connectionStatusValues = ["connected", "reconnect_required", "error"] as const;
export type ConnectionStatus = (typeof connectionStatusValues)[number];

/**
 * An OAuth connection to an outside account (e.g. Google). Tokens are stored
 * encrypted (AES-256-GCM with JARVIS_TOKEN_KEY); they are never returned by the API.
 */
export const oauthConnectionsTable = pgTable("jarvis_oauth_connections", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  provider: text("provider").notNull(),
  accountEmail: text("account_email"),
  scopes: text("scopes").notNull().default(""),
  refreshTokenEnc: text("refresh_token_enc"),
  accessTokenEnc: text("access_token_enc"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  status: text("status").$type<ConnectionStatus>().notNull(),
  lastError: text("last_error"),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  ownerProvider: uniqueIndex("jarvis_oauth_connections_owner_provider_idx").on(table.ownerKey, table.provider),
}));

export type OAuthConnection = typeof oauthConnectionsTable.$inferSelect;

export const operationStatusValues = ["succeeded", "failed", "verification_failed"] as const;
export type OperationStatus = (typeof operationStatusValues)[number];

/**
 * What Jarvis did in an outside service (Gmail, Sheets ...): one row per
 * operation, with the verified result. Holds summaries, never email bodies or tokens.
 */
export const operationLogTable = pgTable("jarvis_operation_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerKey: text("owner_key").notNull(),
  service: text("service").notNull(),
  tool: text("tool").notNull(),
  operation: text("operation").notNull(),
  target: text("target"),
  status: text("status").$type<OperationStatus>().notNull(),
  verified: boolean("verified").notNull().default(false),
  summary: text("summary").notNull(),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  conversationId: uuid("conversation_id"),
  runId: uuid("run_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  ownerCreated: index("jarvis_operation_log_owner_created_idx").on(table.ownerKey, table.createdAt),
}));

export type OperationLogEntry = typeof operationLogTable.$inferSelect;
