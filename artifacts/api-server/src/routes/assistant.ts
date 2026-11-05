import { Router, type IRouter } from "express";
import {
  SendAssistantMessageBody,
  SendAssistantMessageResponse,
} from "@workspace/api-zod";
import {
  AssistantApprovalRequiredError,
  AssistantServiceError,
  continueApprovedTool,
  runAssistant,
} from "../services/ai/assistant-service";
import { ProviderError, type AIProvider } from "../services/ai/provider";
import { createOpenRouterProvider } from "../services/ai/openrouter";
import {
  MAX_MESSAGE_LENGTH,
  sanitizeConversationHistory,
  sanitizeConversationText,
} from "../services/conversation/history";
import { createActivityLogger } from "../services/audit/activity";
import { createIntegrationRegistry } from "../services/integrations";
import { createPersistentMemoryStore } from "../services/memory";
import { createToolRegistry, type ToolRegistry } from "../services/tools";
import { createApprovalService, type ApprovalService } from "../services/approvals";
import { approvalRateLimiter } from "../middlewares/rate-limit";

export type AssistantRouterOptions = {
  toolRegistry?: ToolRegistry;
  approvals?: ApprovalService;
  createProvider?: () => AIProvider;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isLocalJarvisOrigin(req: { get(name: string): string | undefined }): boolean {
  const origin = req.get("origin");
  return origin === "http://localhost:5000" || origin === "http://127.0.0.1:5000";
}

function getRouteId(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function createAssistantRouter(options: AssistantRouterOptions = {}): IRouter {
  const router: IRouter = Router();
  const toolRegistry = options.toolRegistry ?? createToolRegistry();
  const integrationRegistry = createIntegrationRegistry();
  const approvals = options.approvals ?? createApprovalService();
  const createProvider = options.createProvider ?? createOpenRouterProvider;

  router.post("/approvals/:id/approve", approvalRateLimiter.middleware(), async (req, res): Promise<void> => {
    if (!isLocalJarvisOrigin(req)) {
      res.status(403).json({ error: "Approval is available only from the local Jarvis app." });
      return;
    }
    const approvalId = getRouteId(req.params.id);
    if (!approvalId) {
      res.status(400).json({ error: "Approval id is required." });
      return;
    }
    try {
      const approval = await approvals.claim(approvalId);
      if (!isRecord(approval.continuation)) {
        throw new AssistantServiceError("tool_execution", 502, "Approval continuation is invalid.");
      }
      const activity = createActivityLogger({
        info: (metadata, messageText) => req.log.info(metadata, messageText),
        warn: (metadata, messageText) => req.log.warn(metadata, messageText),
      });
      activity.record("approval_approved", { traceId: approval.traceId });
      const completed = await continueApprovedTool({
        provider: createProvider(),
        toolRegistry,
        memory: createPersistentMemoryStore(),
        activity,
        traceId: approval.traceId,
        toolName: approval.toolName,
        validatedInput: approval.validatedInput,
        continuation: approval.continuation,
      });
      await approvals.complete(approval.id, "executed", completed.result);
      activity.record("approval_executed", { traceId: approval.traceId });
      res.json({ reply: completed.reply, approvalId: approval.id, status: "executed" });
    } catch (error) {
      const status = error instanceof AssistantServiceError ? error.status : 409;
      res.status(status).json({ error: error instanceof Error ? error.message : "Approval could not be completed." });
    }
  });

  router.post("/approvals/:id/reject", approvalRateLimiter.middleware(), async (req, res): Promise<void> => {
    if (!isLocalJarvisOrigin(req)) {
      res.status(403).json({ error: "Approval is available only from the local Jarvis app." });
      return;
    }
    const approvalId = getRouteId(req.params.id);
    if (!approvalId) {
      res.status(400).json({ error: "Approval id is required." });
      return;
    }
    try {
      const status = await approvals.reject(approvalId);
      res.json({ approvalId, status });
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : "Approval could not be rejected." });
    }
  });

  router.post("/chat", async (req, res): Promise<void> => {
  const parsed = SendAssistantMessageBody.safeParse(req.body);
  if (!parsed.success) {
    req.log.warn(
      { errors: parsed.error.flatten() },
      "Invalid assistant message",
    );
    res.status(400).json({ error: "Please send a valid message." });
    return;
  }

  const message = sanitizeConversationText(parsed.data.message);
  const history = sanitizeConversationHistory(parsed.data.history ?? []);

  if (
    !message ||
    message.length > MAX_MESSAGE_LENGTH ||
    (parsed.data.history ?? []).some(
      (item) =>
        sanitizeConversationText(item.content).length > MAX_MESSAGE_LENGTH,
    )
  ) {
    res
      .status(400)
      .json({ error: "Please send a non-empty message under 4000 characters." });
    return;
  }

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
      message,
      history,
      provider: createProvider(),
      toolRegistry,
      memory: createPersistentMemoryStore(),
      integrations: integrationRegistry,
      activity,
      approvals,
      signal: controller.signal,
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
      res.status(error.status).json({
        approval: {
          id: error.approval.id,
          toolName: error.approval.toolName,
          title: error.approval.preview.title,
          summary: error.approval.preview.summary,
          expiresAt: error.approval.expiresAt.toISOString(),
        },
      });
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

  return router;
}

export default createAssistantRouter();
