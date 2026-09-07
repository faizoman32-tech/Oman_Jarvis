import { Router, type IRouter } from "express";
import {
  SendAssistantMessageBody,
  SendAssistantMessageResponse,
} from "@workspace/api-zod";
import {
  DeepSeekError,
  requestDeepSeekReply,
  type AssistantProviderMessage,
} from "../services/deepseek";

const router: IRouter = Router();
const MAX_MESSAGE_LENGTH = 4000;

const SYSTEM_PROMPT = [
  "You are Jarvis, Faiz's personal assistant.",
  "Be helpful, smart, practical, concise, and business-focused.",
  "Faiz runs or supports a typing centre. Prioritize useful help with typing, document formatting, applications, forms, customer messages, Malayalam/English translation, office workflows, checklists, and small business decisions.",
  "Reply in the language the user primarily uses. If they mix Malayalam and English, naturally mix both.",
  "You may use short headings and bullets when useful. Do not pretend to have completed actions you cannot perform.",
  "When a request is unclear, ask one focused follow-up question.",
].join(" ");

function sanitizeText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();
}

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

  const message = sanitizeText(parsed.data.message);
  const history = (parsed.data.history ?? [])
    .map((item) => ({
      role: item.role,
      content: sanitizeText(item.content),
    }))
    .filter((item) => item.content.length > 0);

  if (
    !message ||
    message.length > MAX_MESSAGE_LENGTH ||
    history.some((item) => item.content.length > MAX_MESSAGE_LENGTH)
  ) {
    res.status(400).json({ error: "Please send a non-empty message under 4000 characters." });
    return;
  }

  const messages: AssistantProviderMessage[] = [
    { role: "system" as const, content: SYSTEM_PROMPT },
    ...history.map((item) => ({
      role: item.role,
      content: item.content,
    })),
    { role: "user" as const, content: message },
  ];

  try {
    const reply = await requestDeepSeekReply(
      messages,
      process.env.DEEPSEEK_API_KEY,
    );
    res.json(SendAssistantMessageResponse.parse({ reply }));
  } catch (error) {
    const failure =
      error instanceof DeepSeekError
        ? error
        : new DeepSeekError(
            "network",
            502,
            "Jarvis could not reach DeepSeek. Please try again.",
          );

    req.log.warn(
      { status: failure.status, kind: failure.kind },
      "DeepSeek request failed",
    );
    res.status(failure.status).json({ error: failure.message });
  }
});

export default router;
