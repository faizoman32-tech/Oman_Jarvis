import { and, desc, eq, lt } from "drizzle-orm";
import {
  agentRunsTable,
  approvalsTable,
  db,
  type AgentRun,
  type RunStatus,
  type RunStep,
} from "@workspace/db";
import type { AgentEvent } from "../ai/assistant-service";

type StepEvent = Extract<AgentEvent, { type: "step" }>["step"];

export type PendingApprovalView = {
  id: string;
  toolName: string;
  title: string;
  summary: string;
  expiresAt: string;
};

export type RunView = {
  id: string;
  conversationId: string | null;
  status: RunStatus;
  steps: RunStep[];
  reply: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  pendingApproval?: PendingApprovalView;
};

export class RunNotFoundError extends Error {
  constructor() {
    super("Task not found.");
    this.name = "RunNotFoundError";
  }
}

export class RunStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunStateError";
  }
}

const TERMINAL_STEP_STATUSES = new Set(["completed", "failed", "skipped"]);
const INTERRUPTED_MESSAGE = "This task was interrupted because the server restarted.";

/**
 * Records one run's progress. Step updates are written in order through a single
 * promise chain, so a slow write can never overwrite a newer state.
 */
export class RunTracker {
  private chain: Promise<void> = Promise.resolve();

  constructor(
    readonly runId: string,
    private readonly steps: RunStep[],
    private readonly now: () => Date,
  ) {}

  onStep(event: StepEvent): void {
    const timestamp = this.now().toISOString();
    const existing = this.steps.find((step) => step.id === event.id);
    if (existing) {
      existing.status = event.status;
      if (event.errorCode) existing.errorCode = event.errorCode;
      if (TERMINAL_STEP_STATUSES.has(event.status)) existing.finishedAt = timestamp;
    } else {
      this.steps.push({
        id: event.id,
        toolName: event.toolName,
        status: event.status,
        ...(event.errorCode ? { errorCode: event.errorCode } : {}),
        startedAt: timestamp,
        ...(TERMINAL_STEP_STATUSES.has(event.status) ? { finishedAt: timestamp } : {}),
      });
    }
    const snapshot = structuredClone(this.steps);
    this.enqueue(async () => {
      await db.update(agentRunsTable)
        .set({ steps: snapshot, updatedAt: this.now() })
        .where(eq(agentRunsTable.id, this.runId));
    });
  }

  /** Writes the final state after all pending step writes. */
  async finish(status: RunStatus, fields: { reply?: string; error?: string; approvalId?: string } = {}): Promise<void> {
    const snapshot = structuredClone(this.steps);
    this.enqueue(async () => {
      await db.update(agentRunsTable)
        .set({
          status,
          steps: snapshot,
          reply: fields.reply ?? null,
          error: fields.error ?? null,
          approvalId: fields.approvalId ?? null,
          updatedAt: this.now(),
        })
        .where(eq(agentRunsTable.id, this.runId));
    });
    await this.chain;
  }

  private enqueue(write: () => Promise<void>): void {
    // A failed progress write must not stop the task; the final write is retried by finish().
    this.chain = this.chain.then(write).catch(() => undefined);
  }
}

export class RunService {
  private readonly active = new Map<string, AbortController>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  /**
   * Starts a run. With a client request id, a repeated request returns the
   * existing run instead of starting the work again.
   */
  async start(input: { ownerKey: string; conversationId?: string; clientRequestId?: string }): Promise<{ run: AgentRun; created: boolean }> {
    const values = {
      ownerKey: input.ownerKey,
      conversationId: input.conversationId ?? null,
      clientRequestId: input.clientRequestId ?? null,
      status: "running" as const,
      steps: [],
    };
    if (!input.clientRequestId) {
      const [run] = await db.insert(agentRunsTable).values(values).returning();
      if (!run) throw new Error("Run could not be created.");
      return { run, created: true };
    }
    const [inserted] = await db.insert(agentRunsTable).values(values)
      .onConflictDoNothing({ target: [agentRunsTable.ownerKey, agentRunsTable.clientRequestId] })
      .returning();
    if (inserted) return { run: inserted, created: true };
    const [existing] = await db.select().from(agentRunsTable).where(and(
      eq(agentRunsTable.ownerKey, input.ownerKey),
      eq(agentRunsTable.clientRequestId, input.clientRequestId),
    ));
    if (!existing) throw new Error("Run could not be created.");
    return { run: existing, created: false };
  }

  tracker(run: Pick<AgentRun, "id" | "steps">): RunTracker {
    return new RunTracker(run.id, structuredClone(run.steps ?? []), this.now);
  }

  /** Re-opens a run that paused for approval, so the approved work is recorded on it. */
  async resume(runId: string): Promise<RunTracker | undefined> {
    const [run] = await db.update(agentRunsTable)
      .set({ status: "running", approvalId: null, updatedAt: this.now() })
      .where(and(eq(agentRunsTable.id, runId), eq(agentRunsTable.status, "awaiting_approval")))
      .returning();
    return run ? this.tracker(run) : undefined;
  }

