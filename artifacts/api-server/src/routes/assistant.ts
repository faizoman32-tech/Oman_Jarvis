import { Router, type IRouter } from "express";
import {
  SendAssistantMessageBody,
  SendAssistantMessageResponse,
} from "@workspace/api-zod";
import {
  AssistantApprovalRequiredError,
  AssistantServiceError,
  continuationRunId,
  continueApprovedTool,
  runAssistant,
  type AgentEvent,
} from "../services/ai/assistant-service";
import { ProviderError, type AIProvider } from "../services/ai/provider";
import { createAIProvider } from "../services/ai/select-provider";
import {
  MAX_MESSAGE_LENGTH,
  sanitizeConversationHistory,
  sanitizeConversationText,
} from "../services/conversation/history";
import { createActivityLogger } from "../services/audit/activity";
import { createIntegrationRegistry } from "../services/integrations";
import { createPersistentMemoryStore, memoryOwnerKeyFor } from "../services/memory";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { createToolRegistry, type ToolRegistry } from "../services/tools";
import { ApprovalStateError, createApprovalService, type ApprovalService } from "../services/approvals";
import { approvalRateLimiter, strictRateLimiter } from "../middlewares/rate-limit";
import { runService, type RunService, type RunTracker } from "../services/runs";
import type { Request } from "express";
import type { AgentScope, RecallLookup } from "../services/ai/assistant-service";
import { RecallService } from "../services/recall";
import { loadConversationHistory } from "../services/conversations";
import type { ConversationHistoryItem } from "../services/conversation/history";

export type AssistantRouterOptions = {
  toolRegistry?: ToolRegistry;
  approvals?: ApprovalService;
  createProvider?: () => AIProvider;
  runs?: RunService;
};

type ParsedChat =
  | { ok: true; message: string; history: ReturnType<typeof sanitizeConversationHistory>; conversationId?: string; clientRequestId?: string; language?: "en" | "ml" }
  | { ok: false; error: string };

