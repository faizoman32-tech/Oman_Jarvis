import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { TelegramBot, type TelegramBotOptions } from "./bot";
import type { TelegramUpdate } from "./client";

test("Telegram photos are downloaded and their text is returned", async () => {
  const image = await readFile(new URL("../documents/intelligence/fixtures/scan-education.png", import.meta.url));
  const messages: string[] = [];
  const downloads: string[] = [];
  const client = {
    sendMessage: async (_id: number, text: string) => { messages.push(text); },
    sendTyping: async () => undefined,
    downloadFile: async (id: string) => { downloads.push(id); return image; },
  };
  const bot = new TelegramBot({
    client, allowedUserIds: new Set([123]),
    log: { info: () => undefined, warn: () => undefined },
  } as unknown as TelegramBotOptions);
  const update: TelegramUpdate = {
    update_id: 1,
    message: {
      message_id: 1, date: 0, chat: { id: 123, type: "private" }, from: { id: 123 },
      photo: [
        { file_id: "small", width: 100, height: 30 },
        { file_id: "large", width: 1400, height: 300 },
      ],
    },
  };
  await bot.handle(update);
  assert.deepEqual(downloads, ["large"]);
  assert.ok(messages.some(message => message.includes("Chapter 3 assignment is due on 15/03/2026")));
});
