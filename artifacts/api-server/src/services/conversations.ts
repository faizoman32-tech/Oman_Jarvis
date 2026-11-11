import { Request, Response } from "express";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { conversationsTable, messagesTable } from "@workspace/db";
import type { AuthenticatedRequest } from "../middlewares/auth";

export type CreateConversationInput = {
  title?: string;
};

export type ConversationResponse = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

export type MessageResponse = {
  id: string;
  role: string;
  content: string;
  createdAt: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TITLE_LENGTH = 120;
// Matches the chat input limit for user messages; assistant replies may be longer.
const MAX_MESSAGE_LENGTH: Record<"user" | "assistant", number> = { user: 4000, assistant: 32_000 };

// Returns only well-formed conversation ids, so malformed ids get a 400 instead
// of reaching the database as an invalid uuid.
function getRouteParam(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && UUID_PATTERN.test(value) ? value : undefined;
}

function getOwnerKey(req: Request, res: Response): string | undefined {
  const ownerKey = (req as AuthenticatedRequest).auth?.clientId;
  if (ownerKey) return ownerKey;
  res.status(401).json({ error: "Authentication required" });
  return undefined;
}

export async function createConversationHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const ownerKey = getOwnerKey(req, res);
  if (!ownerKey) return;
  const { title } = req.body ?? {};
  if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE_LENGTH)) {
    res.status(400).json({ error: `Title must be a non-empty string of at most ${MAX_TITLE_LENGTH} characters` });
    return;
  }
  const [conversation] = await db.insert(conversationsTable).values({
    ownerKey,
    title: title?.trim() ?? "New Conversation",
  }).returning();

  res.json({
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
  });
}

export async function getConversationsHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const ownerKey = getOwnerKey(req, res);
  if (!ownerKey) return;
  const conversations = await db.select()
    .from(conversationsTable)
    .where(eq(conversationsTable.ownerKey, ownerKey))
    .orderBy(desc(conversationsTable.updatedAt));
  res.json(
    conversations.map((c) => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    })),
  );
}

export async function getConversationHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const ownerKey = getOwnerKey(req, res);
  if (!ownerKey) return;
  const id = getRouteParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: "A valid conversation id is required" });
    return;
  }

  const conversation = await db.select()
    .from(conversationsTable)
    .where(and(eq(conversationsTable.id, id), eq(conversationsTable.ownerKey, ownerKey)));

  if (conversation.length === 0) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }

  const rows = await db.select()
    .from(messagesTable)
    .where(eq(messagesTable.conversationId, id))
    .orderBy(asc(messagesTable.createdAt));

  res.json({
    conversation: {
      id: conversation[0].id,
      title: conversation[0].title,
      createdAt: conversation[0].createdAt.toISOString(),
      updatedAt: conversation[0].updatedAt.toISOString(),
    },
    messages: rows.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      createdAt: m.createdAt.toISOString(),
    })),
  });
}

export async function addMessageHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const ownerKey = getOwnerKey(req, res);
  if (!ownerKey) return;
  const conversationId = getRouteParam(req.params.id);
  const { role, content } = req.body ?? {};

  if (!conversationId) {
    res.status(400).json({ error: "A valid conversation id is required" });
    return;
  }

  if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) {
    res.status(400).json({ error: "A user or assistant message is required" });
    return;
  }

  const maxLength = role === "user" ? MAX_MESSAGE_LENGTH.user : MAX_MESSAGE_LENGTH.assistant;
  if (content.length > maxLength) {
    res.status(400).json({ error: `Message must be at most ${maxLength} characters` });
    return;
  }

  const conversation = await db.select({ id: conversationsTable.id })
    .from(conversationsTable)
    .where(and(
      eq(conversationsTable.id, conversationId),
      eq(conversationsTable.ownerKey, ownerKey),
    ));
  if (conversation.length === 0) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }

  const [message] = await db.insert(messagesTable).values({
    conversationId,
    role,
    content: content.trim(),
  }).returning();

  // Update conversation's updatedAt
  await db.update(conversationsTable).set({ updatedAt: new Date() }).where(eq(conversationsTable.id, conversationId));

  res.json({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
  });
}

export async function deleteConversationHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const ownerKey = getOwnerKey(req, res);
  if (!ownerKey) return;
  const conversationId = getRouteParam(req.params.id);
  if (!conversationId) {
    res.status(400).json({ error: "A valid conversation id is required" });
    return;
  }

  const deleted = await db.transaction(async (tx) => {
    const rows = await tx.delete(conversationsTable)
      .where(and(
        eq(conversationsTable.id, conversationId),
        eq(conversationsTable.ownerKey, ownerKey),
      ))
      .returning({ id: conversationsTable.id });
    return rows.length > 0;
  });

  if (!deleted) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }

  res.status(204).end();
}

/** Messages taken from storage per request: enough for continuity, bounded in size. */
export const HISTORY_MESSAGE_LIMIT = 20;
const HISTORY_MESSAGE_CHARS = 4000;

/**
 * Loads the recent history of a conversation the requester owns, oldest first.
 * The message being sent now (already saved by the app) is not repeated.
 * Returns found: false when the conversation does not exist for this owner.
 */
export async function loadConversationHistory(
  ownerKey: string,
  conversationId: string,
  currentMessage: string,
): Promise<{ found: boolean; history: Array<{ role: "user" | "assistant"; content: string }> }> {
  const [conversation] = await db.select({ id: conversationsTable.id }).from(conversationsTable)
    .where(and(eq(conversationsTable.id, conversationId), eq(conversationsTable.ownerKey, ownerKey)));
  if (!conversation) return { found: false, history: [] };

  const rows = await db.select({ role: messagesTable.role, content: messagesTable.content })
    .from(messagesTable)
    .where(eq(messagesTable.conversationId, conversationId))
    .orderBy(desc(messagesTable.createdAt))
    .limit(HISTORY_MESSAGE_LIMIT + 1);
  const ordered = rows.reverse();
  const last = ordered.at(-1);
  if (last?.role === "user" && last.content.trim() === currentMessage.trim()) ordered.pop();

  return {
    found: true,
    history: ordered
      .filter((row): row is { role: "user" | "assistant"; content: string } => row.role === "user" || row.role === "assistant")
      .slice(-HISTORY_MESSAGE_LIMIT)
      .map((row) => ({ role: row.role, content: row.content.slice(0, HISTORY_MESSAGE_CHARS) })),
  };
}
