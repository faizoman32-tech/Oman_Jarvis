import { codingTools } from "./coding-agent";
import { calculatorTool } from "./calculator";
import { getCurrentTimeTool } from "./get-current-time";
import { forgetMemoryTool, rememberMemoryTool } from "./memory-tools";
import { ToolRegistry } from "./registry";
import { developmentConfirmationTestTool } from "./development-confirmation";
import { isWebSearchConfigured, webSearchTool } from "./web-search";
import { fileOpsTool } from "./file-ops";
import { operationalTools } from "./operational-tools";
import { documentTools } from "./document-tools";
import { documentAiTools } from "./document-ai-tools";
import { isTelegramNotifyConfigured, telegramNotifyTool } from "./telegram-notify";
import { googleTools, isGoogleConfigured } from "./google-tools";
import { browserTools } from "../browser/tools";

export const DEVELOPMENT_APPROVAL_TEST_ENABLED =
  process.env.JARVIS_DEVELOPMENT_APPROVAL_TEST === "1";

export function createToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(calculatorTool);
  registry.register(getCurrentTimeTool);
  registry.register(rememberMemoryTool);
  registry.register(forgetMemoryTool);
  // Only offer web search to the model when a search provider key is configured;
  // otherwise the model answers from its own knowledge instead of failing a tool call.
  if (isWebSearchConfigured()) {
    registry.register(webSearchTool);
  }
  registry.register(fileOpsTool);
  for (const tool of codingTools) registry.register(tool);
  for (const tool of operationalTools) registry.register(tool);
  for (const tool of documentTools) registry.register(tool);
  for (const tool of documentAiTools) registry.register(tool);
  for (const tool of browserTools) registry.register(tool);
  // Offered only when the Telegram bot is configured.
  if (isTelegramNotifyConfigured()) {
    registry.register(telegramNotifyTool);
  }
  // Gmail and Sheets tools are offered only when Google is configured; each call
  // still needs the owner's own connected Google account.
  if (isGoogleConfigured()) {
    for (const tool of googleTools) registry.register(tool);
  }
  if (DEVELOPMENT_APPROVAL_TEST_ENABLED) {
    registry.register(developmentConfirmationTestTool);
  }
  return registry;
}

export {
  ToolConfirmationRequiredError,
  ToolExecutionError,
  ToolRegistry,
} from "./registry";
export { ToolHandlerError } from "./types";
export { evaluatePermission } from "./permission";
export type {
  AssistantTool,
  ToolExecutionResult,
  ToolExecutionContext,
  ToolInputSchema,
  ToolPermission,
  ToolPermissionDecision,
  TrustedToolAuthorization,
  ToolTrace,
} from "./types";
