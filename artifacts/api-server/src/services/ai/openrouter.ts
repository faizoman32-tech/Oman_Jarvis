import type {
  AssistantProviderMessage,
  ProviderCompletion,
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

function createOpenRouterTransport(
  apiKey: string,
  model: string,
): ProviderTransport {
  return async (
    messages: AssistantProviderMessage[],
    tools: ProviderToolDefinition[],
    signal?: AbortSignal,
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
          messages,
          ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
          reasoning: { effort: "low" },
          temperature: 0.7,
          max_tokens: 8192,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.text();
        throw getUpstreamError(response.status);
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

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        return await this.transport(messages, tools, signal);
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

        if (!failure.retryable || attempt === MAX_ATTEMPTS) {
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
