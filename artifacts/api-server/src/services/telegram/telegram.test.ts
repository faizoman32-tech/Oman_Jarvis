import { strict as assert } from "node:assert";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { agentRunsTable, approvalsTable, channelLinksTable, conversationsTable, db, memoriesTable, messagesTable } from "@workspace/db";
import { ApprovalService } from "../approvals";
import { ProviderError, type AIProvider } from "../ai/provider";
import type { ProviderCompletion } from "../ai/types";
import { memoryOwnerKeyFor } from "../memory";
import { RunService } from "../runs";
import { ToolRegistry } from "../tools";
import { setOwnerNotifier } from "../integrations";
import { resetTelegramNotifyLimit, telegramNotifyTool } from "../tools/telegram-notify";
import { TelegramBot, telegramConfigFromEnv } from "./bot";
import { TelegramApiError, TelegramClient, TELEGRAM_MESSAGE_LIMIT, splitMessage, type InlineKeyboard, type TelegramUpdate } from "./client";

const TOKEN = "987654321:TEST-secret-token_abcdefghijklmnop";
// A per-run owner keeps test rows apart from the real "jarvis-local" data.
const OWNER_CLIENT = `telegram-test-${randomUUID()}`;
const OWNER = 7_000_000_000 + randomInt(1_000_000_000);
const STRANGER = OWNER + 1;

type Call = { method: string; token: string; body: Record<string, unknown> };

/** A stand-in for api.telegram.org that records every call. */
class FakeTelegram {
  calls: Call[] = [];
  updates: TelegramUpdate[] = [];
  failures = new Map<string, { status: number; description: string }>();
  base = "";
  private server: Server | undefined;
  private messageId = 1000;

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let raw = "";
      request.on("data", (chunk: Buffer) => { raw += chunk.toString("utf8"); });
      request.on("end", () => {
        const match = /^\/bot([^/]+)\/(\w+)$/.exec(request.url ?? "");
        const send = (status: number, payload: Record<string, unknown>) => {
          response.writeHead(status, { "Content-Type": "application/json" });
          response.end(JSON.stringify(payload));
        };
        if (!match) return send(404, { ok: false, description: "Not Found" });
        const [, token, method] = match as unknown as [string, string, string];
        const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
        this.calls.push({ method, token, body });
        const failure = this.failures.get(method) ?? this.failures.get("*");
        if (failure) return send(failure.status, { ok: false, error_code: failure.status, description: failure.description });
        switch (method) {
          case "getMe":
            return send(200, { ok: true, result: { id: 1, is_bot: true, first_name: "Jarvis", username: "jarvis_test_bot" } });
          case "getUpdates": {
            const offset = typeof body.offset === "number" ? body.offset : 0;
            const result = this.updates.filter((update) => update.update_id >= offset);
            // A short wait stands in for long polling, so an empty poll cannot spin.
            setTimeout(() => send(200, { ok: true, result }), result.length ? 0 : 20);
            return;
          }
          case "sendMessage":
            this.messageId += 1;
            return send(200, { ok: true, result: { message_id: this.messageId, chat: { id: body.chat_id, type: "private" }, date: 0, text: body.text } });
          default:
            return send(200, { ok: true, result: true });
        }
      });
    });
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    const address = this.server.address();
    assert(address && typeof address === "object");
    this.base = `http://127.0.0.1:${address.port}`;
  }

  async close(): Promise<void> {
    if (this.server) await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }

  reset(): void {
    this.calls = [];
    this.updates = [];
    this.failures.clear();
  }

  of(method: string): Call[] {
    return this.calls.filter((call) => call.method === method);
  }

  texts(): string[] {
    return this.of("sendMessage").map((call) => String(call.body.text));
  }
}

const fake = new FakeTelegram();
const logs: string[] = [];
const approvalIds: string[] = [];
let runs: RunService;
let nextUpdateId = randomInt(1_000_000);

function privateMessage(text: string | undefined, from = OWNER, chat: { id: number; type: "private" | "group" } = { id: from, type: "private" }): TelegramUpdate {
  nextUpdateId += 1;
  return {
    update_id: nextUpdateId,
    message: { message_id: nextUpdateId, from: { id: from, is_bot: false, first_name: "Test" }, chat, date: 0, ...(text !== undefined ? { text } : {}) },
  };
}

