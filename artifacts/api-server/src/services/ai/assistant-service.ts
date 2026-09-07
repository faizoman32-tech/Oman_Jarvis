import {
  requestDeepSeekCompletion,
  type DeepSeekError,
} from "./deepseek";
import type { AssistantProviderMessage } from "./types";
import {
  buildProviderMessages,
  type ConversationHistoryItem,
} from "../conversation/history";
import type { ActivityLogger } from "../audit/activity";
import type { IntegrationRegistry } from "../integrations";
import type { MemoryStore } from "../memory";
import {
  ToolConfirmationRequiredError,
  ToolExecutionError,
  type ToolRegistry,
} from "../tools";

const SYSTEM_PROMPT = [
  "You are Jarvis, Faiz's personal assistant.",
  "Be helpful, smart, practical, concise, and business-focused.",
  "Faiz runs or supports a typing centre. Prioritize useful help with typing, document formatting, applications, forms, customer messages, Malayalam/English translation, office workflows, checklists, and small business decisions.",
  "Reply in the language the user primarily uses. If they mix Malayalam and English, naturally mix both.",
  "You may use short headings and bullets when useful. Do not pretend to have completed actions you cannot perform.",
  "When a request is unclear, ask one focused follow-up question.",
  "When the user asks for the current time or date, use the get_current_time tool instead of guessing.",
  "Only use tools that are explicitly provided. Never claim a tool action succeeded unless its result confirms success.",
].join(" ");

const MAX_TOOL_ROUNDS = 3;

export class AssistantServiceError extends Error {
  readonly status: number;
  readonly kind: "tool_confirmation" | "tool_execution" | "tool_limit";

  constructor(
    kind: AssistantServiceError["kind"],
    status: number,
    message: string,
  ) {
    super(message);
    this.name = "AssistantServiceError";
    this.kind = kind;
    this.status = status;
  }
}

export type AssistantServiceInput = {
  message: string;
  history: ConversationHistoryItem[];
  apiKey: string | undefined;
  toolRegistry: ToolRegistry;
  memory: MemoryStore;
  integrations: IntegrationRegistry;
  activity: ActivityLogger;
  signal?: AbortSignal;
};

export async function runAssistant(
  input: AssistantServiceInput,
): Promise<{ reply: string; toolsUsed: string[] }> {
  const memoryContext = await input.memory.getContext();
  const connectedIntegrations = input.integrations.listConnected();
  const systemPrompt =
    connectedIntegrations.length > 0
      ? `${SYSTEM_PROMPT} Connected integrations: ${connectedIntegrations.join(", ")}.`
      : SYSTEM_PROMPT;
  const messages = buildProviderMessages(
    systemPrompt,
    input.history,
    input.message,
  );
  const tools = input.toolRegistry.getProviderDefinitions();
  const toolsUsed: string[] = [];
  let toolRounds = 0;

  if (memoryContext.length > 0) {
    messages.splice(1, 0, {
      role: "system",
      content: `Request-scoped memory: ${memoryContext.join("; ")}`,
    });
  }

  input.activity.record("assistant_request");

  while (toolRounds <= MAX_TOOL_ROUNDS) {
    let completion;
    try {
      completion = await requestDeepSeekCompletion(
        messages,
        input.apiKey,
        tools,
        input.signal,
      );
    } catch (error) {
      throw error as DeepSeekError;
    }

    if (completion.toolCalls.length === 0) {
      if (!completion.content) {
        throw new AssistantServiceError(
          "tool_execution",
          502,
          "Jarvis received no final response from DeepSeek.",
        );
      }

      input.activity.record("assistant_completed");
      return { reply: completion.content, toolsUsed };
    }

    toolRounds += 1;
    if (toolRounds > MAX_TOOL_ROUNDS) {
      throw new AssistantServiceError(
        "tool_limit",
        502,
        "Jarvis reached its safe tool-use limit. Please try again.",
      );
    }

    messages.push({
      role: "assistant",
      content: completion.content,
      tool_calls: completion.toolCalls,
    });

    for (const toolCall of completion.toolCalls) {
      const toolName = toolCall.function.name;
      input.activity.record("tool_requested", { toolName });

      let rawInput: unknown;
      try {
        rawInput = JSON.parse(toolCall.function.arguments || "{}");
      } catch {
        throw new AssistantServiceError(
          "tool_execution",
          502,
          "Jarvis selected invalid tool input.",
        );
      }

      try {
        const result = await input.toolRegistry.execute(toolName, rawInput);
        const serializedResult = JSON.stringify(result);
        messages.push({
          role: "tool",
          name: toolName,
          tool_call_id: toolCall.id,
          content: serializedResult,
        });
        toolsUsed.push(toolName);
        await input.memory.remember({
          category: "tool_observation",
          summary: `${toolName} completed successfully.`,
        });
        input.activity.record("tool_completed", { toolName });
      } catch (error) {
        if (error instanceof ToolConfirmationRequiredError) {
          throw new AssistantServiceError(
            "tool_confirmation",
            error.status,
            error.message,
          );
        }

        if (error instanceof ToolExecutionError) {
          throw new AssistantServiceError(
            "tool_execution",
            error.status,
            error.message,
          );
        }

        throw new AssistantServiceError(
          "tool_execution",
          502,
          "The selected tool could not complete.",
        );
      }
    }
  }

  throw new AssistantServiceError(
    "tool_limit",
    502,
    "Jarvis reached its safe tool-use limit. Please try again.",
  );
}