import type { ProviderToolDefinition } from "../ai/types";
import type {
  AssistantTool,
  RegisteredToolDefinition,
  ToolExecutionContext,
  ToolExecutionMetadata,
  ToolExecutionResult,
  ToolErrorCode,
  ToolPermissionDecision,
  ToolApprovalPreview,
} from "./types";
import { ToolHandlerError } from "./types";
import { randomUUID } from "node:crypto";
import { evaluatePermission, isToolPermission } from "./permission";

export const DEFAULT_TOOL_TIMEOUT_MS = 10_000;

export type ResolvedToolAction = {
  tool: AssistantTool;
  input: unknown;
  permissionDecision: ToolPermissionDecision;
  preview?: ToolApprovalPreview;
};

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
    if (!isToolPermission(tool.permission)) {
      throw new Error(`Tool "${tool.name}" must declare a valid permission.`);
    }
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered.`);
    }
    if (tool.permission === "confirmation_required" && !tool.approvalPreview) {
      throw new Error(`Confirmation tool "${tool.name}" must provide an approval preview.`);
    }
    this.tools.set(tool.name, tool);
  }

  resolveAction(
    name: string,
    rawInput: unknown,
    context: ToolExecutionContext = {},
  ): { ok: true; action: ResolvedToolAction } | { ok: false; code: ToolErrorCode; message: string } {
    const tool = this.get(name);
    if (!tool) return { ok: false, code: "unknown_tool", message: "Jarvis selected an unavailable tool." };
    try {
      const input = tool.inputSchema.parse(rawInput);
      const permissionDecision = evaluatePermission(tool.permission, context);
      return {
        ok: true,
        action: {
          tool,
          input,
          permissionDecision,
          ...(tool.approvalPreview ? { preview: tool.approvalPreview(input) } : {}),
        },
      };
    } catch {
      return { ok: false, code: "invalid_arguments", message: "Jarvis selected invalid tool input." };
    }
  }

  get(name: string): AssistantTool | undefined {
    return this.tools.get(name);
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

  private trace(
    context: ToolExecutionContext,
    event: Parameters<NonNullable<ToolExecutionContext["onTrace"]>>[0]["event"],
    metadata: ToolExecutionMetadata,
    tool: string,
    errorCode?: ToolErrorCode,
  ): void {
    try {
      context.onTrace?.({
        event,
        traceId: metadata.traceId,
        tool,
        permission: metadata.permission,
        permissionDecision: metadata.permissionDecision,
        durationMs: metadata.durationMs,
        errorCode,
      });
    } catch {
      // Logging must never alter tool execution.
    }
  }

  private failure(
    tool: string,
    code: ToolErrorCode,
    message: string,
    metadata: ToolExecutionMetadata,
  ): ToolExecutionResult {
    return { ok: false, tool, error: { code, message }, metadata };
  }

  private timeoutFor(tool: AssistantTool): number {
    return tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  }

  async execute(
    name: string,
    rawInput: unknown,
    context: ToolExecutionContext = {},
  ): Promise<ToolExecutionResult> {
    const startedAt = Date.now();
    const traceId = context.traceId ?? randomUUID();
    const tool = this.get(name);
    if (!tool) {
      const metadata = { traceId, durationMs: Date.now() - startedAt };
      this.trace(context, "tool_execution_failed", metadata, name, "unknown_tool");
      return this.failure(
        name,
        "unknown_tool",
        "Jarvis selected an unavailable tool.",
        metadata,
      );
    }

    let permissionDecision: ToolExecutionMetadata["permissionDecision"];
    const metadata = () => ({
      traceId,
      durationMs: Date.now() - startedAt,
      permission: tool.permission,
      ...(permissionDecision ? { permissionDecision } : {}),
    });
    this.trace(context, "tool_resolved", metadata(), tool.name);

    let input: unknown;
    try {
      input = tool.inputSchema.parse(rawInput);
    } catch {
      const result = this.failure(
        tool.name,
        "invalid_arguments",
        "Jarvis selected invalid tool input.",
        metadata(),
      );
      this.trace(
        context,
        "tool_validation_failed",
        result.metadata,
        tool.name,
        "invalid_arguments",
      );
      return result;
    }

    this.trace(context, "tool_validated", metadata(), tool.name);

    permissionDecision = evaluatePermission(tool.permission, context);
    if (permissionDecision !== "allow") {
      const code = permissionDecision === "confirmation_required"
        ? "approval_required"
        : "permission_denied";
      const result = this.failure(
        tool.name,
        code,
        permissionDecision === "confirmation_required"
          ? "This action needs your confirmation before it can run."
          : "Jarvis is not authorized to run this tool.",
        metadata(),
      );
      this.trace(
        context,
        "tool_permission_denied",
        result.metadata,
        tool.name,
        code,
      );
      return result;
    }

    this.trace(context, "tool_authorized", metadata(), tool.name);
    if (context.signal?.aborted) {
      const result = this.failure(
        tool.name,
        "tool_cancelled",
        "Tool execution was cancelled before it started.",
        metadata(),
      );
      this.trace(context, "tool_cancelled", result.metadata, tool.name, "tool_cancelled");
      return result;
    }

    const controller = new AbortController();
    let callerCancelled = false;
    const abortForCaller = () => {
      callerCancelled = true;
      controller.abort();
    };
    context.signal?.addEventListener("abort", abortForCaller, { once: true });
    const executionContext: ToolExecutionContext = {
      ...context,
      traceId,
      toolName: tool.name,
      permission: tool.permission,
      signal: controller.signal,
    };
    const timeoutMs = this.timeoutFor(tool);
    this.trace(context, "tool_execution_started", metadata(), tool.name);
    try {
      const handler = Promise.resolve(tool.execute(input, executionContext));
      // A timed-out JavaScript handler may continue if it ignores AbortSignal.
      // HAND returns the timeout result but never reports that late work was stopped.
      handler.catch(() => undefined);
      const interrupted = new Promise<"timeout" | "cancelled">((resolve) => {
        const timeout = setTimeout(() => {
          controller.abort();
          resolve("timeout");
        }, timeoutMs);
        const cancel = () => {
          clearTimeout(timeout);
          controller.abort();
          resolve("cancelled");
        };
        context.signal?.addEventListener("abort", cancel, { once: true });
        handler.finally(() => {
          clearTimeout(timeout);
          context.signal?.removeEventListener("abort", cancel);
        }).catch(() => undefined);
      });
      const outcome = await Promise.race([
        handler.then((data) => ({ kind: "success" as const, data })),
        interrupted.then((kind) => ({ kind })),
      ]);

      if (outcome.kind !== "success" || callerCancelled) {
        const cancelled = outcome.kind === "cancelled" || callerCancelled;
        const code = cancelled ? "tool_cancelled" : "tool_timeout";
        const result = this.failure(
          tool.name,
          code,
          cancelled ? "Tool execution was cancelled." : "Tool execution timed out.",
          metadata(),
        );
        this.trace(
          context,
          cancelled ? "tool_cancelled" : "tool_timed_out",
          result.metadata,
          tool.name,
          code,
        );
        return result;
      }

      const result: ToolExecutionResult = {
        ok: true,
        tool: tool.name,
        data: outcome.data,
        metadata: metadata(),
      };
      this.trace(context, "tool_execution_succeeded", result.metadata, tool.name);
      return result;
    } catch (error) {
      const code =
        error instanceof ToolHandlerError ? error.code : "execution_failed";
      const message =
        error instanceof ToolHandlerError
          ? error.message
          : "The selected tool could not complete.";
      const result = this.failure(tool.name, code, message, metadata());
      this.trace(
        context,
        "tool_execution_failed",
        result.metadata,
        tool.name,
        code,
      );
      return result;
    } finally {
      context.signal?.removeEventListener("abort", abortForCaller);
    }
  }
}
