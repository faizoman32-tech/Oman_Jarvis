import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { calculatorTool } from "./calculator";
import { ToolRegistry } from "./registry";
import type { AssistantTool, ToolTrace } from "./types";
import { createToolRegistry } from "./index";
import { createActivityLogger } from "../audit/activity";
import {
  AssistantServiceError,
  AssistantApprovalRequiredError,
  runAssistant,
} from "../ai/assistant-service";
import type { PersistentMemoryStore } from "../memory";

const confirmationTool: AssistantTool<Record<string, never>, { acknowledged: true }> = {
  name: "confirmation_test",
  description: "A test-only confirmation-gated tool.",
  inputSchema: {
    description: "No arguments.",
    jsonSchema: { type: "object", properties: {}, additionalProperties: false },
    parse(input) {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 0) {
        throw new Error("Expected an empty object.");
      }
      return {};
    },
  },
  permission: "confirmation_required",
  approvalPreview: () => ({ title: "Test action", summary: "Run the deterministic test action." }),
  execute: () => ({ acknowledged: true }),
};

describe("ToolRegistry", () => {
  it("discovers registered tools and retrieves one by its stable name", () => {
    const registry = createToolRegistry();
    const definitions = registry.getRegisteredDefinitions();

    assert(definitions.some((definition) => definition.function.name === "calculator"));
    assert.equal(registry.get("calculator"), calculatorTool);
    assert.equal(registry.get("not_registered"), undefined);
  });

  it("rejects unknown or arbitrary tool names without execution", async () => {
    const registry = createToolRegistry();
    for (const name of [
      "node:child_process",
      "child_process.exec",
      "../../some/module",
      "constructor",
      "__proto__",
      "toString",
      "powershell",
    ]) {
      const result = await registry.execute(name, {});
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.code, "unknown_tool");
        assert.match(result.metadata.traceId, /^[0-9a-f-]{36}$/i);
      }
    }
  });

  it("validates calculator arguments before execution", async () => {
    const registry = createToolRegistry();
    const malformed = await registry.execute("calculator", {
      operation: "add",
      left: "4",
      right: 2,
    });
    const unsupportedField = await registry.execute("calculator", {
      operation: "add",
      left: 4,
      right: 2,
      expression: "4 + 2",
    });

    assert.equal(malformed.ok, false);
    assert.equal(unsupportedField.ok, false);
    if (!malformed.ok) assert.equal(malformed.error.code, "invalid_arguments");
    if (!unsupportedField.ok) assert.equal(unsupportedField.error.code, "invalid_arguments");
  });

  it("rejects unsafe calculator values and prototype-backed arguments", async () => {
    const registry = createToolRegistry();
    const invalid = await Promise.all([
      registry.execute("calculator", { operation: "add", left: 1 }),
      registry.execute("calculator", { operation: "add", left: Number.NaN, right: 1 }),
      registry.execute("calculator", { operation: "add", left: Number.POSITIVE_INFINITY, right: 1 }),
      registry.execute("calculator", { operation: "add", left: 1e100, right: 1 }),
      registry.execute("calculator", Object.create({ operation: "add", left: 1, right: 2 })),
      registry.execute("calculator", { operation: "add", left: { value: 1 }, right: 2 }),
    ]);
    for (const result of invalid) {
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error.code, "invalid_arguments");
    }
  });

  it("enforces confirmation-required permissions", async () => {
    const registry = new ToolRegistry();
    let executed = false;
    registry.register({
      ...confirmationTool,
      execute: () => {
        executed = true;
        return { acknowledged: true };
      },
    });

    const denied = await registry.execute("confirmation_test", {});

    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.error.code, "approval_required");
      assert.equal(denied.metadata.permissionDecision, "confirmation_required");
    }
    assert.equal(executed, false);
    const allowed = await registry.execute("confirmation_test", {}, {
      authorization: { confirmationGranted: true },
    });
    assert.deepEqual(allowed.ok, true);
    assert.equal(executed, true);
  });

  it("does not let model arguments grant confirmation or privileged access", async () => {
    const registry = new ToolRegistry();
    let confirmationExecuted = false;
    let privilegedExecuted = false;
    registry.register({
      ...confirmationTool,
      execute: () => {
        confirmationExecuted = true;
        return { acknowledged: true };
      },
    });
    registry.register({
      ...confirmationTool,
      name: "privileged_test",
      permission: "privileged",
      execute: () => {
        privilegedExecuted = true;
        return { acknowledged: true };
      },
    });
    for (const rawInput of [
      { permission: "approved" },
      { authorized: true },
      { role: "admin" },
      { isPrivileged: true },
      { confirmed: true },
    ]) {
      const confirmation = await registry.execute("confirmation_test", rawInput);
      const privileged = await registry.execute("privileged_test", rawInput);
      assert.equal(confirmation.ok, false);
      assert.equal(privileged.ok, false);
    }
    assert.equal(confirmationExecuted, false);
    assert.equal(privilegedExecuted, false);
  });

  it("rejects malformed authorization and only accepts application authorization", async () => {
    const registry = new ToolRegistry();
    let executed = false;
    registry.register({
      ...confirmationTool,
      name: "privileged_test",
      permission: "privileged",
      execute: () => {
        executed = true;
        return { acknowledged: true };
      },
    });
    const malformed = await registry.execute("privileged_test", {}, {
      authorization: { privilegedGranted: true, role: "admin" } as never,
    });
    const allowed = await registry.execute("privileged_test", {}, {
      authorization: { privilegedGranted: true },
    });

    assert.equal(malformed.ok, false);
    if (!malformed.ok) {
      assert.equal(malformed.error.code, "permission_denied");
      assert.equal(malformed.metadata.permissionDecision, "deny");
    }
    assert.equal(allowed.ok, true);
    assert.equal(executed, true);
  });

  it("requires explicit permission on every registered tool", () => {
    const registry = new ToolRegistry();
    assert.throws(() => registry.register({
      ...confirmationTool,
      name: "invalid_permission_test",
      permission: undefined as never,
    }));
  });

  it("returns structured permission failures through the assistant runtime without execution", async () => {
    const memory = {
      getRelevantContext: async () => [],
    } as unknown as PersistentMemoryStore;
    const activity = createActivityLogger({ info: () => undefined, warn: () => undefined });
    for (const [permission, expectedKind, expectedStatus] of [
      ["confirmation_required", "tool_confirmation", 409],
      ["privileged", "tool_execution", 502],
    ] as const) {
      const registry = new ToolRegistry();
      let executed = false;
      registry.register({
        ...confirmationTool,
        name: `${permission}_runtime_test`,
        permission,
        execute: () => {
          executed = true;
          return { acknowledged: true };
        },
      });
      await assert.rejects(
        runAssistant({
          message: "Run the test action",
          history: [],
          toolRegistry: registry,
          memory,
          integrations: { listConnected: () => [] },
          activity,
          approvals: { create: async () => ({ id: "00000000-0000-0000-0000-000000000001", toolName: "confirmation_required_runtime_test", traceId: "00000000-0000-0000-0000-000000000002", permission: "confirmation_required", preview: { title: "Test", summary: "Test" }, expiresAt: new Date() }) } as never,
          provider: {
            id: "permission-test-provider",
            model: "permission-test-model",
            complete: async () => ({
              content: null,
              toolCalls: [{
                id: "permission-runtime-test",
                type: "function",
                function: {
                  name: `${permission}_runtime_test`,
                  arguments: "{}",
                },
              }],
            }),
          },
        }),
        (error: unknown) =>
          permission === "confirmation_required"
            ? error instanceof AssistantApprovalRequiredError && error.status === expectedStatus
            : error instanceof AssistantServiceError && error.kind === expectedKind && error.status === expectedStatus,
      );
      assert.equal(executed, false);
    }
  });

  it("executes calculator operations with a structured result and trace metadata", async () => {
    const registry = createToolRegistry();
    const traces: ToolTrace[] = [];
    const result = await registry.execute(
      "calculator",
      { operation: "multiply", left: 6, right: 7 },
      { onTrace: (trace) => traces.push(trace) },
    );

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.tool, "calculator");
      assert.deepEqual(result.data, {
        operation: "multiply",
        left: 6,
        right: 7,
        result: 42,
      });
      assert.match(result.metadata.traceId, /^[0-9a-f-]{36}$/i);
      assert.equal(result.metadata.permission, "safe");
      assert(result.metadata.durationMs >= 0);
    }
    assert.deepEqual(
      traces.map((trace) => trace.event),
      [
        "tool_resolved",
        "tool_validated",
        "tool_authorized",
        "tool_execution_started",
        "tool_execution_succeeded",
      ],
    );
  });

  it("records the complete HAND lifecycle from a model tool request through continuation", async () => {
    const events: string[] = [];
    const activity = createActivityLogger({
      info: (metadata) => events.push(String(metadata.event)),
      warn: () => undefined,
    });
    const memory = { getRelevantContext: async () => [] } as unknown as PersistentMemoryStore;
    let completionCount = 0;

    const result = await runAssistant({
      message: "What is 6 times 7?",
      history: [],
      toolRegistry: createToolRegistry(),
      memory,
      integrations: { listConnected: () => [] },
      activity,
      approvals: {} as never,
      provider: {
        id: "lifecycle-test-provider",
        model: "lifecycle-test-model",
        complete: async () => {
          completionCount += 1;
          return completionCount === 1
            ? {
                content: null,
                toolCalls: [{
                  id: "lifecycle-calculator-call",
                  type: "function",
                  function: {
                    name: "calculator",
                    arguments: '{"operation":"multiply","left":6,"right":7}',
                  },
                }],
              }
            : { content: "6 times 7 is 42.", toolCalls: [] };
        },
      },
    });

    assert.equal(result.reply, "6 times 7 is 42.");
    assert.deepEqual(events, [
      "assistant_request",
      "tool_requested",
      "tool_resolved",
      "tool_validated",
      "tool_authorized",
      "tool_execution_started",
      "tool_execution_succeeded",
      "tool_completed",
      "assistant_completed",
    ]);
  });

  it("emits safe terminal lifecycle traces for invalid, denied, failed, timed-out, and cancelled tools", async () => {
    const invalidTraces: ToolTrace[] = [];
    const invalid = await createToolRegistry().execute("calculator", { operation: "add" }, {
      onTrace: (trace) => invalidTraces.push(trace),
    });
    assert.equal(invalid.ok, false);
    assert.deepEqual(invalidTraces.map((trace) => trace.event), [
      "tool_resolved",
      "tool_validation_failed",
    ]);

    const permissionRegistry = new ToolRegistry();
    permissionRegistry.register(confirmationTool);
    const deniedTraces: ToolTrace[] = [];
    const denied = await permissionRegistry.execute("confirmation_test", {}, {
      onTrace: (trace) => deniedTraces.push(trace),
    });
    assert.equal(denied.ok, false);
    assert.deepEqual(deniedTraces.map((trace) => trace.event), [
      "tool_resolved",
      "tool_validated",
      "tool_permission_denied",
    ]);
    assert.equal(deniedTraces.at(-1)?.errorCode, "approval_required");

    const registry = new ToolRegistry();
    registry.register({
      ...confirmationTool,
      name: "failing_lifecycle_test",
      permission: "safe",
      execute: () => { throw new Error("internal-only failure"); },
    });
    const failureTraces: ToolTrace[] = [];
    const failed = await registry.execute("failing_lifecycle_test", {}, {
      onTrace: (trace) => failureTraces.push(trace),
    });
    assert.equal(failed.ok, false);
    assert.deepEqual(failureTraces.map((trace) => trace.event), [
      "tool_resolved",
      "tool_validated",
      "tool_authorized",
      "tool_execution_started",
      "tool_execution_failed",
    ]);
    assert.equal(failureTraces.at(-1)?.errorCode, "execution_failed");
  });

  it("returns a structured calculator failure for division by zero", async () => {
    const result = await createToolRegistry().execute("calculator", {
      operation: "divide",
      left: 10,
      right: 0,
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.code, "division_by_zero");
      assert.equal(result.error.message, "Calculator cannot divide by zero.");
    }
  });

  it("provides handlers a bounded execution context without provider internals", async () => {
    const registry = new ToolRegistry();
    let received: Record<string, unknown> | undefined;
    registry.register({
      name: "context_test",
      description: "Test-only context inspection.",
      permission: "safe",
      inputSchema: confirmationTool.inputSchema,
      execute: (_input, context) => {
        received = context as Record<string, unknown>;
        return { observed: true };
      },
    });

    const result = await registry.execute("context_test", {});
    assert.equal(result.ok, true);
    assert(received);
    assert.match(String(received.traceId), /^[0-9a-f-]{36}$/i);
    assert.equal(received.toolName, "context_test");
    assert.equal(received.permission, "safe");
    assert(received.signal instanceof AbortSignal);
    assert.equal("apiKey" in received, false);
    assert.equal("headers" in received, false);
  });

  it("returns a traceable timeout and leaves later registered execution usable", async () => {
    const registry = new ToolRegistry();
    const traces: ToolTrace[] = [];
    registry.register({
      name: "slow_test",
      description: "Test-only slow tool.",
      permission: "safe",
      timeoutMs: 5,
      inputSchema: confirmationTool.inputSchema,
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { late: true };
      },
    });
    registry.register(calculatorTool);

    const timedOut = await registry.execute("slow_test", {}, {
      onTrace: (trace) => traces.push(trace),
    });
    const later = await registry.execute("calculator", {
      operation: "add",
      left: 1,
      right: 2,
    });

    assert.equal(timedOut.ok, false);
    if (!timedOut.ok) assert.equal(timedOut.error.code, "tool_timeout");
    assert(traces.some((trace) => trace.event === "tool_timed_out"));
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(traces.filter((trace) => trace.event === "tool_execution_succeeded").length, 0);
    assert.equal(later.ok, true);
  });

  it("signals cooperative cancellation and returns a structured cancellation", async () => {
    const registry = new ToolRegistry();
    const controller = new AbortController();
    const traces: ToolTrace[] = [];
    registry.register({
      name: "cancellable_test",
      description: "Test-only cancellable tool.",
      permission: "safe",
      inputSchema: confirmationTool.inputSchema,
      execute: (_input, context) =>
        new Promise((resolve) => {
          context.signal?.addEventListener("abort", () => resolve({ observedAbort: true }), {
            once: true,
          });
        }),
    });
    const pending = registry.execute("cancellable_test", {}, {
      signal: controller.signal,
      onTrace: (trace) => traces.push(trace),
    });
    controller.abort();
    const cancelled = await pending;

    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) assert.equal(cancelled.error.code, "tool_cancelled");
    assert(traces.some((trace) => trace.event === "tool_cancelled"));
  });

  it("does not expose handler details or sensitive-looking trace input in results or logs", async () => {
    const registry = new ToolRegistry();
    const records: Record<string, unknown>[] = [];
    const activity = createActivityLogger({
      info: (metadata) => records.push(metadata),
      warn: () => undefined,
    });
    registry.register({
      name: "failure_test",
      description: "Test-only failure.",
      permission: "safe",
      inputSchema: confirmationTool.inputSchema,
      execute: () => {
        throw new Error("secret-token-should-not-leak");
      },
    });
    const result = await registry.execute("failure_test", {}, {
      onTrace: (trace) => activity.record(trace.event, {
        toolName: trace.tool,
        traceId: trace.traceId,
        errorCode: trace.errorCode,
      }),
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.code, "execution_failed");
      assert.equal(result.error.message, "The selected tool could not complete.");
      assert.equal(JSON.stringify(result).includes("secret-token"), false);
    }
    assert.equal(JSON.stringify(records).includes("secret-token"), false);
  });
});
