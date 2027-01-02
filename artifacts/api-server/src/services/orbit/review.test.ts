import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Telegram review selects and updates an Orbit without sending externally", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-review-"));
  process.env.JARVIS_ORBIT_FILE = join(dir, "orbits.json");
  process.env.JARVIS_REMINDERS_FILE = join(dir, "reminders.json");
  try {
    const { orbitStore, reviewPage, reviewTransitions } = await import("./index");
    const { TelegramBot } = await import("../telegram/bot");
    const { reminderStore } = await import("../reminders");
    const item = await orbitStore.add("Example", "Typist", "https://example.com/one");
    const messages: Array<{ text: string; keyboard?: { inline_keyboard: Array<Array<{ callback_data: string }>> } }> = [];
    const client = {
      sendMessage: async (_id: number, text: string, keyboard?: { inline_keyboard: Array<Array<{ callback_data: string }>> }) => { messages.push({ text, keyboard }); },
      answerCallback: async () => true,
      clearButtons: async () => true,
    };
    const bot = new TelegramBot({ client, allowedUserIds: new Set([1]), log: { info() {}, warn() {} } } as never);
    const chat = { id: 1, type: "private" as const };
    const from = { id: 1 };
    await bot.handle({ update_id: 1, message: { message_id: 1, chat, from, date: 0, text: "/orbit review" } });
    const select = messages.at(-1)?.keyboard?.inline_keyboard[0]?.[0]?.callback_data;
    assert.equal(select, "or:v:" + item.id);
    await bot.handle({ update_id: 2, callback_query: { id: "a", from, data: select, message: { message_id: 2, chat, date: 0 } } });
    const update = messages.at(-1)?.keyboard?.inline_keyboard[0]?.[0]?.callback_data;
    assert.equal(update, "or:s:" + item.id + ":reviewing");
    await bot.handle({ update_id: 3, callback_query: { id: "b", from, data: update, message: { message_id: 3, chat, date: 0 } } });
    assert.equal((await orbitStore.list())[0]?.state, "reviewing");
    await bot.handle({ update_id: 4, callback_query: { id: "c", from, data: update, message: { message_id: 3, chat, date: 0 } } });
    assert.match(messages.at(-1)!.text, /no longer available/);
    await bot.handle({ update_id: 5, message: { message_id: 5, chat, from, date: 0, text: "/orbit set " + item.id + " sent" } });
    assert.equal((await reminderStore.list()).length, 1);
    await bot.handle({ update_id: 6, message: { message_id: 6, chat, from, date: 0, text: "/orbit set " + item.id + " sent" } });
    assert.equal((await reminderStore.list()).length, 1);
    await bot.handle({ update_id: 7, message: { message_id: 7, chat, from, date: 0, text: "/orbit follow " + item.id + " at 10 am tomorrow" } });
    assert.equal((await reminderStore.list()).length, 2);
    assert.deepEqual(reviewTransitions("closed"), []);
    for (let index = 0; index < 10; index++) {
      await orbitStore.add("Company " + index, "Role", "https://example.com/extra/" + index);
    }
    await bot.handle({ update_id: 8, message: { message_id: 8, chat, from, date: 0, text: "/orbit review" } });
    const firstPage = messages.at(-1)!;
    assert.match(firstPage.text, /Page 1 of 2/);
    const next = firstPage.keyboard?.inline_keyboard.at(-1)?.[0]?.callback_data;
    assert.equal(next, "or:p:1");
    await bot.handle({ update_id: 9, callback_query: { id: "next", from, data: next, message: { message_id: 8, chat, date: 0 } } });
    const secondPage = messages.at(-1)!;
    assert.match(secondPage.text, /Page 2 of 2/);
    assert.equal(secondPage.keyboard?.inline_keyboard.at(-1)?.[0]?.callback_data, "or:p:0");
    await bot.handle({ update_id: 10, callback_query: { id: "prev", from, data: "or:p:0", message: { message_id: 9, chat, date: 0 } } });
    assert.match(messages.at(-1)!.text, /Page 1 of 2/);
    await bot.handle({ update_id: 11, callback_query: { id: "old", from, data: "or:p:999", message: { message_id: 9, chat, date: 0 } } });
    assert.match(messages.at(-1)!.text, /Page 2 of 2/);
    assert.equal(reviewPage([{ ...item, state: "closed" }]).length, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
