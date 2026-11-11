import type { ProviderToolDefinition } from "../ai/types";
import type { PersistentMemoryStore } from "../memory";

export type ToolPermission =
  | "safe"
  | "confirmation_required"
  | "privileged";

export type ToolPermissionDecision =
  | "allow"
  | "confirmation_required"
  | "deny";

/**
 * Application-owned authorization state. This is never derived from model
 * tool arguments; future approval UI may create it after a user action.
 */
export type TrustedToolAuthorization = Readonly<{
  confirmationGranted?: true;
  privilegedGranted?: true;
}>;

export type ToolErrorCode =
  | "unknown_tool"
  | "invalid_arguments"
  | "approval_required"
  | "permission_denied"
  | "division_by_zero"
  | "tool_timeout"
  | "tool_cancelled"
  | "execution_failed";

export class ToolHandlerError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolHandlerError";
  }
}

export type ToolExecutionMetadata = {
  traceId: string;
  durationMs: number;
  permission?: ToolPermission;
  permissionDecision?: ToolPermissionDecision;
};

export type ToolExecutionResult<TResult = unknown> =
  | {
      ok: true;
      tool: string;
      data: TResult;
      metadata: ToolExecutionMetadata;
    }
  | {
      ok: false;
      tool: string;
      error: {
        code: ToolErrorCode;
        message: string;
      };
      metadata: ToolExecutionMetadata;
    };

export type ToolTraceEvent =
  | "tool_resolved"
  | "tool_validated"
  | "tool_validation_failed"
  | "tool_authorized"
  | "tool_permission_denied"
  | "tool_execution_started"
  | "tool_execution_succeeded"
  | "tool_execution_failed"
  | "tool_timed_out"
  | "tool_cancelled";

export type ToolTrace = {
  event: ToolTraceEvent;
  traceId: string;
  tool: string;
  permission?: ToolPermission;
  permissionDecision?: ToolPermissionDecision;
  durationMs?: number;
  errorCode?: ToolErrorCode;
};

export type ToolInputSchema<TInput> = {
  description: string;
  jsonSchema: Record<string, unknown>;
  parse: (input: unknown) => TInput;
};

export type ToolApprovalPreview = {
  title: string;
  summary: string;
};

export type ToolExecutionContext = {
  /** A HAND-generated ID that correlates one registered tool execution. */
  traceId?: string;
  /** The resolved, registered tool name. */
  toolName?: string;
  /** The resolved permission for this execution. */
  permission?: ToolPermission;
  /** Cooperative cancellation only; handlers must observe this signal themselves. */
  signal?: AbortSignal;
  /** Trusted application state; never populated from model tool arguments. */
  authorization?: TrustedToolAuthorization;
  memory?: PersistentMemoryStore;
  /**
   * Whose records a tool may read or write, set by the app from the authenticated
   * request. Never derived from model arguments.
   */
  scope?: Readonly<{
    /** Owner of facts and operational records. */
    ownerKey: string;
    /** Owner of conversations and Jarvis's task runs. */
    clientOwnerKey: string;
    conversationId?: string;
    runId?: string;
  }>;
  onTrace?: (trace: ToolTrace) => void;
};

export type AssistantTool<TInput = unknown, TResult = unknown> = {
  name: string;
  description: string;
  inputSchema: ToolInputSchema<TInput>;
  permission: ToolPermission;
  /** Required for confirmation tools; never derive this from raw model arguments. */
  approvalPreview?: (input: TInput) => ToolApprovalPreview;
  /** Maximum time HAND waits for a cooperative handler result. */
  timeoutMs?: number;
  execute: (input: TInput, context: ToolExecutionContext) => Promise<TResult> | TResult;
};

export type RegisteredToolDefinition = ProviderToolDefinition & {
  permission: ToolPermission;
};
