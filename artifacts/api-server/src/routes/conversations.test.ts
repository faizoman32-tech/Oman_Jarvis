import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import pino from "pino";
import { eq } from "drizzle-orm";
import { createApp } from "../app";
import { registerApiKey, revokeApiKey } from "../middlewares/auth";
import { db, messagesTable } from "@workspace/db";

type Conversation = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

type ConversationDetail = {
  conversation: Conversation;
  messages: Array<{ id: string; role: string; content: string; createdAt: string }>;
};

async function startServer(): Promise<{ server: Server; baseUrl: string }> {
  const server = createApp(pino({ enabled: false })).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function json<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

describe("conversation API", () => {
  let server: Server | undefined;
  let ownerKey: string | undefined;
  let otherOwnerKey: string | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
      server = undefined;
    }
    if (ownerKey) revokeApiKey(ownerKey);
    if (otherOwnerKey) revokeApiKey(otherOwnerKey);
    ownerKey = undefined;
    otherOwnerKey = undefined;
  });

  it("creates, lists, loads, isolates, and deletes conversations with their messages", async () => {
    const started = await startServer();
    server = started.server;
    ownerKey = `jarvis_conversation_test_${randomUUID()}`;
    otherOwnerKey = `jarvis_conversation_other_${randomUUID()}`;
    registerApiKey(ownerKey, `conversation-owner-${randomUUID()}`, ["chat"]);
    registerApiKey(otherOwnerKey, `conversation-other-${randomUUID()}`, ["chat"]);

    const request = (path: string, init: RequestInit = {}, key = ownerKey!) =>
      fetch(`${started.baseUrl}/api${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": key,
          ...(init.headers ?? {}),
        },
      });

    const createdOneResponse = await request("/conversations", {
      method: "POST",
      body: JSON.stringify({ title: "Conversation one" }),
    });
    assert.equal(createdOneResponse.status, 200);
    const conversationOne = await json<Conversation>(createdOneResponse);

    const createdTwoResponse = await request("/conversations", {
      method: "POST",
      body: JSON.stringify({ title: "Conversation two" }),
    });
    assert.equal(createdTwoResponse.status, 200);
    const conversationTwo = await json<Conversation>(createdTwoResponse);

    for (const [conversationId, content] of [
      [conversationOne.id, "Message for one"],
      [conversationTwo.id, "Message for two"],
    ]) {
      const response = await request(`/conversations/${conversationId}/messages`, {
        method: "POST",
        body: JSON.stringify({ role: "user", content }),
      });
      assert.equal(response.status, 200);
    }

    const listResponse = await request("/conversations");
    assert.equal(listResponse.status, 200);
    const listed = await json<Conversation[]>(listResponse);
    assert(listed.some((conversation) => conversation.id === conversationOne.id));
    assert(listed.some((conversation) => conversation.id === conversationTwo.id));

    const detailResponse = await request(`/conversations/${conversationOne.id}`);
    assert.equal(detailResponse.status, 200);
    const detail = await json<ConversationDetail>(detailResponse);
    assert.deepEqual(detail.messages.map((message) => message.content), ["Message for one"]);

    const isolatedResponse = await request(`/conversations/${conversationOne.id}`, {}, otherOwnerKey);
    assert.equal(isolatedResponse.status, 404);
    const invalidIdResponse = await request(`/conversations/${randomUUID()}`);
    assert.equal(invalidIdResponse.status, 404);

    const deleteResponse = await request(`/conversations/${conversationOne.id}`, { method: "DELETE" });
    assert.equal(deleteResponse.status, 204);
    const deletedDetailResponse = await request(`/conversations/${conversationOne.id}`);
    assert.equal(deletedDetailResponse.status, 404);
    const orphanedMessages = await db.select()
      .from(messagesTable)
      .where(eq(messagesTable.conversationId, conversationOne.id));
    assert.equal(orphanedMessages.length, 0);

    const cleanupResponse = await request(`/conversations/${conversationTwo.id}`, { method: "DELETE" });
    assert.equal(cleanupResponse.status, 204);
  });

  it("rejects malformed ids, invalid titles and oversized messages", async () => {
    const started = await startServer();
    server = started.server;
    ownerKey = `jarvis_conversation_test_${randomUUID()}`;
    registerApiKey(ownerKey, `conversation-validation-${randomUUID()}`, ["chat"]);

    const request = (path: string, init: RequestInit = {}) =>
      fetch(`${started.baseUrl}/api${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", "X-API-Key": ownerKey!, ...(init.headers ?? {}) },
      });
    const post = (path: string, body: unknown) => request(path, { method: "POST", body: JSON.stringify(body) });

    for (const path of ["/conversations/not-a-uuid", "/conversations/1%20or%201=1"]) {
      assert.equal((await request(path)).status, 400);
      assert.equal((await request(path, { method: "DELETE" })).status, 400);
    }
    assert.equal((await post("/conversations/not-a-uuid/messages", { role: "user", content: "hi" })).status, 400);

    assert.equal((await post("/conversations", { title: 42 })).status, 400);
    assert.equal((await post("/conversations", { title: "   " })).status, 400);
    assert.equal((await post("/conversations", { title: "x".repeat(121) })).status, 400);

    const created = await post("/conversations", { title: "  Validation  " });
    assert.equal(created.status, 200);
    const conversation = await json<Conversation>(created);
    assert.equal(conversation.title, "Validation");

    try {
      const messages = `/conversations/${conversation.id}/messages`;
      assert.equal((await post(messages, { role: "user", content: "x".repeat(4001) })).status, 400);
      assert.equal((await post(messages, { role: "assistant", content: "x".repeat(32_001) })).status, 400);
      assert.equal((await post(messages, { role: "system", content: "hi" })).status, 400);
      assert.equal((await post(messages, { role: "user", content: "x".repeat(4000) })).status, 200);
      assert.equal((await post(messages, { role: "assistant", content: "y".repeat(10_000) })).status, 200);

      const detail = await json<ConversationDetail>(await request(`/conversations/${conversation.id}`));
      assert.deepEqual(detail.messages.map((message) => message.content.length), [4000, 10_000]);
    } finally {
      assert.equal((await request(`/conversations/${conversation.id}`, { method: "DELETE" })).status, 204);
    }
  });
});
