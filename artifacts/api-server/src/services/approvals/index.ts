import { and, eq, gt, lt } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { approvalsTable, db, type Approval, type ApprovalStatus } from "@workspace/db";
import type { ToolApprovalPreview, ToolPermission } from "../tools/types";

export const APPROVAL_TTL_MS = 5 * 60_000;

export type ApprovalContinuation = Record<string, unknown>;
export type ApprovalRequest = {
  id: string;
  traceId: string;
  toolName: string;
  permission: ToolPermission;
  preview: ToolApprovalPreview;
  expiresAt: Date;
};

/** Thrown for expected approval state problems; its message is safe to show the user. */
export class ApprovalStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalStateError";
  }
}

/** Stable JSON with sorted object keys, so equal values always serialize identically. */
export function canonicalJson(value: unknown): string {
  return canonical(value);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function approvalFingerprint(toolName: string, permission: ToolPermission, input: unknown): string {
  return createHash("sha256").update(`${toolName}\n${permission}\n${canonical(input)}`).digest("hex");
}

export class ApprovalService {
  constructor(private readonly now: () => Date = () => new Date()) {}

  async create(input: {
    traceId: string;
    toolName: string;
    permission: ToolPermission;
    validatedInput: unknown;
    preview: ToolApprovalPreview;
    continuation: ApprovalContinuation;
  }): Promise<ApprovalRequest> {
    const expiresAt = new Date(this.now().getTime() + APPROVAL_TTL_MS);
    const [approval] = await db.insert(approvalsTable).values({
      id: randomUUID(), traceId: input.traceId, toolName: input.toolName,
      permission: input.permission, status: "pending",
      fingerprint: approvalFingerprint(input.toolName, input.permission, input.validatedInput),
      validatedInput: input.validatedInput as Record<string, unknown>,
      preview: input.preview as Record<string, unknown>,
      continuation: input.continuation,
      expiresAt,
    }).returning();
    if (!approval) throw new Error("Approval could not be created.");
    return this.public(approval);
  }

  async reject(id: string): Promise<ApprovalStatus> {
    await this.expire(id);
    const [row] = await db.update(approvalsTable).set({ status: "rejected" })
      .where(and(eq(approvalsTable.id, id), eq(approvalsTable.status, "pending"))).returning();
    if (row) return row.status;
    return this.status(id);
  }

  async claim(id: string): Promise<Approval> {
    await this.expire(id);
    const [approved] = await db.update(approvalsTable).set({ status: "approved", approvedAt: new Date() })
      .where(and(eq(approvalsTable.id, id), eq(approvalsTable.status, "pending"), gt(approvalsTable.expiresAt, this.now())))
      .returning();
    const candidate = approved ?? await this.find(id);
    if (!candidate || candidate.status !== "approved") throw new ApprovalStateError("Approval is not pending.");
    const [claimed] = await db.update(approvalsTable).set({ status: "executing" })
      .where(and(eq(approvalsTable.id, id), eq(approvalsTable.status, "approved"), gt(approvalsTable.expiresAt, this.now())))
      .returning();
    if (!claimed) throw new ApprovalStateError("Approval was already consumed or expired.");
    return claimed;
  }

  async complete(id: string, status: "executed" | "failed", result: unknown): Promise<void> {
    await db.update(approvalsTable).set({ status, result: result as Record<string, unknown>, executedAt: new Date() })
      .where(and(eq(approvalsTable.id, id), eq(approvalsTable.status, "executing")));
  }

  private async expire(id: string): Promise<void> {
    await db.update(approvalsTable).set({ status: "expired" })
      .where(and(eq(approvalsTable.id, id), eq(approvalsTable.status, "pending"), lt(approvalsTable.expiresAt, this.now())));
  }
  private async find(id: string): Promise<Approval | undefined> {
    const [row] = await db.select().from(approvalsTable).where(eq(approvalsTable.id, id)); return row;
  }
  private async status(id: string): Promise<ApprovalStatus> {
    const row = await this.find(id); if (!row) throw new ApprovalStateError("Approval was not found."); return row.status;
  }
  private public(row: Approval): ApprovalRequest {
    return { id: row.id, traceId: row.traceId, toolName: row.toolName, permission: row.permission as ToolPermission, preview: row.preview as ToolApprovalPreview, expiresAt: row.expiresAt };
  }
}

export function createApprovalService(): ApprovalService { return new ApprovalService(); }
