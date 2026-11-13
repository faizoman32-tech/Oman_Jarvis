import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setOwnerNotifier, type OwnerNotificationResult } from "../integrations";
import { ToolRegistry } from "./registry";
import type { ToolExecutionContext } from "./types";
import {
  MAX_NOTIFICATION_LENGTH,
  NOTIFICATIONS_PER_MINUTE,
  isTelegramNotifyConfigured,
  resetTelegramNotifyLimit,
  telegramNotifyTool,
} from "./telegram-notify";

const OWNER: ToolExecutionContext = { scope: { ownerKey: "default-user", clientOwnerKey: "jarvis-local" } };

describe("send_telegram_notification", () => {
  let registry: ToolRegistry;
  let sent: string[];
  let next: OwnerNotificationResult;

  beforeEach(() => {
    registry = new ToolRegistry();
    registry.register(telegramNotifyTool);
    resetTelegramNotifyLimit();
    sent = [];
    next = { delivered: 1, failed: 0, messageIds: [42] };
    setOwnerNotifier(async (text) => {
      sent.push(text);
      return next;
    });
  });

  afterEach(() => setOwnerNotifier(undefined));

  it("sends to the owner and reports a verified delivery", async () => {
    const result = await registry.execute("send_telegram_notification", { message: "  Spreadsheet update finished.  " }, OWNER);
    assert(result.ok, JSON.stringify(result));
    assert.deepEqual(sent, ["Jarvis notification:\nSpreadsheet update finished."]);
    const data = result.data as { delivered: number; failed: number; verified: boolean; sentAtUtc: string };
    assert.equal(data.delivered, 1);
    assert.equal(data.failed, 0);
    assert.equal(data.verified, true);
    assert(!Number.isNaN(Date.parse(data.sentAtUtc)));
    assert.equal(result.metadata.permission, "safe");
  });

  it("is offered to the model without a recipient field", () => {
    const [definition] = registry.getProviderDefinitions();
    assert.equal(definition!.function.name, "send_telegram_notification");
    assert.deepEqual(Object.keys((definition!.function.parameters as { properties: object }).properties), ["message"]);
  });

  it("refuses anyone who is not the local owner", async () => {
    for (const context of [
      {},
      { scope: { ownerKey: "client:partner", clientOwnerKey: "partner" } },
      { scope: { ownerKey: "default-user", clientOwnerKey: "anonymous" } },
      { scope: { ownerKey: "client:telegram-test", clientOwnerKey: "telegram-test" } },
    ] satisfies ToolExecutionContext[]) {
      const result = await registry.execute("send_telegram_notification", { message: "hi" }, context);
      assert(!result.ok);
      assert.equal(result.error.code, "permission_denied");
    }
    assert.deepEqual(sent, [], "nothing is sent for a refused caller");
  });

  it("rejects invalid or extra arguments, including a recipient", async () => {
    for (const input of [
      {},
      { message: "" },
      { message: "   " },
      { message: 5 },
      { message: "x".repeat(MAX_NOTIFICATION_LENGTH + 1) },
      { message: "hi", chatId: 123 },
      { message: "hi", recipients: ["someone"] },
      "hi",
      ["hi"],
      null,
    ]) {
      const result = await registry.execute("send_telegram_notification", input, OWNER);
      assert(!result.ok);
      assert.equal(result.error.code, "invalid_arguments", JSON.stringify(input));
    }
    assert.deepEqual(sent, []);
  });

  it("says so when Telegram is not connected", async () => {
    setOwnerNotifier(undefined);
    const result = await registry.execute("send_telegram_notification", { message: "hi" }, OWNER);
    assert(!result.ok);
    assert.equal(result.error.code, "execution_failed");
    assert.match(result.error.message, /not connected/);
  });

  it("reports a failed or partial delivery instead of success", async () => {
    next = { delivered: 0, failed: 1, messageIds: [], error: "Forbidden: bot was blocked by the user" };
    const blocked = await registry.execute("send_telegram_notification", { message: "hi" }, OWNER);
    assert(!blocked.ok);
    assert.match(blocked.error.message, /not delivered: Forbidden: bot was blocked by the user/);

    next = { delivered: 1, failed: 1, messageIds: [7], error: "Bad Request: chat not found" };
    const partial = await registry.execute("send_telegram_notification", { message: "hi" }, OWNER);
    assert(!partial.ok);
    assert.match(partial.error.message, /reached 1 of 2 Telegram chats/);
  });

  it("contains an unexpected notifier crash", async () => {
    setOwnerNotifier(async () => {
      throw new Error("socket hang up with internal detail");
    });
    const result = await registry.execute("send_telegram_notification", { message: "hi" }, OWNER);
    assert(!result.ok);
    assert.equal(result.error.code, "execution_failed");
    assert(!result.error.message.includes("internal detail"));
  });

  it(`stops after ${NOTIFICATIONS_PER_MINUTE} notifications a minute`, async () => {
    for (let index = 0; index < NOTIFICATIONS_PER_MINUTE; index += 1) {
      assert((await registry.execute("send_telegram_notification", { message: `n${index}` }, OWNER)).ok);
    }
    const limited = await registry.execute("send_telegram_notification", { message: "one too many" }, OWNER);
    assert(!limited.ok);
    assert.match(limited.error.message, /Too many Telegram notifications/);
    assert.equal(sent.length, NOTIFICATIONS_PER_MINUTE);
  });

  it("is only registered when the bot is configured", () => {
    assert.equal(isTelegramNotifyConfigured({}), false);
    assert.equal(isTelegramNotifyConfigured({ TELEGRAM_BOT_TOKEN: "1:abc" }), false);
    assert.equal(isTelegramNotifyConfigured({ TELEGRAM_BOT_TOKEN: "1:abc", TELEGRAM_ALLOWED_USER_IDS: "5" }), true);
  });
});
