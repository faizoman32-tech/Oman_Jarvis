export type ProviderToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type AssistantProviderMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ProviderToolCall[];
  tool_call_id?: string;
  name?: string;
  /**
   * The provider's own record of an assistant turn (Claude: its content blocks,
   * including thinking), sent back unchanged on later requests. Opaque elsewhere.
   */
  providerContent?: unknown;
};

export type ProviderToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ProviderCompletion = {
  content: string | null;
  toolCalls: ProviderToolCall[];
  /** See AssistantProviderMessage.providerContent. */
  providerContent?: unknown;
};

export type ProviderCompletionOptions = {
  /** "none" keeps the tool definitions visible but tells the model not to call any. */
  toolChoice?: "auto" | "none";
  /** When set, the reply is streamed and each text piece is passed here as it arrives. */
  onDelta?: (text: string) => void;
};

export type AIProvider = {
  readonly id: string;
  readonly model: string;
  complete: (
    messages: AssistantProviderMessage[],
    tools: ProviderToolDefinition[],
    signal?: AbortSignal,
    options?: ProviderCompletionOptions,
  ) => Promise<ProviderCompletion>;
};