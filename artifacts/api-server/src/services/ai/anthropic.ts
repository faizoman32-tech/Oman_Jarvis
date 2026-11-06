import Anthropic from "@anthropic-ai/sdk";
import type {
  AIProvider,
  AssistantProviderMessage,
  ProviderCompletion,
  ProviderCompletionOptions,
  ProviderToolCall,
  ProviderToolDefinition,
} from "./types";
import { ProviderError } from "./provider";

type BetaMessage = Anthropic.Beta.BetaMessage;
type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaContentBlock = Anthropic.Beta.BetaContentBlock;
type BetaContentBlockParam = Anthropic.Beta.BetaContentBlockParam;
type BetaToolResultBlockParam = Anthropic.Beta.BetaToolResultBlockParam;
type BetaTool = Anthropic.Beta.BetaTool;
type StreamParams = Anthropic.Beta.MessageCreateParamsStreaming;

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
const ANTHROPIC_TIMEOUT_MS = 150_000;
const MAX_TOKENS = 16_000;
const STREAM_MAX_TOKENS = 64_000;

/** Models that accept server-side refusal fallbacks in the `"default"` form. */
const SERVER_FALLBACK_MODELS = new Set([
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
  "claude-fable-5-1",
  "claude-fable-5",
]);
const SERVER_FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Models that accept `role: "system"` messages after the conversation has started. */
const MID_CONVERSATION_SYSTEM_MODELS = new Set([
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Content blocks a previous Claude turn returned, kept so they can be sent back unchanged. */
function isStoredContent(value: unknown): value is BetaContentBlockParam[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every((block) => isRecord(block) && typeof block.type === "string");
}

function parseToolInput(argumentsJson: string): unknown {
  try {
    const parsed: unknown = JSON.parse(argumentsJson || "{}");
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isFailedToolResult(content: string | null): boolean {
  if (!content) return false;
  try {
    const parsed: unknown = JSON.parse(content);
    return isRecord(parsed) && parsed.ok === false;
  } catch {
    return false;
  }
}

function assistantContent(message: AssistantProviderMessage): BetaContentBlockParam[] {
  // Claude's own turns go back exactly as returned (thinking blocks included):
  // the API checks that the conversation it reasoned over is unchanged.
  if (isStoredContent(message.providerContent)) return message.providerContent;
  const blocks: BetaContentBlockParam[] = [];
  if (message.content) blocks.push({ type: "text", text: message.content });
  for (const call of message.tool_calls ?? []) {
    blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input: parseToolInput(call.function.arguments) });
  }
  return blocks;
}

function appendToUserTurn(messages: BetaMessageParam[], block: BetaContentBlockParam, mergeWith: (blocks: BetaContentBlockParam[]) => boolean): void {
  const last = messages.at(-1);
  if (last?.role === "user" && Array.isArray(last.content) && mergeWith(last.content as BetaContentBlockParam[])) {
    (last.content as BetaContentBlockParam[]).push(block);
    return;
  }
  messages.push({ role: "user", content: [block] });
}

/**
 * Converts Jarvis's provider-neutral conversation into a Messages API request.
 * Leading system messages become the top-level system prompt; later ones stay in
 * place as system messages (or, on models without them, a text block in the user
 * turn), so the history is only ever appended to. Consecutive tool results are
 * returned together in one user turn.
 */
export function toAnthropicConversation(
  messages: AssistantProviderMessage[],
  model: string,
): { system?: string; messages: BetaMessageParam[] } {
  const system: string[] = [];
  let index = 0;
  while (index < messages.length && messages[index]!.role === "system") {
    if (messages[index]!.content) system.push(messages[index]!.content!);
    index += 1;
  }

  const converted: BetaMessageParam[] = [];
  for (; index < messages.length; index += 1) {
    const message = messages[index]!;
    switch (message.role) {
      case "system": {
        if (!message.content) break;
        if (MID_CONVERSATION_SYSTEM_MODELS.has(model)) {
          converted.push({ role: "system", content: message.content });
        } else {
          appendToUserTurn(converted, { type: "text", text: `[Instruction from the Jarvis app] ${message.content}` }, () => true);
        }
        break;
      }
      case "user":
        converted.push({ role: "user", content: message.content ?? "" });
        break;
      case "assistant": {
        const content = assistantContent(message);
        if (content.length > 0) converted.push({ role: "assistant", content });
        break;
      }
      case "tool": {
        const result: BetaToolResultBlockParam = {
          type: "tool_result",
          tool_use_id: message.tool_call_id ?? "",
          content: message.content ?? "",
          ...(isFailedToolResult(message.content) ? { is_error: true } : {}),
        };
        appendToUserTurn(converted, result, (blocks) => blocks.every((block) => block.type === "tool_result"));
        break;
      }
    }
  }
  return { ...(system.length > 0 ? { system: system.join("\n\n") } : {}), messages: converted };
}

export function toAnthropicTools(tools: ProviderToolDefinition[]): BetaTool[] {
  return tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: { ...tool.function.parameters, type: "object" as const },
  }));
}

