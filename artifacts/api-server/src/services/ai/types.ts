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
};

export type AIProvider = {
  readonly id: string;
  readonly model: string;
  complete: (
    messages: AssistantProviderMessage[],
    tools: ProviderToolDefinition[],
    signal?: AbortSignal,
  ) => Promise<ProviderCompletion>;
};