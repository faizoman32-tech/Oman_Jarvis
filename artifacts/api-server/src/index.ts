import { startReminderTimer } from "./services/reminders";
import 'dotenv/config';
import app from "./app";
import { logger } from "./lib/logger";
import { runService } from "./services/runs";
import { startTelegramFromEnv } from "./services/telegram";
import { backfillDocumentIntelligence, purgeExpiredDocuments } from "./services/documents/storage";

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

  // Document text is removed when its retention period ends: once at start, then hourly.
  const purgeDocuments = () => {
    purgeExpiredDocuments()
      .then((count) => {
        if (count > 0) logger.info({ count }, "Removed document text past its retention period");
      })
      .catch(() => logger.warn("Could not run the document retention check"));
  };
  purgeDocuments();
  setInterval(purgeDocuments, 60 * 60 * 1000).unref();

  // Documents saved before the current analysis existed are analysed once (and sealed if sensitive).
  backfillDocumentIntelligence()
    .then((result) => {
      if (result.analysed > 0 || result.skipped > 0) logger.info(result, "Analysed documents saved before the current document intelligence");
      if (result.skipped > 0) logger.warn({ skipped: result.skipped }, "Sensitive documents were left unanalysed: JARVIS_TOKEN_KEY is not set");
    })
    .catch(() => logger.warn("Could not analyse older documents"));

  // Telegram runs only when TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_USER_IDS are set.
  startTelegramFromEnv(logger);
  startReminderTimer(() => logger.warn("Could not process reminders"));
});
