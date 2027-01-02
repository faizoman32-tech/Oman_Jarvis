/**
 * Minimal Telegram Bot API client over fetch (https://core.telegram.org/bots/api).
 * The token only ever appears in the request URL, which is never logged or put in
 * error messages.
 */

export type TelegramUser = { id: number; is_bot?: boolean; first_name?: string; username?: string };
export type TelegramChat = { id: number; type: "private" | "group" | "supergroup" | "channel" };
export type TelegramPhoto = { file_id: string; width: number; height: number; file_size?: number };
export type TelegramMessage = {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
  caption?: string;
  photo?: TelegramPhoto[];
  document?: { file_id: string; file_size?: number; file_name?: string; mime_type?: string };
  voice?: { file_id: string; file_size?: number; duration: number };
  audio?: { file_id: string; file_size?: number; duration: number; mime_type?: string; file_name?: string };
};
export type TelegramCallbackQuery = {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
};
export type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
};
export type InlineKeyboard = { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };

export class TelegramApiError extends Error {
  constructor(
    readonly status: number,
    /** Telegram's own description, which never contains the token. */
    readonly description: string,
  ) {
    super(`Telegram API error ${status}: ${description}`);
    this.name = "TelegramApiError";
  }
}

/** Telegram rejects messages longer than this. */
export const TELEGRAM_MESSAGE_LIMIT = 4096;

export class TelegramClient {
  private readonly base: string;

  constructor(token: string, apiBase = "https://api.telegram.org", private readonly fetchImpl: typeof fetch = fetch) {
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
      throw new Error("TELEGRAM_BOT_TOKEN does not look like a bot token from @BotFather.");
    }
    this.base = `${apiBase.replace(/\/+$/, "")}/bot${token}`;
  }

  private async call<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal, timeoutMs = 15_000): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      // The original error may include the URL (and therefore the token): never pass it on.
      throw new TelegramApiError(0, timeout.aborted ? "request timed out" : "network error");
    }
    let payload: { ok?: boolean; result?: T; description?: string };
    try {
      payload = (await response.json()) as typeof payload;
    } catch {
      throw new TelegramApiError(response.status, "unreadable response");
    }
    if (!response.ok || !payload.ok) {
      throw new TelegramApiError(response.status, String(payload.description ?? "request failed").slice(0, 200));
    }
    return payload.result as T;
  }

  /** Confirms the token works and returns the bot's own account. */
  getMe(signal?: AbortSignal): Promise<TelegramUser> {
    return this.call<TelegramUser>("getMe", {}, signal);
  }

  /** Downloads a voice note through Telegram without exposing its token to callers. */
  async downloadFile(fileId: string): Promise<Uint8Array> {
    const file = await this.call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId });
    if (!file.file_path || (file.file_size ?? 0) > 20 * 1024 * 1024) throw new TelegramApiError(400, "Voice file is unavailable or too large.");
    const url = this.base.replace(/\/bot([^/]+)$/, "/file/bot$1") + "/" + file.file_path;
    try {
      const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(30000) });
      if (!response.ok || !response.body) throw new Error();
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 20 * 1024 * 1024) { await reader.cancel(); throw new Error(); }
        chunks.push(part.value);
      }
      return Buffer.concat(chunks);
    } catch {
      throw new TelegramApiError(0, "Could not download the voice note.");
    }
  }

  async downloadVoice(fileId: string): Promise<Uint8Array> { return this.downloadFile(fileId); }

  getUpdates(offset: number | undefined, timeoutSeconds: number, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>("getUpdates", {
      ...(offset !== undefined ? { offset } : {}),
      timeout: timeoutSeconds,
      allowed_updates: ["message", "callback_query"],
    }, signal, (timeoutSeconds + 10) * 1000);
  }

  /** Sends plain text (no parse mode, so user or model text can never break formatting). */
  async sendMessage(chatId: number, text: string, replyMarkup?: InlineKeyboard): Promise<TelegramMessage[]> {
    const sent: TelegramMessage[] = [];
    const parts = splitMessage(text);
    for (const [index, part] of parts.entries()) {
      sent.push(await this.call<TelegramMessage>("sendMessage", {
        chat_id: chatId,
        text: part,
        // Buttons go on the last part only.
        ...(replyMarkup && index === parts.length - 1 ? { reply_markup: replyMarkup } : {}),
      }));
    }
    return sent;
  }

  sendTyping(chatId: number): Promise<boolean> {
    return this.call<boolean>("sendChatAction", { chat_id: chatId, action: "typing" });
  }

  answerCallback(callbackQueryId: string, text?: string): Promise<boolean> {
    return this.call<boolean>("answerCallbackQuery", { callback_query_id: callbackQueryId, ...(text ? { text: text.slice(0, 200) } : {}) });
  }

  /** Removes the buttons from a message once its approval has been answered. */
  clearButtons(chatId: number, messageId: number): Promise<unknown> {
    return this.call<unknown>("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  }
}

/** Splits long text at paragraph or line breaks where possible. */
export function splitMessage(text: string, limit = TELEGRAM_MESSAGE_LIMIT): string[] {
  const clean = text.trim() || "(empty reply)";
  const parts: string[] = [];
  let rest = clean;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const at = cut > limit * 0.5 ? cut : limit;
    parts.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  parts.push(rest);
  return parts;
}
