import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  AssistantApprovalRequiredError,
  AssistantServiceError,
  continueApprovedTool,
  MAX_TOOL_RESULT_CHARS,
  runAssistant,
} from "./assistant-service";
import type { AIProvider } from "./provider";
import type { AssistantProviderMessage, ProviderCompletion, ProviderToolCall } from "./types";
import { createActivityLogger } from "../audit/activity";
import { ToolRegistry, ToolHandlerError, type AssistantTool } from "../tools";
import { calculatorTool } from "../tools/calculator";
import type { ApprovalService } from "../approvals";
import type { PersistentMemoryStore } from "../memory";

const memory = { getRelevantContext: async () => [] } as unknown as PersistentMemoryStore;
const activity = createActivityLogger({ info: () => undefined, warn: () => undefined });

type ProviderCall = { messages: AssistantProviderMessage[]; toolCount: number; toolChoice?: string };

function scriptedProvider(steps: Array<ProviderCompletion | ((call: ProviderCall) => ProviderCompletion)>) {
  const calls: ProviderCall[] = [];
  const provider: AIProvider = {
    id: "scripted",
    model: "scripted-model",
    complete: async (messages, tools, _signal, options) => {
      const call = { messages: structuredClone(messages), toolCount: tools.length, toolChoice: options?.toolChoice };
      calls.push(call);
      const step = steps[Math.min(calls.length - 1, steps.length - 1)]!;
      return typeof step === "function" ? step(call) : step;
    },
  };
  return { provider, calls };
}

function toolCall(id: string, name: string, args: unknown): ProviderToolCall {
  return { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } };
}

function toolMessages(messages: AssistantProviderMessage[]) {
  return messages
    .filter((message) => message.role === "tool")
    .map((message) => ({ id: message.tool_call_id, content: JSON.parse(message.content ?? "null") as Record<string, unknown> }));
}

type StoredApproval = { id: string; toolName: string; validatedInput: unknown; continuation: Record<string, unknown> };

function memoryApprovals() {
  const created: StoredApproval[] = [];
  const service = {
    create: async (input: { traceId: string; toolName: string; validatedInput: unknown; continuation: Record<string, unknown>; preview: { title: string; summary: string } }) => {
      const id = `00000000-0000-0000-0000-${String(created.length + 1).padStart(12, "0")}`;
      // Round-trip through JSON exactly like the jsonb column does.
      created.push(JSON.parse(JSON.stringify({ id, toolName: input.toolName, validatedInput: input.validatedInput, continuation: input.continuation })) as StoredApproval);
      return { id, traceId: input.traceId, toolName: input.toolName, permission: "confirmation_required", preview: input.preview, expiresAt: new Date(Date.now() + 60_000) };
    },
  } as unknown as ApprovalService;
  return { service, created };
}

function noteTool(executions: string[]): AssistantTool<{ text: string }> {
  return {
    name: "write_note",
    description: "Writes a note (needs approval).",
    permission: "confirmation_required",
    approvalPreview: (input) => ({ title: "Write note", summary: input.text }),
    inputSchema: {
      description: "A note.",
      jsonSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
      parse: (input) => {
        const value = input as { text?: unknown };
        if (typeof value?.text !== "string") throw new Error("text required");
        return { text: value.text };
      },
    },
    execute: ({ text }) => {
      executions.push(text);
      return { saved: text };
    },
  };
}

function baseInput(provider: AIProvider, toolRegistry: ToolRegistry, approvals: ApprovalService = {} as ApprovalService) {
  return { message: "Do the task", history: [], provider, toolRegistry, memory, integrations: { listConnected: () => [] }, activity, approvals };
}

