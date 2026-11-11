import { Router, type IRouter } from "express";
import { telegramStatus } from "../services/telegram";

const router: IRouter = Router();

/** Connection state of the Telegram bot. Never includes the token or message text. */
router.get("/integrations/telegram", (_req, res) => {
  res.json(telegramStatus());
});

export default router;
