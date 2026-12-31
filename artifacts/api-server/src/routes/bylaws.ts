import { Router } from "express";
import { MAX_BYLAWS_LENGTH, readBylaws, saveBylaws } from "../services/bylaws";

const router = Router();
router.get("/bylaws", async (_req, res) => {
  res.json({ text: await readBylaws() });
});
router.put("/bylaws", async (req, res) => {
  const text: unknown = req.body?.text;
  if (typeof text !== "string" || text.length > MAX_BYLAWS_LENGTH) {
    res.status(400).json({ error: "Bylaws must be text under 12000 characters." });
    return;
  }
  await saveBylaws(text);
  res.json({ text });
});
export default router;