describe("agent loop", () => {
  it("returns a tool failure to the model so it can recover instead of failing the request", async () => {
    const registry = new ToolRegistry();
    let attempts = 0;
    registry.register({
      name: "flaky_lookup",
      description: "Looks something up.",
      permission: "safe",
      inputSchema: { description: "none", jsonSchema: { type: "object" }, parse: () => ({}) },
      execute: () => {
        attempts += 1;
        throw new ToolHandlerError("execution_failed", "The lookup service is down.");
      },
    });
    const { provider, calls } = scriptedProvider([
      { content: null, toolCalls: [toolCall("c1", "flaky_lookup", {})] },
      { content: "The lookup service is down, so I could not check that.", toolCalls: [] },
    ]);

    const result = await runAssistant(baseInput(provider, registry));

    assert.equal(result.reply, "The lookup service is down, so I could not check that.");
    assert.equal(attempts, 1);
    const [failure] = toolMessages(calls[1]!.messages);
    assert.equal(failure!.id, "c1");
    assert.equal(failure!.content.ok, false);
    assert.deepEqual(failure!.content.error, { code: "execution_failed", message: "The lookup service is down." });
  });

  it("treats malformed tool arguments and unknown tools as recoverable model mistakes", async () => {
    const registry = new ToolRegistry();
    registry.register(calculatorTool);
    const { provider, calls } = scriptedProvider([
      { content: null, toolCalls: [toolCall("bad-json", "calculator", "{not json"), toolCall("ghost", "no_such_tool", {})] },
      { content: null, toolCalls: [toolCall("good", "calculator", { operation: "add", left: 2, right: 3 })] },
      { content: "2 + 3 = 5", toolCalls: [] },
    ]);

    const result = await runAssistant(baseInput(provider, registry));

    assert.equal(result.reply, "2 + 3 = 5");
    const results = toolMessages(calls[2]!.messages);
    assert.deepEqual(results.map((item) => [item.id, (item.content.error as { code?: string } | undefined)?.code ?? "ok"]), [
      ["bad-json", "invalid_arguments"],
      ["ghost", "unknown_tool"],
      ["good", "ok"],
    ]);
  });

  it("stops with the last safe error after repeated tool failures", async () => {
    const registry = new ToolRegistry();
    registry.register(calculatorTool);
    const { provider, calls } = scriptedProvider([
      { content: null, toolCalls: [toolCall("x", "calculator", { operation: "divide", left: 1, right: 0 })] },
    ]);

    await assert.rejects(runAssistant(baseInput(provider, registry)), (error: unknown) => {
      assert(error instanceof AssistantServiceError);
      assert.equal(error.status, 502);
      assert.match(error.message, /divide by zero|division by zero/i);
      return true;
    });
    assert(calls.length <= 4, `expected the loop to stop, provider was called ${calls.length} times`);
  });

  it("does not re-run an identical successful call and ends with an answer when the tool budget is spent", async () => {
    const registry = new ToolRegistry();
    let executions = 0;
    registry.register({
      name: "counter",
      description: "Counts.",
      permission: "safe",
      inputSchema: { description: "n", jsonSchema: { type: "object" }, parse: (input) => input as { n: number } },
      execute: (input: unknown) => {
        executions += 1;
        return { echoed: input };
      },
    });
    let n = 0;
    const { provider, calls } = scriptedProvider([
      (call) =>
        call.toolChoice === "none"
          ? { content: "Here is what I found so far; the rest is incomplete.", toolCalls: [] }
          : { content: null, toolCalls: [toolCall(`call-${++n}`, "counter", { n: n % 2 === 0 ? 1 : n })] },
    ]);

    const result = await runAssistant(baseInput(provider, registry));

    assert.equal(result.reply, "Here is what I found so far; the rest is incomplete.");
    const last = calls.at(-1)!;
    assert.equal(last.toolChoice, "none");
    assert(calls.length <= 8, `loop must be bounded, provider was called ${calls.length} times`);
    const duplicates = toolMessages(last.messages).filter((item) => (item.content.error as { code?: string } | undefined)?.code === "duplicate_call");
    assert(duplicates.length >= 1, "repeated identical calls must be reported as duplicates");
    assert.equal(executions, toolMessages(last.messages).length - duplicates.length);
  });

  it("truncates oversized tool output before it reaches the model", async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "big_output",
      description: "Returns a lot.",
      permission: "safe",
      inputSchema: { description: "none", jsonSchema: { type: "object" }, parse: () => ({}) },
      execute: () => ({ text: "x".repeat(MAX_TOOL_RESULT_CHARS * 3) }),
    });
    const { provider, calls } = scriptedProvider([
      { content: null, toolCalls: [toolCall("big", "big_output", {})] },
      { content: "Done.", toolCalls: [] },
    ]);

    await runAssistant(baseInput(provider, registry));

    const message = calls[1]!.messages.find((item) => item.role === "tool")!;
    assert(message.content!.length <= MAX_TOOL_RESULT_CHARS + 500, `tool content was ${message.content!.length} chars`);
    assert.equal((JSON.parse(message.content!) as { truncated?: boolean }).truncated, true);
  });

  it("keeps permission denial a hard stop without execution", async () => {
    const registry = new ToolRegistry();
    let executed = false;
    registry.register({
      name: "admin_action",
      description: "Privileged.",
      permission: "privileged",
      inputSchema: { description: "none", jsonSchema: { type: "object" }, parse: () => ({}) },
      execute: () => {
        executed = true;
        return {};
      },
    });
    const { provider } = scriptedProvider([{ content: null, toolCalls: [toolCall("p", "admin_action", {})] }]);

    await assert.rejects(runAssistant(baseInput(provider, registry)), (error: unknown) =>
      error instanceof AssistantServiceError && error.status === 502,
    );
    assert.equal(executed, false);
  });
});

