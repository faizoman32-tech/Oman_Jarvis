import type {
  AIProvider,
  AssistantProviderMessage,
  ProviderCompletion,
  ProviderCompletionOptions,
  ProviderToolDefinition,
} from "./types";

export type ProviderFailureKind =
  | "missing_key"
  | "invalid_model"
  | "timeout"
  | "upstream"
  | "empty_response"
  | "refused"
  | "network";

export class ProviderError extends Error {
  readonly kind: ProviderFailureKind;
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    kind: ProviderFailureKind,
    status: number,
    message: string,
    retryable = false,
  ) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    this.status = status;
    this.retryable = retryable;
  }
}

export type ProviderTransport = (
  messages: AssistantProviderMessage[],
  tools: ProviderToolDefinition[],
  signal?: AbortSignal,
  options?: ProviderCompletionOptions,
) => Promise<ProviderCompletion>;

export type { AIProvider };