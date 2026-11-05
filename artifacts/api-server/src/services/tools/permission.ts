import type {
  ToolExecutionContext,
  ToolPermission,
  ToolPermissionDecision,
  TrustedToolAuthorization,
} from "./types";

const permissions = new Set<ToolPermission>([
  "safe",
  "confirmation_required",
  "privileged",
]);

export function isToolPermission(value: unknown): value is ToolPermission {
  return typeof value === "string" && permissions.has(value as ToolPermission);
}

function trustedAuthorization(
  value: unknown,
): TrustedToolAuthorization | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  const authorization = value as Record<string, unknown>;
  if (
    Object.keys(authorization).some(
      (key) => key !== "confirmationGranted" && key !== "privilegedGranted",
    )
  ) {
    return undefined;
  }
  if (
    (authorization.confirmationGranted !== undefined &&
      authorization.confirmationGranted !== true) ||
    (authorization.privilegedGranted !== undefined &&
      authorization.privilegedGranted !== true)
  ) {
    return undefined;
  }
  return authorization as TrustedToolAuthorization;
}

/** Evaluates only registered policy and application-owned execution context. */
export function evaluatePermission(
  permission: ToolPermission,
  context: ToolExecutionContext,
): ToolPermissionDecision {
  const authorization = trustedAuthorization(context.authorization);
  if (permission === "safe") return "allow";
  if (permission === "confirmation_required") {
    return authorization?.confirmationGranted === true
      ? "allow"
      : "confirmation_required";
  }
  return authorization?.privilegedGranted === true ? "allow" : "deny";
}
