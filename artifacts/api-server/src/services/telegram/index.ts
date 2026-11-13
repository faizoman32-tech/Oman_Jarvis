import type { Logger } from "pino";
import { createAIProvider } from "../ai/select-provider";
import { createApprovalService } from "../approvals";
import { setIntegrationConnected, setOwnerNotifier } from "../integrations";
import { runService } from "../runs";
import { createToolRegistry } from "../tools";
import { TelegramBot, telegramConfigFromEnv, type TelegramStatus } from "./bot";
import { TelegramClient } from "./client";

/** The Jarvis client Telegram users act as: the local owner, so memory is shared with the web app. */
export const TELEGRAM_OWNER_CLIENT_ID = "jarvis-local";

let bot: TelegramBot | undefined;
let disabledReason = "Not started.";

export type TelegramStatusView = TelegramStatus | { configured: false; running: false; reason: string };

export function telegramStatus(): TelegramStatusView {
  return bot ? bot.status() : { configured: false, running: false, reason: disabledReason };
}

/** Starts the bot when TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_USER_IDS are set. Never logs the token. */
export function startTelegramFromEnv(logger: Pick<Logger, "info" | "warn">): void {
  const config = telegramConfigFromEnv();
  if (!config.enabled) {
    disabledReason = config.reason;
    if (process.env.TELEGRAM_BOT_TOKEN?.trim()) logger.warn({ reason: config.reason }, "Telegram bot not started");
    return;
  }
  let client: TelegramClient;
  try {
    client = new TelegramClient(config.token, config.apiBase);
  } catch (error) {
    disabledReason = error instanceof Error ? error.message : "Invalid Telegram configuration.";
    logger.warn({ reason: disabledReason }, "Telegram bot not started");
    return;
  }
  bot = new TelegramBot({
    client,
    allowedUserIds: config.allowedUserIds,
    ownerClientId: TELEGRAM_OWNER_CLIENT_ID,
    toolRegistry: createToolRegistry(),
    approvals: createApprovalService(),
    runs: runService,
    createProvider: () => createAIProvider(),
    log: {
      info: (meta, message) => logger.info(meta, message),
      warn: (meta, message) => logger.warn(meta, message),
    },
  });
  bot.start();
  const running = bot;
  setOwnerNotifier((text) => running.notifyOwners(text));
  setIntegrationConnected("telegram", true);
}

export async function stopTelegram(): Promise<void> {
  setOwnerNotifier(undefined);
  await bot?.stop();
  setIntegrationConnected("telegram", false);
}