function buttonPress(data: string, from = OWNER, messageId = 1): TelegramUpdate {
  nextUpdateId += 1;
  return {
    update_id: nextUpdateId,
    callback_query: { id: `cb-${nextUpdateId}`, from: { id: from }, message: { message_id: messageId, chat: { id: from === OWNER ? OWNER : from, type: "private" }, date: 0 }, data },
  };
}

function makeBot(complete: AIProvider["complete"], options: { registry?: ToolRegistry; client?: TelegramClient; messagesPerMinute?: number } = {}): TelegramBot {
  return new TelegramBot({
    client: options.client ?? new TelegramClient(TOKEN, fake.base),
    allowedUserIds: new Set([OWNER]),
    ownerClientId: OWNER_CLIENT,
    toolRegistry: options.registry ?? new ToolRegistry(),
    approvals: new ApprovalService(),
    runs,
    createProvider: () => ({ id: "fake", model: "fake", complete }),
    log: {
      info: (meta, message) => logs.push(JSON.stringify({ level: "info", message, meta })),
      warn: (meta, message) => logs.push(JSON.stringify({ level: "warn", message, meta })),
    },
    pollTimeoutSeconds: 0,
    ...(options.messagesPerMinute !== undefined ? { messagesPerMinute: options.messagesPerMinute } : {}),
  });
}

const reply = (content: string): AIProvider["complete"] => async () => ({ content, toolCalls: [] });

async function linkedConversation(chatId = OWNER): Promise<string | undefined> {
  const [link] = await db.select().from(channelLinksTable)
    .where(and(eq(channelLinksTable.channel, "telegram"), eq(channelLinksTable.externalChatId, String(chatId))));
  return link?.conversationId;
}

async function runFor(update: TelegramUpdate) {
  const [run] = await db.select().from(agentRunsTable)
    .where(and(eq(agentRunsTable.ownerKey, OWNER_CLIENT), eq(agentRunsTable.clientRequestId, `telegram-${update.update_id}`)));
  return run;
}

async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting for the bot");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function approvalWriteTool(notes: string[]): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register({
    name: "write_note",
    description: "Writes a note.",
    permission: "confirmation_required",
    approvalPreview: () => ({ title: "Write note", summary: "Write a test note." }),
    inputSchema: { description: "note", jsonSchema: { type: "object" }, parse: (input) => input as { text: string } },
    execute: (input: unknown) => {
      notes.push((input as { text: string }).text);
      return { saved: true };
    },
  });
  return registry;
}

/** First turn asks for the tool; the next one answers. */
function toolThenReply(text: string): AIProvider["complete"] {
  let turn = 0;
  return async (): Promise<ProviderCompletion> => {
    turn += 1;
    return turn % 2 === 1
      ? { content: null, toolCalls: [{ id: `n${turn}`, type: "function", function: { name: "write_note", arguments: '{"text":"from telegram"}' } }] }
      : { content: text, toolCalls: [] };
  };
}

/** Reads the approval id from the last message that carried buttons. */
function lastApprovalId(): { approvalId: string; messageText: string } {
  const withButtons = fake.of("sendMessage").filter((call) => call.body.reply_markup).at(-1);
  assert(withButtons, "an approval message with buttons was sent");
  const markup = withButtons.body.reply_markup as InlineKeyboard;
  const [approve, reject] = markup.inline_keyboard[0]!;
  const approvalId = /^ap:([0-9a-f-]{36}):a$/.exec(approve!.callback_data)?.[1];
  assert(approvalId);
  assert.equal(reject!.callback_data, `ap:${approvalId}:r`);
  approvalIds.push(approvalId);
  return { approvalId, messageText: String(withButtons.body.text) };
}

