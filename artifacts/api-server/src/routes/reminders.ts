import { Router } from "express";
import { reminderStore } from "../services/reminders";
import { telegramStatus } from "../services/telegram";

const router = Router();
router.get("/reminders", async (_req, res) => {
  res.json({ reminders: await reminderStore.list(), telegram: telegramStatus().running });
});
router.post("/reminders", async (req, res) => {
  const { text, dueAt } = req.body ?? {};
  const time = typeof dueAt === "string" ? Date.parse(dueAt) : NaN;
  if (typeof text !== "string" || !text.trim() || text.length > 1000 ||
      !Number.isFinite(time) || time <= Date.now()) {
    res.status(400).json({ error: "Enter a message and a future date." });
    return;
  }
  res.status(201).json(await reminderStore.add(text.trim(), new Date(time).toISOString()));
});
router.delete("/reminders/:id", async (req, res) => {
  if (!await reminderStore.remove(req.params.id)) { res.status(404).json({ error: "Reminder not found." }); return; }
  res.status(204).end();
});
export default router;
