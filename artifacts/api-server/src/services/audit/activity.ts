export type ActivityEvent =
  | "assistant_request"
  | "tool_requested"
  | "tool_completed"
  | "assistant_completed"
  | "assistant_failed";

export type ActivityLogger = {
  record: (
    event: ActivityEvent,
    metadata?: { toolName?: string; permission?: string; status?: number },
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
        ...(typeof metadata.status === "number"
          ? { status: metadata.status }
          : {}),
      };
      log.info(safeMetadata, "Jarvis activity");
    },
  };
}