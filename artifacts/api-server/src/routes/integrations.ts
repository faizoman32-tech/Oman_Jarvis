import { Router, type IRouter, type Request } from "express";
import { desc, eq } from "drizzle-orm";
import { db, operationLogTable } from "@workspace/db";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { googleConfigFromEnv, googleService, unconfiguredGoogleView, GoogleError } from "../services/google";
import { getOwnerNotifier } from "../services/integrations";
import { memoryOwnerKeyFor } from "../services/memory";
import { telegramStatus } from "../services/telegram";
import { createToolRegistry } from "../services/tools";
import { logger } from "../lib/logger";
import { getAvailability } from "../services/availability";

function ownerKeyOf(req: Request): string {
  return memoryOwnerKeyFor((req as AuthenticatedRequest).auth?.clientId);
}

async function googleStatus(ownerKey: string) {
  const service = googleService();
  if (!service) {
    const config = googleConfigFromEnv();
    return unconfiguredGoogleView(config.enabled ? "Google is not configured." : config.reason);
  }
  return service.status(ownerKey);
}

const router: IRouter = Router();

router.get("/availability", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(getAvailability());
});

/** Connection state of the Telegram bot. Never includes the token or message text. */
router.get("/integrations/telegram", (_req, res) => {
  res.json(telegramStatus());
});

/** All integrations at once, for the Tools & Integrations panel. Never includes tokens. */
router.get("/integrations", async (req, res) => {
  res.json({ telegram: telegramStatus(), google: await googleStatus(ownerKeyOf(req)) });
});

router.get("/integrations/google", async (req, res) => {
  res.json(await googleStatus(ownerKeyOf(req)));
});

/** Sends the browser to Google's consent page for the signed-in owner. */
router.get("/integrations/google/connect", (req, res) => {
  const service = googleService();
  if (!service) {
    const config = googleConfigFromEnv();
    res.status(503).json({ error: config.enabled ? "Google is not configured." : config.reason });
    return;
  }
  res.redirect(302, service.startConnect(ownerKeyOf(req)));
});

router.post("/integrations/google/disconnect", async (req, res) => {
  const service = googleService();
  if (!service) {
    res.status(503).json({ error: "Google is not configured." });
    return;
  }
  res.json(await service.disconnect(ownerKeyOf(req)));
});

/** The tools Jarvis can use right now, with their risk level. */
router.get("/tools", (_req, res) => {
  res.json(createToolRegistry().getRegisteredDefinitions().map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    permission: tool.permission,
    risk: tool.permission === "safe" ? "read_or_low_risk" : tool.permission === "confirmation_required" ? "needs_approval" : "blocked",
  })));
});

/** Recent Gmail/Sheets operations with their verified results (newest first). */
router.get("/integrations/operations", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
  const rows = await db.select().from(operationLogTable)
    .where(eq(operationLogTable.ownerKey, ownerKeyOf(req)))
    .orderBy(desc(operationLogTable.createdAt))
    .limit(limit);
  res.json(rows.map((row) => ({
    id: row.id, service: row.service, tool: row.tool, target: row.target, status: row.status,
    verified: row.verified, summary: row.summary, createdAt: row.createdAt.toISOString(),
  })));
});

export default router;

function page(title: string, message: string): string {
  const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title)}</title>`
    + `<style>body{font-family:system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 16px;color:#222}h1{font-size:1.4rem}</style></head>`
    + `<body><h1>${escape(title)}</h1><p>${escape(message)}</p><p><a href="http://localhost:5000/">Back to Jarvis</a></p></body></html>`;
}

/**
 * Google returns here after consent. Public (the browser arrives from Google, not
 * from the Jarvis app), so it is protected by the one-time state and PKCE instead.
 */
export const googleCallbackRouter: IRouter = Router();

googleCallbackRouter.get("/integrations/google/callback", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const service = googleService();
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const code = typeof req.query.code === "string" ? req.query.code : "";
  if (!service) {
    res.status(503).type("html").send(page("Google is not set up", "Add the Google settings to the Jarvis server first."));
    return;
  }
  if (typeof req.query.error === "string") {
    res.status(400).type("html").send(page("Google was not connected", req.query.error === "access_denied" ? "You cancelled on Google's page. Nothing was connected." : `Google reported: ${req.query.error.slice(0, 80)}.`));
    return;
  }
  if (!state || !code) {
    res.status(400).type("html").send(page("Google was not connected", "The link from Google was incomplete. Start again from Jarvis."));
    return;
  }
  try {
    const result = await service.finishConnect(state, code);
    logger.info({ provider: "google" }, "Google connected");
    await getOwnerNotifier()?.(`Jarvis notification:\nGoogle is connected (${result.accountEmail}). Gmail and Sheets tools are ready.`).catch(() => undefined);
    res.type("html").send(page("Google connected", `Jarvis can now use Gmail and Google Sheets for ${result.accountEmail}. You can close this tab.`));
  } catch (error) {
    const message = error instanceof GoogleError ? error.message : "Something went wrong while connecting Google.";
    logger.warn({ provider: "google", kind: error instanceof GoogleError ? error.kind : "unknown" }, "Google connect failed");
    res.status(400).type("html").send(page("Google was not connected", message));
  }
});
