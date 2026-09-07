import { getCurrentTimeTool } from "./get-current-time";
import { ToolRegistry } from "./registry";

export function createToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(getCurrentTimeTool);
  return registry;
}

export {
  ToolConfirmationRequiredError,
  ToolExecutionError,
  ToolRegistry,
} from "./registry";
export type {
  AssistantTool,
  ToolExecutionContext,
  ToolInputSchema,
  ToolPermission,
} from "./types";