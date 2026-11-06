import type {
  AssistantProviderMessage,
  ProviderCompletion,
  ProviderCompletionOptions,
  ProviderToolCall,
  ProviderToolDefinition,
  AIProvider,
} from "./types";
import { ProviderError, type ProviderTransport } from "./provider";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_OPENROUTER_MODEL =
  "nvidia/nemotron-3-ultra-550b-a55b:free";
const OPENROUTER_TIMEOUT_MS = 150_000;
const MAX_ATTEMPTS = 2;

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      new DOMException("The operation was aborted.", "AbortError"),
    );
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timeout);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function getUpstreamError(status: number): ProviderError {
  if (status === 401 || status === 403) {
    return new ProviderError(
      "upstream",
      502,
      "OpenRouter rejected the server request. Please check the configured API key.",
    );
  }

  if (status === 402) {
    return new ProviderError(
      "upstream",
      503,
      "The selected OpenRouter model is unavailable without paid credits.",
    );
  }

  if (status === 429) {
    return new ProviderError(
      "upstream",
      429,
      "The OpenRouter free-tier limit was reached. Please try again shortly.",
      true,
    );
  }

  return new ProviderError(
    "upstream",
    502,
    "OpenRouter is unavailable right now. Please try again.",
    isRetryableStatus(status),
  );
}

type StreamedToolCall = { id?: string; name: string; arguments: string };

type StreamChunk = {
  error?: { code?: unknown; message?: unknown };
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
};

/**
 * Reads an OpenRouter (OpenAI-compatible) server-sent event stream. Text pieces are
 * passed to onDelta as they arrive; tool-call fragments are joined by their index.
 */
export async function readOpenRouterStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (text: string) => void,
): Promise<ProviderCompletion> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  const toolCalls = new Map<number, StreamedToolCall>();

  const handleData = (data: string): boolean => {
    if (data === "[DONE]") return true;
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(data) as StreamChunk;
    } catch {
      return false;
    }
    if (chunk.error) {
      const code = typeof chunk.error.code === "number" ? chunk.error.code : 502;
      throw getUpstreamError(code);
    }
    const delta = chunk.choices?.[0]?.delta;
    if (typeof delta?.content === "string" && delta.content.length > 0) {
      content += delta.content;
      onDelta(delta.content);
    }
    for (const fragment of delta?.tool_calls ?? []) {
      const index = typeof fragment.index === "number" ? fragment.index : 0;
      const current = toolCalls.get(index) ?? { name: "", arguments: "" };
      if (fragment.id) current.id = fragment.id;
      if (fragment.function?.name) current.name += fragment.function.name;
      if (fragment.function?.arguments) current.arguments += fragment.function.arguments;
      toolCalls.set(index, current);
    }
    return false;
  };

  let finished = false;
  while (!finished) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.startsWith("data:") && handleData(line.slice(5).trim())) {
        finished = true;
        break;
      }
      newline = buffer.indexOf("\n");
    }
    if (done) {
      const last = buffer.trim();
      if (!finished && last.startsWith("data:")) handleData(last.slice(5).trim());
      break;
    }
  }
  if (finished) await reader.cancel().catch(() => undefined);

  const calls: ProviderToolCall[] = [...toolCalls.entries()]
    .sort(([left], [right]) => left - right)
    .filter(([, call]) => call.id && call.name)
    .map(([, call]) => ({
      id: call.id!,
      type: "function" as const,
      function: { name: call.name, arguments: call.arguments || "{}" },
    }));
  const text = content.trim();
  if (!text && calls.length === 0) {
    throw new ProviderError("empty_response", 502, "OpenRouter returned no usable response.", true);
  }
  return { content: text || null, toolCalls: calls };
}

