import { telegramStatus } from "./telegram";

const POLL_STALE_MS = 90_000;

export type TelegramAvailability = "not_configured" | "starting" | "available" | "delayed" | "stopped" | "error";

export function getAvailability(now = Date.now()) {
  const telegram = telegramStatus();
  let state: TelegramAvailability = "not_configured";
  if (telegram.configured) {
    if (telegram.lastError) state = "error";
    else if (!telegram.running) state = "stopped";
    else if (!telegram.lastPollAt) state = "starting";
    else {
      const lastPoll = Date.parse(telegram.lastPollAt);
      state = Number.isFinite(lastPoll) && now - lastPoll <= POLL_STALE_MS ? "available" : "delayed";
    }
  }
  return {
    checkedAt: new Date(now).toISOString(),
    apiUptimeSeconds: Math.floor(process.uptime()),
    telegram: {
      state,
      lastPollAt: telegram.configured ? telegram.lastPollAt : null,
      startedAt: telegram.configured ? telegram.startedAt : null,
      message: telegram.configured ? telegram.lastError : telegram.reason,
    },
  };
}