/**
 * Turns a Claude response into Jarvis's provider-neutral completion. If a refusal
 * fallback switched models mid-answer, only text survives from before the switch:
 * tool calls and thinking from the declined part are never run or sent back.
 */
export function fromAnthropicMessage(message: BetaMessage): ProviderCompletion {
  if (message.stop_reason === "refusal") {
    throw new ProviderError("refused", 502, "Claude declined to answer this request.");
  }
  let boundary = -1;
  message.content.forEach((block, index) => {
    if (block.type === "fallback") boundary = index;
  });
  const kept: BetaContentBlock[] = message.content.filter(
    (block, index) => index > boundary || block.type === "text",
  );

  const toolCalls: ProviderToolCall[] = [];
  const text: string[] = [];
  for (const block of kept) {
    if (block.type === "text") text.push(block.text);
    if (block.type === "tool_use") {
      toolCalls.push({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) } });
    }
  }
  if (message.stop_reason === "max_tokens" && toolCalls.length > 0) {
    throw new ProviderError("empty_response", 502, "Claude's reply was cut off before its tool request was complete. Please try again.");
  }
  const content = text.join("").trim();
  if (!content && toolCalls.length === 0) {
    throw new ProviderError("empty_response", 502, "Claude returned no usable response.", true);
  }
  return { content: content || null, toolCalls, providerContent: kept };
}

/** Maps SDK errors (most specific first) to Jarvis's provider errors. Never includes the key. */
export function toProviderError(error: unknown, signal?: AbortSignal): ProviderError {
  if (error instanceof ProviderError) return error;
  if (signal?.aborted || error instanceof Anthropic.APIUserAbortError) {
    return new ProviderError("timeout", 504, "The request to Claude was stopped.");
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ProviderError("timeout", 504, "Claude took too long to respond. Please try again.", true);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError("network", 502, "Jarvis could not reach Claude. Please try again.", true);
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError("upstream", 502, "Anthropic rejected the server's API key. Please check ANTHROPIC_API_KEY.");
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ProviderError("upstream", 429, "Claude's rate limit was reached. Please try again shortly.", true);
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new ProviderError("invalid_model", 503, "The configured Claude model is not available to this Anthropic account.");
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new ProviderError("upstream", 502, "Claude rejected the request. Please try again.");
  }
  if (error instanceof Anthropic.APIError) {
    if (error.status === 402) {
      return new ProviderError("upstream", 503, "The Anthropic account has no available credit. Add credit in the Anthropic Console.");
    }
    if (typeof error.status === "number" && error.status >= 500) {
      return new ProviderError("upstream", 502, "Claude is temporarily unavailable. Please try again.", true);
    }
    return new ProviderError("upstream", 502, "Claude could not complete the request. Please try again.");
  }
  return new ProviderError("network", 502, "Jarvis could not reach Claude. Please try again.", true);
}

export class AnthropicProvider implements AIProvider {
  readonly id = "anthropic";
  readonly model: string;
  private readonly client: Anthropic | undefined;

  constructor(apiKey: string | undefined, model = DEFAULT_ANTHROPIC_MODEL, client?: Anthropic) {
    this.model = model.trim();
    const key = apiKey?.trim();
    // The SDK retries connection errors, 408, 409, 429 and 5xx before any output.
    this.client = client ?? (key ? new Anthropic({ apiKey: key, timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: 2 }) : undefined);
  }

  async complete(
    messages: AssistantProviderMessage[],
    tools: ProviderToolDefinition[],
    signal?: AbortSignal,
    options?: ProviderCompletionOptions,
  ): Promise<ProviderCompletion> {
    if (!this.client) {
      throw new ProviderError("missing_key", 503, "Jarvis is not configured to use Claude yet. Add ANTHROPIC_API_KEY to the server environment.");
    }
    const conversation = toAnthropicConversation(messages, this.model);
    const fallback = SERVER_FALLBACK_MODELS.has(this.model);
    const params: Omit<StreamParams, "stream"> = {
      model: this.model,
      max_tokens: options?.onDelta ? STREAM_MAX_TOKENS : MAX_TOKENS,
      messages: conversation.messages,
      ...(conversation.system ? { system: conversation.system } : {}),
      ...(tools.length > 0
        ? { tools: toAnthropicTools(tools), tool_choice: { type: options?.toolChoice === "none" ? "none" as const : "auto" as const } }
        : {}),
      // On a safety decline, the API retries on Anthropic's recommended model.
      ...(fallback ? { fallbacks: "default" as const, betas: [SERVER_FALLBACK_BETA] } : {}),
    };

    try {
      if (options?.onDelta) {
        const onDelta = options.onDelta;
        const stream = this.client.beta.messages.stream(params, { signal });
        stream.on("text", (delta) => onDelta(delta));
        return fromAnthropicMessage(await stream.finalMessage());
      }
      return fromAnthropicMessage(await this.client.beta.messages.create({ ...params, stream: false }, { signal }));
    } catch (error) {
      throw toProviderError(error, signal);
    }
  }
}

export function createAnthropicProvider(
  apiKey = process.env.ANTHROPIC_API_KEY,
  model = process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_ANTHROPIC_MODEL,
): AIProvider {
  return new AnthropicProvider(apiKey, model);
}
