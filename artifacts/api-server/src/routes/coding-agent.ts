import { Router } from "express";
import { createAIProvider } from "../services/ai/select-provider";
import { generateCodingPlan, applyCodingPlan, availableChecks, runCodingCheck, getCodingPlan, availableAppScripts, startCodingApp, stopCodingApp, codingAppStatus, hasCodingPackage, installCodingDependencies } from "../services/coding-agent";
import { ProviderError } from "../services/ai/provider";

const router = Router();
router.post("/workspace/agent/plan", async (req, res) => {
  const { goal, feedback = "" } = req.body ?? {};
  if (typeof goal !== "string" || typeof feedback !== "string") {
    res.status(400).json({ error: "A project goal is required." }); return;
  }
  try {
    res.json(await generateCodingPlan(goal, createAIProvider(), feedback));
  } catch (error) {
    const message = error instanceof ProviderError ? error.message :
      error instanceof Error && /^(Enter |The selected |The agent returned |Too many )/.test(error.message) ? error.message :
      "The agent could not produce a valid plan. Try a smaller goal or check the AI provider.";
    res.status(503).json({ error: message });
  }
});
router.post("/workspace/agent/apply", async (req, res) => {
  if (typeof req.body?.id !== "string") { res.status(400).json({ error: "Plan ID required." }); return; }
  try { res.json(await applyCodingPlan(req.body.id)); }
  catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "Could not apply changes." }); }
});
router.get("/workspace/agent/checks", async (_req, res) => {
  try { res.json({ checks: await availableChecks() }); }
  catch { res.status(400).json({ error: "Could not read project checks." }); }
});
router.post("/workspace/agent/check", async (req, res) => {
  if (typeof req.body?.check !== "string") { res.status(400).json({ error: "Check required." }); return; }
  try { res.json(await runCodingCheck(req.body.check)); }
  catch { res.status(400).json({ error: "That project check could not be run." }); }
});
router.get("/workspace/agent/plan/:id", (req, res) => {
  const plan = getCodingPlan(req.params.id);
  if (!plan) { res.status(404).json({ error: "Plan expired or unavailable." }); return; }
  res.json(plan);
});
router.get("/workspace/agent/app", async (_req, res) => {
  try { res.json({ scripts: await availableAppScripts(), hasPackage: await hasCodingPackage(), ...codingAppStatus() }); }
  catch { res.status(400).json({ error: "Could not read project scripts." }); }
});
router.post("/workspace/agent/app", async (req, res) => {
  try { res.json(await startCodingApp(req.body?.script)); }
  catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : "Could not start app." }); }
});
router.post("/workspace/agent/stop", async (_req, res) => {
  try { res.json(await stopCodingApp()); }
  catch { res.status(400).json({ error: "Could not stop app." }); }
});
router.post("/workspace/agent/install", async (_req, res) => {
  try { res.json(await installCodingDependencies()); }
  catch { res.status(400).json({ error: "Could not install project dependencies." }); }
});
export default router;
