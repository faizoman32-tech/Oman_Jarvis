export type ActivityEvent =
  | "assistant_request"
  | "tool_requested"
  | "tool_resolved"
  | "tool_validated"
  | "tool_validation_failed"
  | "tool_authorized"
  | "tool_permission_denied"
  | "tool_execution_started"
  | "tool_execution_succeeded"
  | "tool_execution_failed"
  | "tool_timed_out"
  | "tool_cancelled"
  | "tool_completed"
  | "tool_failed_recoverable"
  | "tool_duplicate_skipped"
  | "tool_result_truncated"
  | "tool_budget_reached"
  | "memory_failed"
  | "memory_recalled"
  | "history_loaded"
  | "assistant_completed"
  | "assistant_failed"
  | "approval_created"
  | "approval_approved"
  | "approval_rejected"
  | "approval_executing"
  | "approval_executed"
  | "approval_failed";

export type ActivityLogger = {
  record: (
    event: ActivityEvent,
    metadata?: {
      toolName?: string;
      permission?: string;
      permissionDecision?: string;
      status?: number;
      traceId?: string;
      durationMs?: number;
      errorCode?: string;
    },
  ) => void;
};

type LogWriter = {
  info: (metadata: Record<string, unknown>, message: string) => void;
  warn: (metadata: Record<string, unknown>, message: string) => void;
};

export function createActivityLogger(log: LogWriter): ActivityLogger {
  return {
    record(event, metadata = {}) {
      const safeMetadata = {
        event,
        ...(metadata.toolName ? { toolName: metadata.toolName } : {}),
        ...(metadata.permission ? { permission: metadata.permission } : {}),
        ...(metadata.permissionDecision
          ? { permissionDecision: metadata.permissionDecision }
          : {}),
        ...(metadata.traceId ? { traceId: metadata.traceId } : {}),
        ...(typeof metadata.durationMs === "number"
          ? { durationMs: metadata.durationMs }
          : {}),
        ...(metadata.errorCode ? { errorCode: metadata.errorCode } : {}),
        ...(typeof metadata.status === "number"
          ? { status: metadata.status }
          : {}),
      };
      log.info(safeMetadata, "Jarvis activity");
    },
  };
}
