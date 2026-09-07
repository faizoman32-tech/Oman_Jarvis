import type {
  AssistantProviderMessage,
  DeepSeekCompletion,
  ProviderToolDefinition,
  ProviderToolCall,
} from "./types";

export type DeepSeekFailureKind =
  | "missing_key"
  | "timeout"
  | "upstream"
  | "empty_response"
  | "network";

export class DeepSeekError extends Error {
  readonly kind: DeepSeekFailureKind;
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    kind: DeepSeekFailureKind,
    status: number,
    message: string,
    retryable = false,
  ) {
    super(message);
    this.name = "DeepSeekError";
    this.kind = kind;
    this.status = status;
    this.retryable = retryable;
  }
}

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const DEEPSEEK_TIMEOUT_MS = 12_000;
const MAX_ATTEMPTS = 3;

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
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

function getUpstreamError(status: number): DeepSeekError {
  if (status === 401 || status === 403) {
    return new DeepSeekError(
      "upstream",
      502,
      "DeepSeek rejected the server request. Please check the configured API key.",
    );
  }

  if (status === 402) {
    return new DeepSeekError(
      "upstream",
      503,
      "DeepSeek is currently unavailable for this account.",
    );
  }

  if (status === 429) {
    return new DeepSeekError(
      "upstream",
      429,
      "DeepSeek is busy right now. Please try again shortly.",
      true,
    );
  }

  return new DeepSeekError(
    "upstream",
    502,
    "DeepSeek is unavailable right now. Please try again.",
    isRetryableStatus(status),
  );
}

async function requestOnce(
  messages: AssistantProviderMessage[],
  apiKey: string,
  tools: ProviderToolDefinition[],
  signal?: AbortSignal,
): Promise<DeepSeekCompletion> {
  const controller = new AbortController();
  const abortFromParent = () => controller.abort();
  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener("abort", abortFromParent, { once: true });
  }
  const timeout = setTimeout(() => controller.abort(), DEEPSEEK_TIMEOUT_MS);

  try {
    const response = await fetch(DEEPSEEK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages,
        ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
        temperature: 0.7,
        max_tokens: 700,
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
      throw new DeepSeekError(
        "empty_response",
        502,
        "DeepSeek returned no usable response.",
      );
    }

    return { content, toolCalls };
  } catch (error) {
    if (error instanceof DeepSeekError) {
      throw error;
    }

    if (error instanceof DOMException && error.name === "AbortError") {
      throw new DeepSeekError(
        "timeout",
        504,
        "DeepSeek took too long to respond. Please try again.",
        true,
      );
    }

    throw new DeepSeekError(
      "network",
      502,
      "Jarvis could not reach DeepSeek. Please try again.",
      true,
    );
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortFromParent);
  }
}

export async function requestDeepSeekCompletion(
  messages: AssistantProviderMessage[],
  apiKey: string | undefined,
  tools: ProviderToolDefinition[] = [],
  signal?: AbortSignal,
): Promise<DeepSeekCompletion> {
  const normalizedApiKey = apiKey?.trim();
  if (!normalizedApiKey) {
    throw new DeepSeekError(
      "missing_key",
      503,
      "Jarvis is not configured yet. Please add the DeepSeek API key.",
    );
  }

  let lastError: DeepSeekError | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await requestOnce(messages, normalizedApiKey, tools, signal);
    } catch (error) {
      const failure =
        error instanceof DeepSeekError
          ? error
          : new DeepSeekError(
              "network",
              502,
              "Jarvis could not reach DeepSeek. Please try again.",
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
    new DeepSeekError(
      "network",
      502,
      "Jarvis could not reach DeepSeek. Please try again.",
    )
  );
}