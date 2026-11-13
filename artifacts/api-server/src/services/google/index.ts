import { db, operationLogTable, type OperationStatus } from "@workspace/db";
import { GoogleApi } from "./api";
import { GoogleConnectionService, googleConfigFromEnv, type GoogleServiceOptions } from "./connection";

export * from "./connection";
export { GoogleApi } from "./api";

let service: GoogleConnectionService | null | undefined;

/** The Google connection service, or null when Google is not configured on this server. */
export function googleService(): GoogleConnectionService | null {
  if (service !== undefined) return service;
  const config = googleConfigFromEnv();
  service = config.enabled ? new GoogleConnectionService(config) : null;
  return service;
}

/** Replaces the service (tests point it at a fake Google server). */
export function setGoogleService(next: GoogleConnectionService | null | undefined): void {
  service = next;
}

export function createGoogleService(env: NodeJS.ProcessEnv, options: GoogleServiceOptions = {}): GoogleConnectionService | null {
  const config = googleConfigFromEnv(env);
  return config.enabled ? new GoogleConnectionService(config, { ...options, env }) : null;
}

export function googleApiFor(ownerKey: string): GoogleApi | null {
  const current = googleService();
  return current ? new GoogleApi(current, ownerKey) : null;
}

export type OperationRecord = {
  ownerKey: string;
  service: "gmail" | "sheets" | "drive";
  tool: string;
  operation: string;
  target?: string | null;
  status: OperationStatus;
  verified: boolean;
  summary: string;
  details?: Record<string, unknown>;
  conversationId?: string;
  runId?: string;
};

/** Appends to the operation log. Never throws: logging must not change the result. */
export async function recordOperation(record: OperationRecord): Promise<void> {
  try {
    await db.insert(operationLogTable).values({
      ownerKey: record.ownerKey,
      service: record.service,
      tool: record.tool,
      operation: record.operation,
      target: record.target?.slice(0, 300) ?? null,
      status: record.status,
      verified: record.verified,
      summary: record.summary.slice(0, 500),
      details: record.details ?? {},
      conversationId: record.conversationId ?? null,
      runId: record.runId ?? null,
    });
  } catch {
    // The operation already happened; a missing log line is reported nowhere else.
  }
}