function createOpenRouterTransport(
  apiKey: string,
  model: string,
): ProviderTransport {
  return async (
    messages: AssistantProviderMessage[],
    tools: ProviderToolDefinition[],
    signal?: AbortSignal,
    options?: ProviderCompletionOptions,
  ): Promise<ProviderCompletion> => {
    const controller = new AbortController();
    const abortFromParent = () => controller.abort();

    if (signal?.aborted) {
      controller.abort();
    } else {
      signal?.addEventListener("abort", abortFromParent, { once: true });
    }

    const timeout = setTimeout(
      () => controller.abort(),
      OPENROUTER_TIMEOUT_MS,
    );

    try {
      const response = await fetch(OPENROUTER_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          // providerContent belongs to other providers; OpenRouter gets plain messages.
          messages: messages.map(({ providerContent: _providerContent, ...message }) => message),
          ...(tools.length > 0 ? { tools, tool_choice: options?.toolChoice ?? "auto" } : {}),
          reasoning: { effort: "low" },
          temperature: 0.7,
          max_tokens: 8192,
          ...(options?.onDelta ? { stream: true } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.text();
        throw getUpstreamError(response.status);
      }

      if (options?.onDelta) {
        if (!response.body) {
          throw new ProviderError("empty_response", 502, "OpenRouter returned no usable response.", true);
        }
        return await readOpenRouterStream(response.body, options.onDelta);
      }

      const payload = (await response.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: ProviderToolCall[];
          };
        }>;
      };

      const message = payload.choices?.[0]?.message;

      const toolCalls = Array.isArray(message?.tool_calls)
        ? message.tool_calls.filter(
            (toolCall) =>
              toolCall?.type === "function" &&
              typeof toolCall.id === "string" &&
              typeof toolCall.function?.name === "string" &&
              typeof toolCall.function?.arguments === "string",
          )
        : [];

      const content =
        typeof message?.content === "string" ? message.content.trim() : null;

      if (!content && toolCalls.length === 0) {
        throw new ProviderError(
          "empty_response",
          502,
          "OpenRouter returned no usable response.",
          true,
        );
      }

      return { content, toolCalls };
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }

      if (error instanceof DOMException && error.name === "AbortError") {
        throw new ProviderError(
          "timeout",
          504,
          "OpenRouter took too long to respond. Please try again.",
          true,
        );
      }

      throw new ProviderError(
        "network",
        502,
        "Jarvis could not reach OpenRouter. Please try again.",
        true,
      );
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abortFromParent);
    }
  };
}

export class OpenRouterProvider implements AIProvider {
  readonly id = "openrouter";
  readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly transport: ProviderTransport | undefined;

  constructor(
    apiKey: string | undefined,
    model = DEFAULT_OPENROUTER_MODEL,
  ) {
    this.apiKey = apiKey?.trim();
    this.model = model.trim();

    this.transport = this.apiKey
      ? createOpenRouterTransport(this.apiKey, this.model)
      : undefined;
  }

  async complete(
    messages: AssistantProviderMessage[],
    tools: ProviderToolDefinition[],
    signal?: AbortSignal,
    options?: ProviderCompletionOptions,
  ): Promise<ProviderCompletion> {
    if (!this.apiKey) {
      throw new ProviderError(
        "missing_key",
        503,
        "Jarvis is not configured yet. Please add the OpenRouter API key.",
      );
    }

    if (!this.model.endsWith(":free")) {
      throw new ProviderError(
        "invalid_model",
        503,
        "Jarvis is restricted to free OpenRouter models only.",
      );
    }

    if (!this.transport) {
      throw new ProviderError(
        "missing_key",
        503,
        "Jarvis is not configured yet. Please add the OpenRouter API key.",
      );
    }

    let lastError: ProviderError | undefined;
    // Once streamed text has reached the caller, a retry would repeat it.
    let streamedText = false;
    const attemptOptions: ProviderCompletionOptions | undefined = options?.onDelta
      ? {
          ...options,
          onDelta: (text) => {
            streamedText = true;
            options.onDelta?.(text);
          },
        }
      : options;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        return await this.transport(messages, tools, signal, attemptOptions);
      } catch (error) {
        const failure =
          error instanceof ProviderError
            ? error
            : new ProviderError(
                "network",
                502,
                "Jarvis could not reach OpenRouter. Please try again.",
                true,
              );

        lastError = failure;

        if (signal?.aborted) {
          throw failure;
        }

        if (!failure.retryable || attempt === MAX_ATTEMPTS || streamedText) {
          throw failure;
        }

        await wait(250 * attempt, signal);
      }
    }

    throw (
      lastError ??
      new ProviderError(
        "network",
        502,
        "Jarvis could not reach OpenRouter. Please try again.",
      )
    );
  }
}

export function createOpenRouterProvider(
  apiKey = process.env.OPENROUTER_API_KEY,
  model = process.env.OPENROUTER_MODEL ?? DEFAULT_OPENROUTER_MODEL,
): AIProvider {
  return new OpenRouterProvider(apiKey, model);
}

export { DEFAULT_OPENROUTER_MODEL, OPENROUTER_URL };
