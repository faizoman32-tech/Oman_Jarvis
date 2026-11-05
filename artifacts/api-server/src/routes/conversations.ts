import { Router, type IRouter } from "express";
import {
  createConversationHandler,
  getConversationsHandler,
  getConversationHandler,
  addMessageHandler,
  deleteConversationHandler,
} from "../services/conversations";

const router: IRouter = Router();

router.post("/", createConversationHandler);
router.get("/", getConversationsHandler);
router.get("/:id", getConversationHandler);
router.post("/:id/messages", addMessageHandler);
router.delete("/:id", deleteConversationHandler);

export default router;
