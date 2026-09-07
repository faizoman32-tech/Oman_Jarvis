import type { AssistantProviderMessage } from "../ai/types";

export const MAX_MESSAGE_LENGTH = 4000;

export type ConversationHistoryItem = {
  role: "user" | "assistant";
  content: string;
};

export function sanitizeConversationText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();
}

export function sanitizeConversationHistory(
  history: ConversationHistoryItem[],
): ConversationHistoryItem[] {
  return history
    .map((item) => ({
      role: item.role,
      content: sanitizeConversationText(item.content),
    }))
    .filter(
      (item) =>
        item.content.length > 0 && item.content.length <= MAX_MESSAGE_LENGTH,
    );
}

export function buildProviderMessages(
  systemPrompt: string,
  history: ConversationHistoryItem[],
  message: string,
): AssistantProviderMessage[] {
  return [
    { role: "system", content: systemPrompt },
    ...history.map((item) => ({
      role: item.role,
      content: item.content,
    })),
    { role: "user", content: message },
  ];
}