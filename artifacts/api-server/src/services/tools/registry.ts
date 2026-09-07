import type { ProviderToolDefinition } from "../ai/types";
import type {
  AssistantTool,
  RegisteredToolDefinition,
  ToolExecutionContext,
} from "./types";

export class ToolExecutionError extends Error {
  readonly status = 502;

  constructor(message: string) {
    super(message);
    this.name = "ToolExecutionError";
  }
}

export class ToolConfirmationRequiredError extends Error {
  readonly status = 409;

  constructor() {
    super("This action needs your confirmation before it can run.");
    this.name = "ToolConfirmationRequiredError";
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, AssistantTool>();

  register(tool: AssistantTool): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered.`);
    }
    this.tools.set(tool.name, tool);
  }

  getProviderDefinitions(): ProviderToolDefinition[] {
    return [...this.tools.values()].map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema.jsonSchema,
      },
    }));
  }

  getRegisteredDefinitions(): RegisteredToolDefinition[] {
    return [...this.tools.values()].map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema.jsonSchema,
      },
      permission: tool.permission,
    }));
  }

  async execute(
    name: string,
    rawInput: unknown,
    context: ToolExecutionContext = {},
  ): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new ToolExecutionError("Jarvis selected an unavailable tool.");
    }

    if (tool.permission === "confirmation_required" && context.confirmed !== true) {
      throw new ToolConfirmationRequiredError();
    }

    let input: unknown;
    try {
      input = tool.inputSchema.parse(rawInput);
    } catch {
      throw new ToolExecutionError("Jarvis selected invalid tool input.");
    }

    try {
      return await tool.execute(input, context);
    } catch {
      throw new ToolExecutionError("The selected tool could not complete.");
    }
  }
}