  /** Makes a running run cancellable from another request in this process. */
  register(runId: string, controller: AbortController): () => void {
    this.active.set(runId, controller);
    return () => {
      if (this.active.get(runId) === controller) this.active.delete(runId);
    };
  }

  async get(runId: string, ownerKey: string): Promise<RunView> {
    const [run] = await db.select().from(agentRunsTable)
      .where(and(eq(agentRunsTable.id, runId), eq(agentRunsTable.ownerKey, ownerKey)));
    if (!run) throw new RunNotFoundError();
    return this.view(run);
  }

  async listForConversation(ownerKey: string, conversationId: string, limit = 10): Promise<RunView[]> {
    const runs = await db.select().from(agentRunsTable)
      .where(and(eq(agentRunsTable.ownerKey, ownerKey), eq(agentRunsTable.conversationId, conversationId)))
      .orderBy(desc(agentRunsTable.createdAt))
      .limit(limit);
    return Promise.all(runs.map((run) => this.view(run)));
  }

  /**
   * Stops a run. A running one is aborted (its request records the cancellation);
   * one waiting for approval is cancelled together with its approval.
   */
  async cancel(runId: string, ownerKey: string): Promise<RunView> {
    const current = await this.get(runId, ownerKey);
    if (current.status === "running") {
      const controller = this.active.get(runId);
      if (!controller) throw new RunStateError("This task is no longer running.");
      controller.abort();
      return { ...current, status: "cancelled" };
    }
    if (current.status === "awaiting_approval") {
      const [run] = await db.select().from(agentRunsTable).where(eq(agentRunsTable.id, runId));
      if (run?.approvalId) {
        await db.update(approvalsTable).set({ status: "cancelled" })
          .where(and(eq(approvalsTable.id, run.approvalId), eq(approvalsTable.status, "pending")));
      }
      const [cancelled] = await db.update(agentRunsTable)
        .set({ status: "cancelled", error: "You cancelled this task.", updatedAt: this.now() })
        .where(and(eq(agentRunsTable.id, runId), eq(agentRunsTable.status, "awaiting_approval")))
        .returning();
      if (!cancelled) throw new RunStateError("This task already finished.");
      return this.view(cancelled);
    }
    throw new RunStateError("This task already finished.");
  }

  /** Stops the run that was waiting on an approval the user just rejected. */
  async settleRejectedApproval(approvalId: string): Promise<void> {
    await db.update(agentRunsTable)
      .set({ status: "cancelled", error: "You rejected the action, so the task stopped.", updatedAt: this.now() })
      .where(and(eq(agentRunsTable.approvalId, approvalId), eq(agentRunsTable.status, "awaiting_approval")));
  }

  /** Marks runs left running by a previous server process as failed. */
  async failInterrupted(): Promise<number> {
    const failed = await db.update(agentRunsTable)
      .set({ status: "failed", error: INTERRUPTED_MESSAGE, updatedAt: this.now() })
      .where(and(eq(agentRunsTable.status, "running"), lt(agentRunsTable.updatedAt, this.now())))
      .returning({ id: agentRunsTable.id });
    return failed.length;
  }

  /** Builds the public view, settling a paused run whose approval was rejected or expired. */
  private async view(run: AgentRun): Promise<RunView> {
    let current = run;
    let pendingApproval: PendingApprovalView | undefined;
    if (run.status === "awaiting_approval" && run.approvalId) {
      const [approval] = await db.select().from(approvalsTable).where(eq(approvalsTable.id, run.approvalId));
      const expired = approval && approval.status === "pending" && approval.expiresAt.getTime() <= this.now().getTime();
      if (approval && approval.status === "pending" && !expired) {
        const preview = approval.preview as { title?: unknown; summary?: unknown };
        pendingApproval = {
          id: approval.id,
          toolName: approval.toolName,
          title: typeof preview.title === "string" ? preview.title : approval.toolName,
          summary: typeof preview.summary === "string" ? preview.summary : "",
          expiresAt: approval.expiresAt.toISOString(),
        };
      } else if (!approval || expired || approval.status === "rejected" || approval.status === "expired" || approval.status === "cancelled") {
        const rejected = approval?.status === "rejected";
        const [settled] = await db.update(agentRunsTable)
          .set({
            status: rejected ? "cancelled" : "failed",
            error: rejected ? "You rejected the action, so the task stopped." : "The approval expired before it was answered.",
            updatedAt: this.now(),
          })
          .where(and(eq(agentRunsTable.id, run.id), eq(agentRunsTable.status, "awaiting_approval")))
          .returning();
        if (settled) current = settled;
      }
    }
    return {
      id: current.id,
      conversationId: current.conversationId,
      status: current.status,
      steps: current.steps ?? [],
      reply: current.reply,
      error: current.error,
      createdAt: current.createdAt.toISOString(),
      updatedAt: current.updatedAt.toISOString(),
      ...(pendingApproval ? { pendingApproval } : {}),
    };
  }
}

/** One shared instance: cancellation needs the in-process map of running tasks. */
export const runService = new RunService();
