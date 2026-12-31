import { createAIProvider } from "../services/ai/select-provider";
import { readBylaws } from "../services/bylaws";
import { Router } from "express";
import { listFiles, readProjectFile, saveProjectFile, runProjectCommand } from "../services/workspace";

const router = Router();
router.get("/workspace/files", async (_req, res) => res.json({ files: await listFiles() }));
router.get("/workspace/file", async (req, res) => {
  if (typeof req.query.name !== "string") { res.status(400).json({ error: "File name required." }); return; }
  try { res.json({ text: await readProjectFile(req.query.name) }); }
  catch { res.status(400).json({ error: "Could not open file." }); }
});
router.put("/workspace/file", async (req, res) => {
  const { name, text } = req.body ?? {};
  if (typeof name !== "string" || typeof text !== "string") { res.status(400).json({ error: "Name and text required." }); return; }
  try { await saveProjectFile(name, text); res.json({ saved: true }); }
  catch { res.status(400).json({ error: "Could not save file." }); }
});
router.post("/workspace/command", async (req, res) => {
  if (typeof req.body?.command !== "string") { res.status(400).json({ error: "Command required." }); return; }
  try { res.json(await runProjectCommand(req.body.command)); }
  catch { res.status(400).json({ error: "Could not run command." }); }
});
router.post("/workspace/propose", async (req, res) => {
  const { instruction, text, name } = req.body ?? {};
  if (typeof instruction !== "string" || !instruction.trim() || instruction.length > 4000 ||
      typeof text !== "string" || text.length > 80000 || typeof name !== "string" || name.length > 300) {
    res.status(400).json({ error: "Invalid proposal request." }); return;
  }
  try {
    const bylaws = await readBylaws();
    const result = await createAIProvider().complete([
      { role: "system", content: "You are Jarvis helping edit a project file. Return only a JSON object with string fields explanation and text containing the full proposed file. Do not execute anything. Respect applicable safety limits. Active user Bylaws: " + bylaws },
      { role: "user", content: JSON.stringify({ name, instruction, text }) },
    ], [], undefined, { toolChoice: "none" });
    const raw = (result.content ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const proposal: unknown = JSON.parse(raw);
    if (!proposal || typeof proposal !== "object" || !("text" in proposal) || typeof proposal.text !== "string" ||
        proposal.text.length > 80000 || !("explanation" in proposal) || typeof proposal.explanation !== "string") throw new Error();
    res.json({ text: proposal.text, explanation: proposal.explanation.slice(0, 4000) });
  } catch { res.status(503).json({ error: "Jarvis could not generate a proposal. Check the AI provider and try again." }); }
});
export default router;

