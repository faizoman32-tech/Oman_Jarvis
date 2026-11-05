import { Router, type IRouter, type Request, type Response } from "express";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { RunNotFoundError, RunStateError, runService, type RunService } from "../services/runs";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && UUID_PATTERN.test(value) ? value : undefined;
}

function ownerOf(req: Request): string {
  return (req as AuthenticatedRequest).auth?.clientId ?? "anonymous";
}

export function createRunsRouter(runs: RunService = runService): IRouter {
  const router: IRouter = Router();

  const unavailable = (req: Request, res: Response, error: unknown) => {
    req.log.warn({ errorName: error instanceof Error ? error.name : "unknown" }, "Run storage failed");
    res.status(503).json({ error: "Task status is temporarily unavailable. Please try again." });
  };

  router.get("/runs", async (req, res): Promise<void> => {
    const conversationId = uuidOrUndefined(req.query.conversationId);
    if (!conversationId) {
      res.status(400).json({ error: "A valid conversation id is required." });
      return;
    }
    try {
      res.json(await runs.listForConversation(ownerOf(req), conversationId));
    } catch (error) {
      unavailable(req, res, error);
    }
  });

  router.get("/runs/:id", async (req, res): Promise<void> => {
    const runId = uuidOrUndefined(req.params.id);
    if (!runId) {
      res.status(400).json({ error: "A valid task id is required." });
      return;
    }
    try {
      res.json(await runs.get(runId, ownerOf(req)));
    } catch (error) {
      if (error instanceof RunNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      unavailable(req, res, error);
    }
  });

  router.post("/runs/:id/cancel", async (req, res): Promise<void> => {
    const runId = uuidOrUndefined(req.params.id);
    if (!runId) {
      res.status(400).json({ error: "A valid task id is required." });
      return;
    }
    try {
      res.json(await runs.cancel(runId, ownerOf(req)));
    } catch (error) {
      if (error instanceof RunNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof RunStateError) {
        res.status(409).json({ error: error.message });
        return;
      }
      unavailable(req, res, error);
    }
  });

  return router;
}

export default createRunsRouter();
