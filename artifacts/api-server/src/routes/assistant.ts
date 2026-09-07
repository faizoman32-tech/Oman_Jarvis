import { Router, type IRouter } from "express";
import {
  SendAssistantMessageBody,
  SendAssistantMessageResponse,
} from "@workspace/api-zod";
import {
  AssistantServiceError,
  runAssistant,
} from "../services/ai/assistant-service";
import { ProviderError } from "../services/ai/provider";
import { createOpenRouterProvider } from "../services/ai/openrouter";
import {
  MAX_MESSAGE_LENGTH,
  sanitizeConversationHistory,
  sanitizeConversationText,
} from "../services/conversation/history";
import { createActivityLogger } from "../services/audit/activity";
import { createIntegrationRegistry } from "../services/integrations";
import { createRequestMemoryStore } from "../services/memory";
import { createToolRegistry } from "../services/tools";

const router: IRouter = Router();
const toolRegistry = createToolRegistry();
const integrationRegistry = createIntegrationRegistry();

router.post("/assistant/chat", async (req, res): Promise<void> => {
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
      provider: createOpenRouterProvider(),
      toolRegistry,
      memory: createRequestMemoryStore(),
      integrations: integrationRegistry,
      activity,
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

export default router;