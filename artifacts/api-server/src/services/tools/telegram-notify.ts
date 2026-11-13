import { getOwnerNotifier } from "../integrations";
import { isLocalOwnerClient } from "../memory";
import { ToolHandlerError, type AssistantTool } from "./types";

/**
 * send_telegram_notification - Phase 8 integration 1.
 *
 * Risk: category 1. It only messages the owner's own allowlisted Telegram chats
 * (TELEGRAM_ALLOWED_USER_IDS); the model cannot choose a recipient. Runs without
 * approval, is limited per minute, and is never retried, so a notification is
 * never sent twice.
 */

type NotifyInput = { message: string };

export const MAX_NOTIFICATION_LENGTH = 3500;
export const NOTIFICATIONS_PER_MINUTE = 10;
const NOTIFY_TIMEOUT_MS = 20_000;

let recent: number[] = [];

/** Clears the per-minute limit. Tests only. */
export function resetTelegramNotifyLimit(): void {
  recent = [];
}

export function isTelegramNotifyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN?.trim() && env.TELEGRAM_ALLOWED_USER_IDS?.trim());
}

function parseNotifyInput(input: unknown): NotifyInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Expected notification arguments as an object.");
  }
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) throw new Error("Arguments must be a plain object.");
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => key !== "message")) throw new Error("Unsupported field.");
  if (typeof value.message !== "string") throw new Error("message must be a string.");
  const message = value.message.trim();
  if (!message || message.length > MAX_NOTIFICATION_LENGTH) {
    throw new Error(`message must be 1-${MAX_NOTIFICATION_LENGTH} characters.`);
  }
  return { message };
}

export const telegramNotifyTool: AssistantTool<NotifyInput, { delivered: number; failed: number; sentAtUtc: string; verified: true }> = {
  name: "send_telegram_notification",
  description:
    "Send a short notification to the owner's own Telegram chat (for example when a task finishes, or a summary they asked to receive on Telegram). " +
    "Only the owner receives it; you cannot choose a recipient. Do not use it for replies in an ongoing Telegram chat - those are sent automatically.",
  inputSchema: {
    description: "The notification text.",
    jsonSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: `Plain-text notification, at most ${MAX_NOTIFICATION_LENGTH} characters.` },
      },
      required: ["message"],
      additionalProperties: false,
    },
    parse: parseNotifyInput,
  },
  permission: "safe",
  timeoutMs: NOTIFY_TIMEOUT_MS,
  async execute(input, context) {
    if (!isLocalOwnerClient(context.scope?.clientOwnerKey)) {
      throw new ToolHandlerError("permission_denied", "Only the owner can send Telegram notifications.");
    }
    const notify = getOwnerNotifier();
    if (!notify) {
      throw new ToolHandlerError("execution_failed", "Telegram is not connected, so the notification was not sent.");
    }
    const now = Date.now();
    recent = recent.filter((time) => now - time < 60_000);
    if (recent.length >= NOTIFICATIONS_PER_MINUTE) {
      throw new ToolHandlerError("execution_failed", "Too many Telegram notifications in the last minute; this one was not sent.");
    }
    recent.push(now);

    const result = await notify(`Jarvis notification:\n${input.message}`);
    // Telegram returning message ids for every recipient is the verification.
    if (result.delivered === 0) {
      throw new ToolHandlerError("execution_failed", `The Telegram notification was not delivered${result.error ? `: ${result.error}` : "."}`);
    }
    if (result.failed > 0) {
      throw new ToolHandlerError(
        "execution_failed",
        `The notification reached ${result.delivered} of ${result.delivered + result.failed} Telegram chats${result.error ? ` (${result.error})` : ""}.`,
      );
    }
    return { delivered: result.delivered, failed: 0, sentAtUtc: new Date(now).toISOString(), verified: true };
  },
};
