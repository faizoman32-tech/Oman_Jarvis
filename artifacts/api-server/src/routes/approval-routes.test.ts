import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, describe, it } from "node:test";
import { Writable } from "node:stream";
import pino from "pino";
import { createApp } from "../app";
import { createAssistantRouter } from "./assistant";
import { ApprovalStateError, type ApprovalService } from "../services/approvals";
import { ProviderError } from "../services/ai/provider";
import type { AIProvider } from "../services/ai/provider";
import { ToolRegistry } from "../services/tools";

const APPROVAL_ID = "11111111-2222-4333-8444-555555555555";
const LOCAL = { Origin: "http://localhost:5000" };
const SECRET_SQL = 'Failed query: update "jarvis_approvals" set "status" = $1 params: secret-param';

type Completion = { id: string; status: string; result: unknown };

function noteRegistry(executions: string[], fail = false): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register({
    name: "write_note",
    description: "Writes a note.",
    permission: "confirmation_required",
    approvalPreview: () => ({ title: "Write note", summary: "Write a note." }),
    inputSchema: { description: "note", jsonSchema: { type: "object" }, parse: (input) => input as { text: string } },
    execute: (input: unknown) => {
      if (fail) throw new Error("internal disk failure at C:\\secret\\path");
      executions.push((input as { text: string }).text);
      return { saved: true };
    },
  });
  return registry;
}

function storedApproval(text = "hello") {
  const call = { id: "call-1", type: "function" as const, function: { name: "write_note", arguments: JSON.stringify({ text }) } };
  return {
    id: APPROVAL_ID,
    traceId: "99999999-8888-4777-8666-555555555555",
    toolName: "write_note",
    validatedInput: { text },
    continuation: { messages: [{ role: "user", content: "save" }, { role: "assistant", content: null, tool_calls: [call] }], toolCall: call, tools: [] },
  };
}

function fakeApprovals(options: { claim?: () => Promise<unknown>; reject?: () => Promise<unknown> } = {}) {
  const completions: Completion[] = [];
  const created: string[] = [];
  const service = {
    claim: options.claim ?? (async () => storedApproval()),
    reject: options.reject ?? (async () => "rejected"),
    complete: async (id: string, status: string, result: unknown) => {
      completions.push({ id, status, result });
    },
    create: async (input: { toolName: string; preview: { title: string; summary: string } }) => {
      const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      created.push(id);
      return { id, traceId: "t", toolName: input.toolName, permission: "confirmation_required", preview: input.preview, expiresAt: new Date(Date.now() + 60_000) };
    },
  } as unknown as ApprovalService;
  return { service, completions, created };
}

function provider(complete: AIProvider["complete"]): () => AIProvider {
  return () => ({ id: "fake", model: "fake", complete });
}

let server: Server | undefined;
let logs = "";

async function start(options: Parameters<typeof createAssistantRouter>[0]): Promise<string> {
  logs = "";
  const logger = pino({ level: "info" }, new Writable({ write(chunk, _e, cb) { logs += chunk.toString(); cb(); } }));
  server = createApp(logger, createAssistantRouter(options)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

async function approve(baseUrl: string, id = APPROVAL_ID) {
  const response = await fetch(`${baseUrl}/api/approvals/${id}/approve`, { method: "POST", headers: LOCAL });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("approval routes", () => {
  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  });

  it("never returns internal error text when claiming fails", async () => {
    const approvals = fakeApprovals({ claim: async () => { throw new Error(SECRET_SQL); } });
    const baseUrl = await start({ approvals: approvals.service, toolRegistry: noteRegistry([]) });

    const result = await approve(baseUrl);

    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { error: "Approvals are temporarily unavailable. Please try again." });
    assert(!logs.includes("secret-param"));

    const rejectApprovals = fakeApprovals({ reject: async () => { throw new Error(SECRET_SQL); } });
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    const rejectUrl = await start({ approvals: rejectApprovals.service, toolRegistry: noteRegistry([]) });
    const rejected = await fetch(`${rejectUrl}/api/approvals/${APPROVAL_ID}/reject`, { method: "POST", headers: LOCAL });
    assert.equal(rejected.status, 503);
    assert(!JSON.stringify(await rejected.json()).includes("secret-param"));
  });

  it("returns expected approval state problems as 409 with their safe message", async () => {
    const approvals = fakeApprovals({ claim: async () => { throw new ApprovalStateError("Approval was already consumed or expired."); } });
    const baseUrl = await start({ approvals: approvals.service, toolRegistry: noteRegistry([]) });

    assert.deepEqual(await approve(baseUrl), { status: 409, body: { error: "Approval was already consumed or expired." } });
  });

  it("rejects malformed approval ids before touching storage", async () => {
    let claimed = false;
    const approvals = fakeApprovals({ claim: async () => { claimed = true; return storedApproval(); } });
    const baseUrl = await start({ approvals: approvals.service, toolRegistry: noteRegistry([]) });

    assert.equal((await approve(baseUrl, "not-a-uuid")).status, 400);
    assert.equal(claimed, false);
  });

  it("marks the approval failed and keeps the provider's real status when continuing fails", async () => {
    const executions: string[] = [];
    const approvals = fakeApprovals();
    const baseUrl = await start({
      approvals: approvals.service,
      toolRegistry: noteRegistry(executions),
      createProvider: provider(async () => {
        throw new ProviderError("upstream", 429, "The OpenRouter free-tier limit was reached. Please try again shortly.", true);
      }),
    });

    const result = await approve(baseUrl);

    assert.equal(result.status, 429);
    assert.deepEqual(result.body, { error: "The OpenRouter free-tier limit was reached. Please try again shortly." });
    assert.deepEqual(executions, ["hello"]);
    assert.deepEqual(approvals.completions.map((item) => item.status), ["failed"]);
  });

  it("records a failed approved action as failed and lets the model explain it without leaking details", async () => {
    const approvals = fakeApprovals();
    const baseUrl = await start({
      approvals: approvals.service,
      toolRegistry: noteRegistry([], true),
      createProvider: provider(async (messages) => {
        const toolResult = messages.find((message) => message.role === "tool");
        assert(toolResult && !toolResult.content!.includes("secret"));
        return { content: "I could not save the note.", toolCalls: [] };
      }),
    });

    const result = await approve(baseUrl);

    assert.equal(result.status, 200);
    assert.equal(result.body.reply, "I could not save the note.");
    assert.deepEqual(approvals.completions.map((item) => item.status), ["failed"]);
  });

  it("returns a new approval card when the task needs a second approval", async () => {
    const executions: string[] = [];
    const approvals = fakeApprovals();
    const baseUrl = await start({
      approvals: approvals.service,
      toolRegistry: noteRegistry(executions),
      createProvider: provider(async () => ({
        content: null,
        toolCalls: [{ id: "call-2", type: "function", function: { name: "write_note", arguments: JSON.stringify({ text: "second" }) } }],
      })),
    });

    const result = await approve(baseUrl);

    assert.equal(result.status, 409);
    assert.equal((result.body.approval as { id: string; toolName: string }).toolName, "write_note");
    assert.deepEqual(executions, ["hello"]);
    assert.deepEqual(approvals.completions.map((item) => item.status), ["executed"]);
    assert.equal(approvals.created.length, 1);
  });
});
