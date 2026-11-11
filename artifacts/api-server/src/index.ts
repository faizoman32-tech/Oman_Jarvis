import 'dotenv/config';
import app from "./app";
import { logger } from "./lib/logger";
import { runService } from "./services/runs";
import { startTelegramFromEnv } from "./services/telegram";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  // Tasks that were running when the previous server process stopped can never
  // finish; mark them failed so the app does not show them as still in progress.
  runService.failInterrupted()
    .then((count) => {
      if (count > 0) logger.info({ count }, "Marked interrupted tasks as failed");
    })
    .catch(() => logger.warn("Could not check for interrupted tasks"));

  // Telegram runs only when TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_USER_IDS are set.
  startTelegramFromEnv(logger);
});
