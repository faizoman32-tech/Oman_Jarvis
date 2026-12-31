import { Router, type IRouter, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { browserAutomationService, isValidBrowserSessionId, type BrowserTargetInput } from "../services/browser/service";
import { ToolHandlerError } from "../services/tools/types";

const openInput = z.object({ url: z.string().url().max(2048), engine: z.enum(["chrome", "edge", "firefox"]), mobile: z.boolean() }).strict();
const targetInput = z.object({ sessionId: z.string().uuid(), expectedUrl: z.string().url().max(2048), selector: z.string().min(1).max(300), label: z.string().min(1).max(120) }).strict();
const actionInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), target: targetInput }).strict(),
  z.object({ kind: z.literal("type"), target: targetInput.extend({ text: z.string().max(1000) }) }).strict(),
]);
type PendingAction = { owner: string; action: z.infer<typeof actionInput>; expiresAt: number };

function ownerOf(req: Request): string | undefined {
  return (req as AuthenticatedRequest).auth?.clientId;
}

export function createBrowserRouter(): IRouter {
  const router: IRouter = Router();
  const pending = new Map<string, PendingAction>();
  const failure = (res: Response, error: unknown) => {
    res.status(error instanceof ToolHandlerError ? 400 : 502).json({ error: error instanceof ToolHandlerError ? error.message : "The browser could not complete that action." });
  };
  router.get("/browser/sessions", async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) { res.status(401).json({ error: "Authentication required." }); return; }
    res.json(await browserAutomationService.list(owner));
  });
  router.post("/browser/sessions", async (req, res) => {
    const owner = ownerOf(req);
    const input = openInput.safeParse(req.body);
    if (!owner || !input.success) { res.status(400).json({ error: "Provide a URL, browser and viewport." }); return; }
    try { res.status(201).json(await browserAutomationService.open(owner, input.data)); } catch (error) { failure(res, error); }
  });
  router.get("/browser/sessions/:id/read", async (req, res) => {
    const owner = ownerOf(req);
    const id = req.params.id;
    if (!owner || typeof id !== "string" || !isValidBrowserSessionId(id)) { res.status(404).json({ error: "Browser session not found." }); return; }
    try { res.json(await browserAutomationService.read(owner, id)); } catch (error) { failure(res, error); }
  });
  router.post("/browser/sessions/:id/capture", async (req, res) => {
    const owner = ownerOf(req);
    const id = req.params.id;
    if (!owner || typeof id !== "string" || !isValidBrowserSessionId(id)) { res.status(404).json({ error: "Browser session not found." }); return; }
    try { res.json(await browserAutomationService.screenshot(owner, id)); } catch (error) { failure(res, error); }
  });
  router.delete("/browser/sessions/:id", async (req, res) => {
    const owner = ownerOf(req);
    const id = req.params.id;
    if (!owner || typeof id !== "string" || !isValidBrowserSessionId(id)) { res.status(404).json({ error: "Browser session not found." }); return; }
    try { res.json(await browserAutomationService.close(owner, id)); } catch (error) { failure(res, error); }
  });
  router.post("/browser/actions", (req, res) => {
    const owner = ownerOf(req);
    const input = actionInput.safeParse(req.body);
    if (!owner || !input.success) { res.status(400).json({ error: "Invalid browser action." }); return; }
    for (const [id, action] of pending) if (action.expiresAt <= Date.now()) pending.delete(id);
    const id = randomUUID();
    const expiresAt = Date.now() + 5 * 60_000;
    pending.set(id, { owner, action: input.data, expiresAt });
    res.status(201).json({ id, expiresAt, action: input.data });
  });
  router.post("/browser/actions/:id/:decision", async (req, res) => {
    const { id, decision } = req.params;
    const entry = typeof id === "string" ? pending.get(id) : undefined;
    if (!entry || entry.owner !== ownerOf(req) || entry.expiresAt <= Date.now() || (decision !== "approve" && decision !== "reject")) {
      res.status(409).json({ error: "This browser action is unavailable or expired." }); return;
    }
    pending.delete(id);
    if (decision === "reject") { res.json({ rejected: true }); return; }
    try {
      const result = entry.action.kind === "click"
        ? await browserAutomationService.click(entry.owner, entry.action.target as BrowserTargetInput)
        : await browserAutomationService.type(entry.owner, entry.action.target);
      res.json(result);
    } catch (error) { failure(res, error); }
  });
  router.get("/browser/sessions/:id/screenshot", (req: Request, res: Response): void => {
    const id = req.params.id;
    const owner = ownerOf(req);
    if (typeof id !== "string" || !isValidBrowserSessionId(id) || !owner) {
      res.status(404).json({ error: "Browser screenshot not found." });
      return;
    }
    const screenshot = browserAutomationService.screenshotFor(owner, id);
    if (!screenshot) {
      res.status(404).json({ error: "Browser screenshot not found. Capture a new screenshot first." });
      return;
    }
    res.status(200).type("png").set("Cache-Control", "private, no-store").send(screenshot);
  });
  return router;
}

export default createBrowserRouter();
