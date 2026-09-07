import type { ProviderToolDefinition } from "../ai/types";

export type ToolPermission = "safe" | "confirmation_required";

export type ToolInputSchema<TInput> = {
  description: string;
  jsonSchema: Record<string, unknown>;
  parse: (input: unknown) => TInput;
};

export type ToolExecutionContext = {
  confirmed?: boolean;
};

export type AssistantTool<TInput = unknown, TResult = unknown> = {
  name: string;
  description: string;
  inputSchema: ToolInputSchema<TInput>;
  permission: ToolPermission;
  execute: (input: TInput, context: ToolExecutionContext) => Promise<TResult> | TResult;
};

export type RegisteredToolDefinition = ProviderToolDefinition & {
  permission: ToolPermission;
};