describe("approval continuation", () => {
  it("answers every tool call in a round when one of them needs approval, then keeps working after approval", async () => {
    const registry = new ToolRegistry();
    const notes: string[] = [];
    registry.register(calculatorTool);
    registry.register(noteTool(notes));
    const approvals = memoryApprovals();
    const first = scriptedProvider([
      {
        content: null,
        toolCalls: [
          toolCall("before", "calculator", { operation: "add", left: 1, right: 1 }),
          toolCall("gated", "write_note", { text: "remember 2" }),
          toolCall("after", "calculator", { operation: "multiply", left: 3, right: 3 }),
        ],
      },
    ]);

    await assert.rejects(runAssistant(baseInput(first.provider, registry, approvals.service)), AssistantApprovalRequiredError);
    assert.equal(notes.length, 0);
    const stored = approvals.created[0]!;

    const second = scriptedProvider([
      { content: null, toolCalls: [toolCall("verify", "calculator", { operation: "subtract", left: 9, right: 2 })] },
      { content: "Saved the note; 1+1=2, 3x3=9, 9-2=7.", toolCalls: [] },
    ]);
    const completed = await continueApprovedTool({
      provider: second.provider,
      toolRegistry: registry,
      memory,
      activity,
      approvals: approvals.service,
      traceId: "00000000-0000-0000-0000-00000000aaaa",
      toolName: stored.toolName,
      validatedInput: stored.validatedInput,
      continuation: stored.continuation,
    });

    assert.equal(completed.reply, "Saved the note; 1+1=2, 3x3=9, 9-2=7.");
    assert.equal(completed.toolSucceeded, true);
    assert.deepEqual(notes, ["remember 2"]);
    const seen = toolMessages(second.calls[0]!.messages).map((item) => item.id);
    assert.deepEqual(seen, ["before", "gated", "after"], "every tool call id in the round must have a result");
    assert.deepEqual(toolMessages(second.calls[1]!.messages).map((item) => item.id), ["before", "gated", "after", "verify"]);
  });

  it("can request a second approval after the first one is approved", async () => {
    const registry = new ToolRegistry();
    const notes: string[] = [];
    registry.register(noteTool(notes));
    const approvals = memoryApprovals();
    const first = scriptedProvider([{ content: null, toolCalls: [toolCall("n1", "write_note", { text: "one" })] }]);
    await assert.rejects(runAssistant(baseInput(first.provider, registry, approvals.service)), AssistantApprovalRequiredError);

    const second = scriptedProvider([{ content: null, toolCalls: [toolCall("n2", "write_note", { text: "two" })] }]);
    await assert.rejects(
      continueApprovedTool({
        provider: second.provider,
        toolRegistry: registry,
        memory,
        activity,
        approvals: approvals.service,
        traceId: "00000000-0000-0000-0000-00000000bbbb",
        toolName: approvals.created[0]!.toolName,
        validatedInput: approvals.created[0]!.validatedInput,
        continuation: approvals.created[0]!.continuation,
      }),
      (error: unknown) => error instanceof AssistantApprovalRequiredError,
    );

    assert.deepEqual(notes, ["one"]);
    assert.equal(approvals.created.length, 2);
    assert.deepEqual(approvals.created[1]!.validatedInput, { text: "two" });
  });

  it("lets the model explain when the approved action itself fails", async () => {
    const registry = new ToolRegistry();
    registry.register({
      ...noteTool([]),
      execute: () => {
        throw new ToolHandlerError("execution_failed", "Disk is full.");
      },
    });
    const approvals = memoryApprovals();
    const first = scriptedProvider([{ content: null, toolCalls: [toolCall("n1", "write_note", { text: "x" })] }]);
    await assert.rejects(runAssistant(baseInput(first.provider, registry, approvals.service)), AssistantApprovalRequiredError);

    const second = scriptedProvider([{ content: "I could not save the note: the disk is full.", toolCalls: [] }]);
    const completed = await continueApprovedTool({
      provider: second.provider,
      toolRegistry: registry,
      memory,
      activity,
      approvals: approvals.service,
      traceId: "00000000-0000-0000-0000-00000000cccc",
      toolName: approvals.created[0]!.toolName,
      validatedInput: approvals.created[0]!.validatedInput,
      continuation: approvals.created[0]!.continuation,
    });

    assert.equal(completed.toolSucceeded, false);
    assert.equal(completed.reply, "I could not save the note: the disk is full.");
  });

  it("still continues approvals created in the original stored format", async () => {
    const registry = new ToolRegistry();
    const notes: string[] = [];
    registry.register(noteTool(notes));
    const legacyCall = toolCall("legacy", "write_note", { text: "old" });
    const { provider } = scriptedProvider([{ content: "Saved.", toolCalls: [] }]);

    const completed = await continueApprovedTool({
      provider,
      toolRegistry: registry,
      memory,
      activity,
      approvals: memoryApprovals().service,
      traceId: "00000000-0000-0000-0000-00000000dddd",
      toolName: "write_note",
      validatedInput: { text: "old" },
      continuation: {
        messages: [{ role: "user", content: "save" }, { role: "assistant", content: null, tool_calls: [legacyCall] }],
        toolCall: legacyCall,
        tools: registry.getProviderDefinitions(),
      },
    });

    assert.equal(completed.reply, "Saved.");
    assert.deepEqual(notes, ["old"]);
  });
});

describe("reply language chosen in the app", () => {
  it("tells the model to answer in Malayalam or English, and adds nothing when no language is chosen", async () => {
    for (const [language, expected] of [["ml", /reply in Malayalam \(Malayalam script\)/], ["en", /selected English in the app: reply in English/]] as const) {
      const { provider, calls } = scriptedProvider([{ content: "ok", toolCalls: [] }]);
      await runAssistant({ ...baseInput(provider, new ToolRegistry()), language });
      assert.match(String(calls[0]!.messages[0]!.content), expected);
    }
    const { provider, calls } = scriptedProvider([{ content: "ok", toolCalls: [] }]);
    await runAssistant(baseInput(provider, new ToolRegistry()));
    assert.doesNotMatch(String(calls[0]!.messages[0]!.content), /selected (Malayalam|English) in the app/);
  });
});