describe("Telegram bot", () => {
  before(async () => {
    await fake.start();
  });

  beforeEach(() => {
    fake.reset();
    runs = new RunService();
  });

  after(async () => {
    await fake.close();
    await db.delete(agentRunsTable).where(eq(agentRunsTable.ownerKey, OWNER_CLIENT));
    await db.delete(conversationsTable).where(eq(conversationsTable.ownerKey, OWNER_CLIENT));
    if (approvalIds.length) await db.delete(approvalsTable).where(inArray(approvalsTable.id, approvalIds));
    await db.delete(memoriesTable).where(eq(memoriesTable.ownerKey, memoryOwnerKeyFor(OWNER_CLIENT)));
  });

  it("answers an allowed user and stores both sides of the chat", async () => {
    const seen: string[] = [];
    const bot = makeBot(async (messages) => {
      seen.push(JSON.stringify(messages));
      return { content: seen.length === 1 ? "Hello from Jarvis." : "Still here.", toolCalls: [] };
    });

    await bot.handle(privateMessage("Hi Jarvis"));
    assert.deepEqual(fake.texts(), ["Hello from Jarvis."]);
    assert.equal(fake.of("sendMessage")[0]!.body.chat_id, OWNER);
    assert.equal(fake.of("sendChatAction").length, 1, "shows typing while it works");

    const conversationId = await linkedConversation();
    assert(conversationId);
    const [conversation] = await db.select().from(conversationsTable).where(eq(conversationsTable.id, conversationId));
    assert.equal(conversation!.ownerKey, OWNER_CLIENT);
    assert.match(conversation!.title, /^Telegram: Hi Jarvis/);
    const stored = await db.select().from(messagesTable).where(eq(messagesTable.conversationId, conversationId)).orderBy(messagesTable.createdAt);
    assert.deepEqual(stored.map((row) => [row.role, row.content]), [["user", "Hi Jarvis"], ["assistant", "Hello from Jarvis."]]);

    // A second message continues the same conversation with its history.
    const second = privateMessage("Are you there?");
    await bot.handle(second);
    assert.equal(await linkedConversation(), conversationId);
    assert.match(seen[1]!, /Hello from Jarvis\./, "earlier turns are sent to the model");
    const run = await runFor(second);
    assert.equal(run!.status, "completed");
    assert.equal(run!.reply, "Still here.");
    assert.equal(run!.conversationId, conversationId);
    assert.equal(bot.status().handledMessages, 2);
  });

  it("ignores strangers, group chats and other bots", async () => {
    let providerCalls = 0;
    const bot = makeBot(async () => {
      providerCalls += 1;
      return { content: "should not happen", toolCalls: [] };
    });
    const fromBot = privateMessage("beep");
    fromBot.message!.from!.is_bot = true;
    fromBot.message!.from!.id = OWNER;

    await bot.handle(privateMessage("let me in", STRANGER));
    await bot.handle(privateMessage("hi group", OWNER, { id: -100123, type: "group" }));
    await bot.handle(fromBot);

    assert.equal(providerCalls, 0);
    assert.deepEqual(fake.texts(), [], "nothing is sent back to unauthorised senders");
    assert.equal(bot.status().ignoredUpdates, 3);
    assert.equal(await linkedConversation(STRANGER), undefined);
  });

  it("runs a re-delivered update only once", async () => {
    let providerCalls = 0;
    const complete: AIProvider["complete"] = async () => {
      providerCalls += 1;
      return { content: "Only once.", toolCalls: [] };
    };
    const update = privateMessage("do this once");
    fake.updates = [update];

    const bot = makeBot(complete);
    await bot.pollOnce();
    assert.deepEqual(fake.texts(), ["Only once."]);

    // The next poll acknowledges the update, so Telegram stops sending it.
    await bot.pollOnce();
    assert.equal(fake.of("getUpdates").at(-1)!.body.offset, update.update_id + 1);

    // A restarted bot has no offset and gets the same update again: it must not run twice.
    await makeBot(complete).pollOnce();
    assert.equal(providerCalls, 1);
    assert.deepEqual(fake.texts(), ["Only once."]);
  });

  it("handles /help and /new", async () => {
    const bot = makeBot(reply("ok"));
    await bot.handle(privateMessage("/help"));
    assert.match(fake.texts()[0]!, /\/new - start a new conversation/);

    await bot.handle(privateMessage("first conversation"));
    const before = await linkedConversation();
    await bot.handle(privateMessage("/new"));
    const afterNew = await linkedConversation();
    assert(before && afterNew);
    assert.notEqual(afterNew, before, "/new points the chat at a fresh conversation");
    assert.equal(fake.texts().at(-1), "Started a new conversation.");

    await bot.handle(privateMessage("second conversation"));
    const stored = await db.select().from(messagesTable).where(eq(messagesTable.conversationId, afterNew));
    assert.deepEqual(stored.map((row) => row.content).sort(), ["ok", "second conversation"]);
  });

  it("asks for approval with buttons and runs the tool only after the owner approves", async () => {
    const notes: string[] = [];
    const bot = makeBot(toolThenReply("Saved your note."), { registry: approvalWriteTool(notes) });
    const request = privateMessage("save a note");
    await bot.handle(request);

    const { approvalId, messageText } = lastApprovalId();
    assert.match(messageText, /^Approval needed: Write note\nWrite a test note\./);
    assert.deepEqual(notes, [], "nothing runs before approval");
    assert.equal((await runFor(request))!.status, "awaiting_approval");

    // Someone else pressing the button is refused.
    await bot.handle(buttonPress(`ap:${approvalId}:a`, STRANGER));
    assert.equal(fake.of("answerCallbackQuery").at(-1)!.body.text, "Not allowed.");
    assert.deepEqual(notes, []);

    await bot.handle(buttonPress(`ap:${approvalId}:a`, OWNER, 77));
    assert.deepEqual(notes, ["from telegram"]);
    assert.equal(fake.texts().at(-1), "Saved your note.");
    assert.deepEqual(fake.of("editMessageReplyMarkup").at(-1)!.body, { chat_id: OWNER, message_id: 77, reply_markup: { inline_keyboard: [] } });
    const run = await runFor(request);
    assert.equal(run!.status, "completed");
    assert.equal(run!.reply, "Saved your note.");

    // A second press cannot run the tool again.
    await bot.handle(buttonPress(`ap:${approvalId}:a`));
    assert.deepEqual(notes, ["from telegram"]);
    assert.notEqual(fake.texts().at(-1), "Saved your note.");

    const conversationId = await linkedConversation();
    const stored = await db.select().from(messagesTable).where(eq(messagesTable.conversationId, conversationId!));
    assert(stored.some((row) => row.role === "assistant" && row.content === "Saved your note."));
  });

  it("stops the task when the owner rejects", async () => {
    const notes: string[] = [];
    const bot = makeBot(toolThenReply("unused"), { registry: approvalWriteTool(notes) });
    const request = privateMessage("save another note");
    await bot.handle(request);
    const { approvalId } = lastApprovalId();

    await bot.handle(buttonPress(`ap:${approvalId}:r`));
    assert.deepEqual(notes, []);
    assert.equal(fake.texts().at(-1), "Rejected. Jarvis stopped that task.");
    assert.equal((await runFor(request))!.status, "cancelled");

    // Rejecting is idempotent (as on the web): a second press changes nothing.
    await bot.handle(buttonPress(`ap:${approvalId}:r`));
    assert.equal(fake.texts().at(-1), "Rejected. Jarvis stopped that task.");
    assert.equal((await runFor(request))!.status, "cancelled");

    // Approving after a rejection cannot run the tool.
    await bot.handle(buttonPress(`ap:${approvalId}:a`));
    assert.deepEqual(notes, []);
    assert.notEqual(fake.texts().at(-1), "unused");

    await bot.handle(buttonPress("ap:not-a-real-id:a"));
    assert.equal(fake.of("answerCallbackQuery").at(-1)!.body.text, "Unknown action.");
  });

  it("splits long replies into Telegram-sized messages", async () => {
    const paragraph = "word ".repeat(199).trim();
    const long = Array.from({ length: 9 }, () => paragraph).join("\n\n");
    assert(long.length > TELEGRAM_MESSAGE_LIMIT * 2);
    const bot = makeBot(reply(long));
    await bot.handle(privateMessage("write a lot"));

    const parts = fake.texts();
    assert(parts.length >= 3, `expected at least 3 parts, got ${parts.length}`);
    assert(parts.every((part) => part.length <= TELEGRAM_MESSAGE_LIMIT));
    assert.equal(parts.join(" ").replace(/\s+/g, " "), long.replace(/\s+/g, " "));

    const stored = await db.select().from(messagesTable).where(eq(messagesTable.conversationId, (await linkedConversation())!));
    assert(stored.some((row) => row.content === long), "the full reply is stored, not the parts");

    // Text with no break points is cut hard at the limit.
    assert.deepEqual(splitMessage("x".repeat(10), 4), ["xxxx", "xxxx", "xx"]);
    assert.deepEqual(splitMessage("   "), ["(empty reply)"]);
  });

  it("reports provider failures without leaking internal details", async () => {
    const bot = makeBot(async () => {
      throw new Error("internal stack detail sk-secret-value");
    });
    const update = privateMessage("this will fail");
    await bot.handle(update);
    const text = fake.texts().at(-1)!;
    assert.match(text, /^Sorry: /);
    assert(!text.includes("sk-secret-value"));
    assert.equal((await runFor(update))!.status, "failed");

    const classified = makeBot(async () => {
      throw new ProviderError("upstream", 502, "The AI provider is unavailable right now.");
    });
    await classified.handle(privateMessage("and again"));
    assert.match(fake.texts().at(-1)!, /^Sorry: /);
  });

  it("answers non-text, oversized and too-frequent messages without calling the model", async () => {
    let providerCalls = 0;
    const bot = makeBot(async () => {
      providerCalls += 1;
      return { content: "ok", toolCalls: [] };
    }, { messagesPerMinute: 2 });

    await bot.handle(privateMessage(undefined));
    assert.equal(fake.texts().at(-1), "I can only read text messages here for now.");
    await bot.handle(privateMessage("y".repeat(20_000)));
    assert.match(fake.texts().at(-1)!, /^Please send a message under \d+ characters\.$/);
    assert.equal(providerCalls, 0);

    await bot.handle(privateMessage("one"));
    await bot.handle(privateMessage("two"));
    await bot.handle(privateMessage("three"));
    assert.equal(providerCalls, 2);
    assert.equal(fake.texts().at(-1), "That's a lot of messages in a minute. Please wait a moment.");
  });

  it("stops polling when Telegram rejects the token", async () => {
    fake.failures.set("*", { status: 401, description: "Unauthorized" });
    const bot = makeBot(reply("unused"));
    bot.start();
    await waitFor(() => !bot.status().running);
    await bot.stop();
    assert.match(bot.status().lastError ?? "", /401/);
    assert.equal(fake.of("getUpdates").length, 0, "no polling after getMe fails with 401");

    // A token revoked while running also stops the loop.
    fake.reset();
    fake.failures.set("getUpdates", { status: 401, description: "Unauthorized" });
    const running = makeBot(reply("unused"));
    running.start();
    await waitFor(() => !running.status().running);
    await running.stop();
    assert.equal(running.status().botUsername, "jarvis_test_bot");
    assert.equal(fake.of("getUpdates").length, 1);
  });

  it("keeps polling after a temporary error", async () => {
    fake.failures.set("getUpdates", { status: 502, description: "Bad Gateway" });
    const bot = makeBot(reply("Back online."));
    bot.start();
    await waitFor(() => fake.of("getUpdates").length >= 1);
    await waitFor(() => bot.status().lastError !== null);
    fake.failures.clear();
    fake.updates = [privateMessage("are you back?")];
    await waitFor(() => fake.texts().includes("Back online."), 5000);
    assert(bot.status().running);
    await bot.stop();
    assert.equal(bot.status().running, false);
  });

  it("sends owner notifications only to allowed users and reports failures", async () => {
    const bot = makeBot(reply("unused"));
    const delivered = await bot.notifyOwners("Jarvis notification:\nDone.");
    assert.deepEqual(delivered, { delivered: 1, failed: 0, messageIds: [delivered.messageIds[0]!] });
    const call = fake.of("sendMessage").at(-1)!;
    assert.equal(call.body.chat_id, OWNER, "the only recipient is the allowed user");
    assert.equal(call.body.text, "Jarvis notification:\nDone.");

    fake.failures.set("sendMessage", { status: 403, description: "Forbidden: bot was blocked by the user" });
    const blocked = await bot.notifyOwners("again");
    assert.deepEqual(blocked, { delivered: 0, failed: 1, messageIds: [], error: "Forbidden: bot was blocked by the user" });
    assert(!JSON.stringify(blocked).includes(TOKEN));
  });

  it("does not let a non-owner Telegram session send notifications through the Brain", async () => {
    const registry = new ToolRegistry();
    registry.register(telegramNotifyTool);
    resetTelegramNotifyLimit();
    let providerCalls = 0;
    const bot = makeBot(async () => {
      providerCalls += 1;
      return { content: null, toolCalls: [{ id: "t1", type: "function", function: { name: "send_telegram_notification", arguments: '{"message":"secret ping"}' } }] };
    }, { registry });
    setOwnerNotifier((text) => bot.notifyOwners(text));
    const request = privateMessage("notify me");
    try {
      await bot.handle(request);
    } finally {
      setOwnerNotifier(undefined);
    }
    // This test bot acts as a separate (non-local) owner: the refusal ends the request (fails closed).
    assert.equal(providerCalls, 1);
    assert(!fake.texts().some((text) => text.includes("secret ping")), "no notification was sent");
    assert.equal(fake.texts().at(-1), "Sorry: Only the owner can send Telegram notifications.");
    assert.equal((await runFor(request))!.status, "failed");
  });

  it("never puts the token in errors, logs or status", async () => {
    assert.throws(() => new TelegramClient("not-a-token", fake.base), (error: unknown) => error instanceof Error && !error.message.includes("not-a-token"));

    const unreachable = new TelegramClient(TOKEN, "http://127.0.0.1:1");
    await assert.rejects(unreachable.sendMessage(OWNER, "hi"), (error: unknown) =>
      error instanceof TelegramApiError && error.status === 0 && !error.message.includes(TOKEN) && !String(error.stack).includes(TOKEN));

    fake.failures.set("sendMessage", { status: 400, description: "Bad Request: chat not found" });
    await assert.rejects(new TelegramClient(TOKEN, fake.base).sendMessage(OWNER, "hi"), (error: unknown) =>
      error instanceof TelegramApiError && error.status === 400 && /chat not found/.test(error.message) && !error.message.includes(TOKEN));

    assert(fake.calls.every((call) => call.token === TOKEN), "the token is only sent in the request path");
    assert(fake.calls.every((call) => !JSON.stringify(call.body).includes(TOKEN)));
    assert(logs.length > 0, "earlier tests produced logs to check");
    assert(!logs.some((line) => line.includes(TOKEN) || line.includes("TEST-secret-token")), "logs never contain the token");
    assert(!JSON.stringify(makeBot(reply("x")).status()).includes(TOKEN));
  });
});