function parseChatRequest(req: { body: unknown; log: { warn: (meta: object, msg: string) => void } }): ParsedChat {
  const parsed = SendAssistantMessageBody.safeParse(req.body);
  if (!parsed.success) {
    req.log.warn({ errors: parsed.error.flatten() }, "Invalid assistant message");
    return { ok: false, error: "Please send a valid message." };
  }
  const message = sanitizeConversationText(parsed.data.message);
  if (
    !message ||
    message.length > MAX_MESSAGE_LENGTH ||
    (parsed.data.history ?? []).some(
      (item) => sanitizeConversationText(item.content).length > MAX_MESSAGE_LENGTH,
    )
  ) {
    return { ok: false, error: "Please send a non-empty message under 4000 characters." };
  }
  return {
    ok: true,
    message,
    history: sanitizeConversationHistory(parsed.data.history ?? []),
    ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
    ...(parsed.data.clientRequestId ? { clientRequestId: parsed.data.clientRequestId } : {}),
    ...(parsed.data.language ? { language: parsed.data.language } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isLocalJarvisOrigin(req: { get(name: string): string | undefined }): boolean {
  const origin = req.get("origin");
  return origin === "http://localhost:5000" || origin === "http://127.0.0.1:5000";
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getRouteId(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && UUID_PATTERN.test(value) ? value : undefined;
}

export function createAssistantRouter(options: AssistantRouterOptions = {}): IRouter {
  const router: IRouter = Router();
  const toolRegistry = options.toolRegistry ?? createToolRegistry();
  const integrationRegistry = createIntegrationRegistry();
  const approvals = options.approvals ?? createApprovalService();
  const createProvider = options.createProvider ?? (() => createAIProvider());
  const runs = options.runs ?? runService;

  const approvalResponse = (error: AssistantApprovalRequiredError) => ({
    approval: {
      id: error.approval.id,
      toolName: error.approval.toolName,
      title: error.approval.preview.title,
      summary: error.approval.preview.summary,
      expiresAt: error.approval.expiresAt.toISOString(),
    },
  });

  // Only messages written for users leave the server; anything else (database or
  // library errors) is replaced with a generic message so no internals leak.
  const safeFailure = (
    error: unknown,
    fallback = "The approved action could not be completed. Please try again.",
  ): { status: number; message: string } => {
    if (error instanceof ProviderError || error instanceof AssistantServiceError) {
      return { status: error.status, message: error.message };
    }
    return { status: 502, message: fallback };
  };

  const ownerOf = (req: unknown): string =>
    (req as AuthenticatedRequest).auth?.clientId ?? "anonymous";

  /** Memory identity for this request, from authentication only. */
  const scopeFor = (req: unknown, extra: { conversationId?: string; runId?: string } = {}): AgentScope => {
    const clientId = (req as AuthenticatedRequest).auth?.clientId;
    return { ownerKey: memoryOwnerKeyFor(clientId), clientOwnerKey: clientId ?? "anonymous", ...extra };
  };

  const recallFor = (scope: AgentScope): RecallLookup => async (query) =>
    (await new RecallService({ memoryOwnerKey: scope.ownerKey, clientOwnerKey: scope.clientOwnerKey }).recall({ query, limit: 6 })).items;

  /**
   * History comes from the stored conversation when one is named, so it cannot be
   * forged by the client and another owner's conversation cannot be read. If the
   * database is unreachable, the client's copy is used so the chat still works.
   */
  const historyFor = async (
    req: Request,
    chat: Extract<ParsedChat, { ok: true }>,
  ): Promise<{ ok: true; history: ConversationHistoryItem[] } | { ok: false }> => {
    if (!chat.conversationId) return { ok: true, history: chat.history };
    try {
      const loaded = await loadConversationHistory(ownerOf(req), chat.conversationId, chat.message);
      if (!loaded.found) return { ok: false };
      return { ok: true, history: sanitizeConversationHistory(loaded.history) };
    } catch (error) {
      req.log.warn({ errorName: error instanceof Error ? error.name : "unknown" }, "Stored history unavailable; using the client's copy");
      return { ok: true, history: chat.history };
    }
  };

  router.post("/approvals/:id/approve", approvalRateLimiter.middleware(), async (req, res): Promise<void> => {
    if (!isLocalJarvisOrigin(req)) {
      res.status(403).json({ error: "Approval is available only from the local Jarvis app." });
      return;
    }
    const approvalId = getRouteId(req.params.id);
    if (!approvalId) {
      res.status(400).json({ error: "A valid approval id is required." });
      return;
    }

    let approval: Awaited<ReturnType<ApprovalService["claim"]>>;
    try {
      approval = await approvals.claim(approvalId);
    } catch (error) {
      if (error instanceof ApprovalStateError) {
        res.status(409).json({ error: error.message });
        return;
      }
      req.log.warn({ errorName: error instanceof Error ? error.name : "unknown" }, "Approval claim failed");
      res.status(503).json({ error: "Approvals are temporarily unavailable. Please try again." });
      return;
    }

    const activity = createActivityLogger({
      info: (metadata, messageText) => req.log.info(metadata, messageText),
      warn: (metadata, messageText) => req.log.warn(metadata, messageText),
    });
    activity.record("approval_approved", { traceId: approval.traceId });

    const controller = new AbortController();
    let clientGone = false;
    const abortForClientDisconnect = () => {
      if (!res.writableEnded) {
        clientGone = true;
        controller.abort();
      }
    };
    res.once("close", abortForClientDisconnect);

    const runId = continuationRunId(approval.continuation);
    const tracker: RunTracker | undefined = runId ? await runs.resume(runId).catch(() => undefined) : undefined;
    const unregister = tracker ? runs.register(tracker.runId, controller) : () => undefined;
    const onEvent = (event: AgentEvent) => {
      if (event.type === "step") tracker?.onStep(event.step);
    };

    try {
      if (!isRecord(approval.continuation)) {
        throw new AssistantServiceError("tool_execution", 502, "Approval continuation is invalid.");
      }
      const completed = await continueApprovedTool({
        provider: createProvider(),
        toolRegistry,
        memory: createPersistentMemoryStore(memoryOwnerKeyFor((req as AuthenticatedRequest).auth?.clientId)),
        activity,
        approvals,
        traceId: approval.traceId,
        toolName: approval.toolName,
        validatedInput: approval.validatedInput,
        continuation: approval.continuation,
        signal: controller.signal,
        onEvent,
        scope: scopeFor(req, tracker ? { runId: tracker.runId } : {}),
      });
      await approvals.complete(approval.id, completed.toolSucceeded ? "executed" : "failed", completed.result);
      await tracker?.finish("completed", { reply: completed.reply });
      activity.record(completed.toolSucceeded ? "approval_executed" : "approval_failed", { traceId: approval.traceId });
      if (!res.writableEnded) {
        res.json({ reply: completed.reply, approvalId: approval.id, status: "executed" });
      }
    } catch (error) {
      if (error instanceof AssistantApprovalRequiredError) {
        // The approved action ran; the task then needs another approval to go on.
        await approvals.complete(approval.id, "executed", { continuedWithApproval: error.approval.id }).catch(() => undefined);
        await tracker?.finish("awaiting_approval", { approvalId: error.approval.id });
        activity.record("approval_executed", { traceId: approval.traceId });
        if (!res.writableEnded) res.status(error.status).json(approvalResponse(error));
        return;
      }
      const cancelled = controller.signal.aborted;
      const failure = cancelled
        ? { status: 409, message: "The task was cancelled." }
        : safeFailure(error);
      await approvals.complete(approval.id, "failed", { error: failure.message }).catch(() => undefined);
      await tracker?.finish(cancelled ? "cancelled" : "failed", { error: failure.message });
      activity.record("approval_failed", { traceId: approval.traceId, status: failure.status });
      req.log.warn({ status: failure.status, errorName: error instanceof Error ? error.name : "unknown" }, "Approved action failed");
      if (!res.writableEnded && !clientGone) {
        res.status(failure.status).json({ error: failure.message });
      }
    } finally {
      unregister();
      res.off("close", abortForClientDisconnect);
    }
  });

  router.post("/approvals/:id/reject", approvalRateLimiter.middleware(), async (req, res): Promise<void> => {
    if (!isLocalJarvisOrigin(req)) {
      res.status(403).json({ error: "Approval is available only from the local Jarvis app." });
      return;
    }
    const approvalId = getRouteId(req.params.id);
    if (!approvalId) {
      res.status(400).json({ error: "A valid approval id is required." });
      return;
    }
    try {
      const status = await approvals.reject(approvalId);
      if (status === "rejected") {
        // Best effort: reads of the run settle it anyway if this write fails.
        await runs.settleRejectedApproval(approvalId).catch(() => undefined);
      }
      res.json({ approvalId, status });
    } catch (error) {
      if (error instanceof ApprovalStateError) {
        res.status(409).json({ error: error.message });
        return;
      }
      req.log.warn({ errorName: error instanceof Error ? error.name : "unknown" }, "Approval rejection failed");
      res.status(503).json({ error: "Approvals are temporarily unavailable. Please try again." });
    }
  });

  router.post("/chat", strictRateLimiter.middleware(), async (req, res): Promise<void> => {
  const chat = parseChatRequest(req);
  if (!chat.ok) {
    res.status(400).json({ error: chat.error });
    return;
  }
  const resolved = await historyFor(req, chat);
  if (!resolved.ok) {
    res.status(404).json({ error: "Conversation not found." });
    return;
  }
  const { message } = chat;
  const { history } = resolved;
  const scope = scopeFor(req, chat.conversationId ? { conversationId: chat.conversationId } : {});

  const activity = createActivityLogger({
    info: (metadata, messageText) => req.log.info(metadata, messageText),
    warn: (metadata, messageText) => req.log.warn(metadata, messageText),
  });

  const controller = new AbortController();
  let clientDisconnected = req.aborted || res.destroyed;
  const abortForClientDisconnect = () => {
    if (res.writableEnded) {
      return;
    }

    clientDisconnected = true;
    controller.abort();
  };
  req.once("aborted", abortForClientDisconnect);
  res.once("close", abortForClientDisconnect);

  try {
    const result = await runAssistant({
      ...(chat.language ? { language: chat.language } : {}),
      message,
      history,
      provider: createProvider(),
      toolRegistry,
      memory: createPersistentMemoryStore(memoryOwnerKeyFor((req as AuthenticatedRequest).auth?.clientId)),
      integrations: integrationRegistry,
      activity,
      approvals,
      signal: controller.signal,
      scope,
      recall: recallFor(scope),
    });

    if (clientDisconnected || res.writableEnded) {
      return;
    }

    res.json(SendAssistantMessageResponse.parse({ reply: result.reply }));
  } catch (error) {
    if (
      clientDisconnected ||
      req.aborted ||
      res.destroyed ||
      res.writableEnded
    ) {
      return;
    }

    if (error instanceof AssistantApprovalRequiredError) {
      res.status(error.status).json(approvalResponse(error));
      return;
    }

    const failure =
      error instanceof ProviderError || error instanceof AssistantServiceError
        ? error
        : new AssistantServiceError(
            "tool_execution",
            502,
            "Jarvis could not complete the request. Please try again.",
          );

    activity.record("assistant_failed", { status: failure.status });
    req.log.warn(
      {
        status: failure.status,
        kind:
          error instanceof ProviderError || error instanceof AssistantServiceError
            ? error.name
            : "unknown",
      },
      "Jarvis request failed",
    );
    res.status(failure.status).json({ error: failure.message });
  } finally {
    req.off("aborted", abortForClientDisconnect);
    res.off("close", abortForClientDisconnect);
  }
  });

  /**
   * Streaming chat (Server-Sent Events). Events: run, delta, reset, step,
   * approval, done, cancelled, error. Each request is tracked as a run; repeating a
   * clientRequestId replays a finished reply instead of doing the work again.
   */
  router.post("/chat/stream", strictRateLimiter.middleware(), async (req, res): Promise<void> => {
    const chat = parseChatRequest(req);
    if (!chat.ok) {
      res.status(400).json({ error: chat.error });
      return;
    }
    const resolved = await historyFor(req, chat);
    if (!resolved.ok) {
      res.status(404).json({ error: "Conversation not found." });
      return;
    }
    const { history } = resolved;
    const ownerKey = ownerOf(req);

    let started: Awaited<ReturnType<RunService["start"]>>;
    try {
      started = await runs.start({
        ownerKey,
        ...(chat.conversationId ? { conversationId: chat.conversationId } : {}),
        ...(chat.clientRequestId ? { clientRequestId: chat.clientRequestId } : {}),
      });
    } catch (error) {
      req.log.warn({ errorName: error instanceof Error ? error.name : "unknown" }, "Run could not start");
      res.status(503).json({ error: "Jarvis could not start this task. Please try again." });
      return;
    }

    if (!started.created) {
      const existing = await runs.get(started.run.id, ownerKey).catch(() => undefined);
      if (existing?.status === "completed" && existing.reply) {
        res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" });
        res.write(`event: run\ndata: ${JSON.stringify({ runId: existing.id, status: "completed", replayed: true })}\n\n`);
        res.write(`event: done\ndata: ${JSON.stringify({ runId: existing.id, reply: existing.reply })}\n\n`);
        res.end();
        return;
      }
      res.status(409).json({ error: "This message was already sent and is being handled or has finished." });
      return;
    }

    const run = started.run;
    res.status(200).set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(": keep-alive\n\n");
    }, 15_000);

    const activity = createActivityLogger({
      info: (metadata, messageText) => req.log.info(metadata, messageText),
      warn: (metadata, messageText) => req.log.warn(metadata, messageText),
    });
    const controller = new AbortController();
    let clientGone = false;
    const abortForClientDisconnect = () => {
      if (!res.writableEnded) {
        clientGone = true;
        controller.abort();
      }
    };
    res.once("close", abortForClientDisconnect);
    const unregister = runs.register(run.id, controller);
    const tracker = runs.tracker(run);

    send("run", { runId: run.id, status: "running" });
    const onEvent = (event: AgentEvent) => {
      if (event.type === "step") {
        tracker.onStep(event.step);
        send("step", { step: event.step });
      } else if (event.type === "delta") {
        send("delta", { text: event.text });
      } else {
        send("reset", {});
      }
    };

    try {
      const scope = scopeFor(req, { runId: run.id, ...(chat.conversationId ? { conversationId: chat.conversationId } : {}) });
      const result = await runAssistant({
        ...(chat.language ? { language: chat.language } : {}),
        scope,
        recall: recallFor(scope),
        message: chat.message,
        history,
        provider: createProvider(),
        toolRegistry,
        memory: createPersistentMemoryStore(memoryOwnerKeyFor((req as AuthenticatedRequest).auth?.clientId)),
        integrations: integrationRegistry,
        activity,
        approvals,
        signal: controller.signal,
        onEvent,
        runId: run.id,
      });
      await tracker.finish("completed", { reply: result.reply });
      send("done", { runId: run.id, reply: SendAssistantMessageResponse.parse({ reply: result.reply }).reply });
    } catch (error) {
      if (error instanceof AssistantApprovalRequiredError) {
        await tracker.finish("awaiting_approval", { approvalId: error.approval.id });
        send("approval", { runId: run.id, ...approvalResponse(error) });
      } else if (controller.signal.aborted) {
        await tracker.finish("cancelled", { error: clientGone ? "The connection closed before the task finished." : "You cancelled this task." });
        send("cancelled", { runId: run.id });
      } else {
        const failure = safeFailure(error, "Jarvis could not complete the request. Please try again.");
        activity.record("assistant_failed", { status: failure.status });
        req.log.warn({ status: failure.status, errorName: error instanceof Error ? error.name : "unknown" }, "Jarvis streamed request failed");
        await tracker.finish("failed", { error: failure.message });
        send("error", { runId: run.id, status: failure.status, error: failure.message });
      }
    } finally {
      clearInterval(heartbeat);
      unregister();
      res.off("close", abortForClientDisconnect);
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}

export default createAssistantRouter();