describe("telegramConfigFromEnv", () => {
  it("is off without a token or allowed users", () => {
    assert.deepEqual(telegramConfigFromEnv({}), { enabled: false, reason: "TELEGRAM_BOT_TOKEN is not set." });
    const noUsers = telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: TOKEN });
    assert.equal(noUsers.enabled, false);
    assert.match(noUsers.enabled ? "" : noUsers.reason, /TELEGRAM_ALLOWED_USER_IDS is not set/);
    assert.equal(telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: "  ", TELEGRAM_ALLOWED_USER_IDS: "1" }).enabled, false);
  });

  it("rejects ids that are not numbers", () => {
    for (const ids of ["abc", "123,@me", "-5", "1".repeat(16)]) {
      const config = telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER_IDS: ids });
      assert.equal(config.enabled, false, ids);
      assert.match(config.enabled ? "" : config.reason, /numeric Telegram user ids/);
    }
  });

  it("parses the token, ids and API base", () => {
    const config = telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: ` ${TOKEN} `, TELEGRAM_ALLOWED_USER_IDS: " 111, 222 ,,333" });
    assert(config.enabled);
    assert.equal(config.token, TOKEN);
    assert.deepEqual([...config.allowedUserIds], [111, 222, 333]);
    assert.equal(config.apiBase, "https://api.telegram.org");
    const custom = telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER_IDS: "1", TELEGRAM_API_BASE: "http://127.0.0.1:9" });
    assert(custom.enabled);
    assert.equal(custom.apiBase, "http://127.0.0.1:9");
  });
});
