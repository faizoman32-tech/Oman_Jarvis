import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Router } from "express";
import pino from "pino";
import { eq } from "drizzle-orm";
import { agentRunsTable, conversationsTable, db } from "@workspace/db";
import { createApp } from "../app";
import { createAssistantRouter } from "./assistant";
import { createRunsRouter } from "./runs";
import { RunService } from "../services/runs";
import { ApprovalService } from "../services/approvals";
import { ToolRegistry } from "../services/tools";
import { calculatorTool } from "../services/tools/calculator";
import { strictRateLimiter } from "../middlewares/rate-limit";
import { readOpenRouterStream, OpenRouterProvider } from "../services/ai/openrouter";
import { ProviderError, type AIProvider } from "../services/ai/provider";
import type { ProviderCompletion } from "../services/ai/types";

type SseEvent = { event: string; data: Record<string, unknown> };

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("OpenRouter stream parsing", () => {
  it("passes text pieces through as they arrive and joins tool-call fragments", async () => {
    const pieces: string[] = [];
    const sse = [
      ": OPENROUTER PROCESSING\n\n",
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n',
      '\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"calcu","arguments":"{\\"a\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"lator","arguments":"1}"}}]}}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await readOpenRouterStream(streamOf(sse), (text) => pieces.push(text));

    assert.deepEqual(pieces, ["Hel", "lo"]);
    assert.deepEqual(result, {
      content: "Hello",
      toolCalls: [{ id: "call-1", type: "function", function: { name: "calculator", arguments: '{"a":1}' } }],
    });
  });

  it("handles events split across network chunks", async () => {
    const pieces: string[] = [];
    const result = await readOpenRouterStream(
      streamOf(['data: {"choices":[{"delta":{"con', 'tent":"split"}}]}\n', "\ndata: [DONE]\n"]),
      (text) => pieces.push(text),
    );
    assert.deepEqual(pieces, ["split"]);
    assert.equal(result.content, "split");
  });

  it("turns an in-stream provider error into a classified provider error", async () => {
    await assert.rejects(
      readOpenRouterStream(streamOf(['data: {"error":{"code":429,"message":"Rate limit"}}\n\n']), () => undefined),
      (error: unknown) => error instanceof ProviderError && error.status === 429,
    );
    await assert.rejects(
      readOpenRouterStream(streamOf(["data: [DONE]\n\n"]), () => undefined),
      (error: unknown) => error instanceof ProviderError && error.kind === "empty_response",
    );
  });

  it("requests streaming and does not retry once text has been sent", async () => {
    const originalFetch = globalThis.fetch;
    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(streamOf(['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', 'data: {"error":{"code":503}}\n\n']), { status: 200 });
    }) as typeof fetch;
    try {
      const provider = new OpenRouterProvider("test-key-not-real", "test/model:free");
      const pieces: string[] = [];
      await assert.rejects(
        provider.complete([{ role: "user", content: "hi" }], [], undefined, { onDelta: (text) => pieces.push(text) }),
        (error: unknown) => error instanceof ProviderError && error.status === 502,
      );
      assert.equal(calls, 1, "a stream that already produced text must not be retried");
      assert.deepEqual(pieces, ["partial"]);
      assert.equal(bodies[0]!.stream, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

async function readSse(response: Response, onEvent?: (event: SseEvent) => void | Promise<void>): Promise<SseEvent[]> {
  assert(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events: SseEvent[] = [];
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (event && data) {
        const parsed = { event, data: JSON.parse(data) as Record<string, unknown> };
        events.push(parsed);
        await onEvent?.(parsed);
      }
      boundary = buffer.indexOf("\n\n");
    }
    if (done) return events;
  }
}

describe("POST /api/chat/stream", () => {
  let server: Server | undefined;
  let baseUrl = "";
  let runs: RunService;
  const runIds: string[] = [];
  const conversationIds: string[] = [];

  beforeEach(() => {
    strictRateLimiter.reset();
    runs = new RunService();
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
    for (const id of runIds.splice(0)) {
      await db.delete(agentRunsTable).where(eq(agentRunsTable.id, id));
    }
    for (const id of conversationIds.splice(0)) {
      await db.delete(conversationsTable).where(eq(conversationsTable.id, id));
    }
  });

  async function start(provider: AIProvider["complete"], registry = new ToolRegistry()) {
    const router = Router();
    router.use(createAssistantRouter({
      toolRegistry: registry,
      approvals: new ApprovalService(),
      runs,
      createProvider: () => ({ id: "fake", model: "fake", complete: provider }),
    }));
    router.use(createRunsRouter(runs));
    server = createApp(pino({ enabled: false }), router).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }

  function post(body: Record<string, unknown>, signal?: AbortSignal) {
    return fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost:5000" },
      body: JSON.stringify(body),
      signal,
    });
  }

  /** Chats only accept conversations the requester owns (the test app has no login: "anonymous"). */
  async function storedConversation(): Promise<string> {
    const [conversation] = await db.insert(conversationsTable).values({ ownerKey: "anonymous", title: "stream test" }).returning();
    conversationIds.push(conversation!.id);
    return conversation!.id;
  }

  function track(events: SseEvent[]): string {
    const runId = events.find((event) => event.event === "run")?.data.runId;
    assert.equal(typeof runId, "string");
    runIds.push(runId as string);
    return runId as string;
  }

  it("streams text and tool steps, then finishes the run with the reply", async () => {
    const registry = new ToolRegistry();
    registry.register(calculatorTool);
    let turn = 0;
    await start(async (_messages, _tools, _signal, options) => {
      turn += 1;
      if (turn === 1) {
        options?.onDelta?.("Let me calculate. ");
        return { content: "Let me calculate.", toolCalls: [{ id: "c1", type: "function", function: { name: "calculator", arguments: '{"operation":"multiply","left":6,"right":7}' } }] };
      }
      options?.onDelta?.("6 x 7 ");
      options?.onDelta?.("= 42");
      return { content: "6 x 7 = 42", toolCalls: [] };
    }, registry);

    const conversationId = await storedConversation();
    const response = await post({ message: "What is 6 times 7?", conversationId });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const events = await readSse(response);
    const runId = track(events);

    // "reset" comes as soon as the model turns to tools, so the preamble is cleared before tool steps show.
    assert.deepEqual(events.map((event) => event.event), ["run", "delta", "reset", "step", "step", "delta", "delta", "done"]);
    assert.deepEqual(events.filter((e) => e.event === "step").map((e) => (e.data.step as { status: string }).status), ["running", "completed"]);
    assert.equal(events.at(-1)!.data.reply, "6 x 7 = 42");
    assert(!JSON.stringify(events).includes('"left"'), "tool arguments must not be streamed");

    const run = (await (await fetch(`${baseUrl}/api/runs/${runId}`)).json()) as { status: string; reply: string; steps: Array<{ toolName: string; status: string }>; conversationId: string };
    assert.equal(run.status, "completed");
    assert.equal(run.reply, "6 x 7 = 42");
    assert.equal(run.conversationId, conversationId);
    assert.deepEqual(run.steps.map((step) => [step.toolName, step.status]), [["calculator", "completed"]]);
  });

  it("never runs the same client request twice", async () => {
    let providerCalls = 0;
    await start(async () => {
      providerCalls += 1;
      return { content: "Only once.", toolCalls: [] };
    });
    const clientRequestId = `req-${randomUUID()}`;

    const first = await readSse(await post({ message: "hello", clientRequestId }));
    track(first);
    const replay = await readSse(await post({ message: "hello", clientRequestId }));

    assert.equal(providerCalls, 1);
    assert.equal(first.at(-1)!.data.reply, "Only once.");
    assert.deepEqual(replay.map((event) => event.event), ["run", "done"]);
    assert.equal(replay[0]!.data.replayed, true);
    assert.equal(replay.at(-1)!.data.reply, "Only once.");
  });

  it("pauses for approval, survives a refresh, and resumes the same run after approval", async () => {
    const registry = new ToolRegistry();
    const notes: string[] = [];
    registry.register({
      name: "write_note",
      description: "Writes a note.",
      permission: "confirmation_required",
      approvalPreview: () => ({ title: "Write note", summary: "Write a test note." }),
      inputSchema: { description: "note", jsonSchema: { type: "object" }, parse: (input) => input as { text: string } },
      execute: (input: unknown) => {
        notes.push((input as { text: string }).text);
        return { saved: true };
      },
    });
    let turn = 0;
    await start(async (): Promise<ProviderCompletion> => {
      turn += 1;
      return turn === 1
        ? { content: null, toolCalls: [{ id: "n1", type: "function", function: { name: "write_note", arguments: '{"text":"stream test"}' } }] }
        : { content: "Saved your note.", toolCalls: [] };
    }, registry);

    const conversationId = await storedConversation();
    const events = await readSse(await post({ message: "save a note", conversationId }));
    const runId = track(events);
    assert.deepEqual(events.map((event) => event.event), ["run", "step", "approval"]);
    const approval = events.at(-1)!.data.approval as { id: string; title: string };
    assert.equal(approval.title, "Write note");

    const listed = (await (await fetch(`${baseUrl}/api/runs?conversationId=${conversationId}`)).json()) as Array<{ id: string; status: string; pendingApproval?: { id: string } }>;
    assert.equal(listed[0]!.id, runId);
    assert.equal(listed[0]!.status, "awaiting_approval");
    assert.equal(listed[0]!.pendingApproval?.id, approval.id);

    const approved = await fetch(`${baseUrl}/api/approvals/${approval.id}/approve`, { method: "POST", headers: { Origin: "http://localhost:5000" } });
    assert.equal(approved.status, 200);
    assert.deepEqual(notes, ["stream test"]);

    const run = (await (await fetch(`${baseUrl}/api/runs/${runId}`)).json()) as { status: string; reply: string; steps: Array<{ status: string }> };
    assert.equal(run.status, "completed");
    assert.equal(run.reply, "Saved your note.");
    assert.deepEqual(run.steps.map((step) => step.status), ["completed"]);
  });

  it("marks the run cancelled when its approval is rejected", async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "write_note",
      description: "Writes a note.",
      permission: "confirmation_required",
      approvalPreview: () => ({ title: "Write note", summary: "x" }),
      inputSchema: { description: "note", jsonSchema: { type: "object" }, parse: (input) => input },
      execute: () => ({ saved: true }),
    });
    await start(async () => ({ content: null, toolCalls: [{ id: "n1", type: "function", function: { name: "write_note", arguments: "{}" } }] }), registry);

    const events = await readSse(await post({ message: "save" }));
    const runId = track(events);
    const approvalId = (events.at(-1)!.data.approval as { id: string }).id;
    await fetch(`${baseUrl}/api/approvals/${approvalId}/reject`, { method: "POST", headers: { Origin: "http://localhost:5000" } });
    const [stored] = await db.select().from(agentRunsTable).where(eq(agentRunsTable.id, runId));
    assert.equal(stored!.status, "cancelled", "the rejection settles the run immediately, not only when read");

    const run = (await (await fetch(`${baseUrl}/api/runs/${runId}`)).json()) as { status: string; error: string };
    assert.equal(run.status, "cancelled");
    assert.match(run.error, /rejected/);
  });

  it("stops a running task when the user cancels it", async () => {
    let sawAbort = false;
    let providerCalled = false;
    await start(async (_messages, _tools, signal) => {
      providerCalled = true;
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) {
          sawAbort = true;
          reject(new ProviderError("timeout", 504, "aborted", true));
          return;
        }
        signal?.addEventListener("abort", () => {
          sawAbort = true;
          reject(new ProviderError("timeout", 504, "aborted", true));
        }, { once: true });
      });
      return { content: "never", toolCalls: [] };
    });

    let cancelStatus = 0;
    const events = await readSse(await post({ message: "long task" }), async (event) => {
      if (event.event === "run") {
        const response = await fetch(`${baseUrl}/api/runs/${event.data.runId as string}/cancel`, { method: "POST" });
        cancelStatus = response.status;
      }
    });
    const runId = track(events);

    assert.equal(cancelStatus, 200);
    // The cancel can land while memory is still loading (the model is then never
    // called) or during the model call (which must then see the abort).
    assert(!providerCalled || sawAbort, "a model call in progress must be aborted");
    assert.deepEqual(events.map((event) => event.event), ["run", "cancelled"]);
    const run = (await (await fetch(`${baseUrl}/api/runs/${runId}`)).json()) as { status: string };
    assert.equal(run.status, "cancelled");
    const again = await fetch(`${baseUrl}/api/runs/${runId}/cancel`, { method: "POST" });
    assert.equal(again.status, 409);
  });

  it("records a provider failure as a failed run with a safe message", async () => {
    await start(async () => {
      throw new ProviderError("upstream", 429, "The OpenRouter free-tier limit was reached. Please try again shortly.", true);
    });

    const events = await readSse(await post({ message: "hello" }));
    const runId = track(events);
    assert.deepEqual(events.at(-1), { event: "error", data: { runId, status: 429, error: "The OpenRouter free-tier limit was reached. Please try again shortly." } });
    const run = (await (await fetch(`${baseUrl}/api/runs/${runId}`)).json()) as { status: string };
    assert.equal(run.status, "failed");
  });

  it("validates input and unknown runs", async () => {
    await start(async () => ({ content: "x", toolCalls: [] }));
    assert.equal((await post({ message: "" })).status, 400);
    assert.equal((await post({ message: "hi", clientRequestId: "bad id!" })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/runs/${randomUUID()}`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/runs/not-a-uuid`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/runs?conversationId=nope`)).status, 400);
  });

  it("marks runs left running by a previous server as failed", async () => {
    // The cutoff must be later than the database's clock, which can run ahead of this machine's (measured 1.5 s here).
    const service = new RunService(() => new Date(Date.now() + 60 * 60_000));
    const { run } = await service.start({ ownerKey: `owner-${randomUUID()}` });
    runIds.push(run.id);
    assert(await service.failInterrupted() >= 1);
    const [row] = await db.select().from(agentRunsTable).where(eq(agentRunsTable.id, run.id));
    assert.equal(row!.status, "failed");
    assert.match(row!.error ?? "", /interrupted/);
  });
});

describe("chat rate limit", () => {
  it("allows 20 chat requests a minute per client, then returns 429", async () => {
    strictRateLimiter.reset();
    const server = createApp(pino({ enabled: false }), createAssistantRouter({
      toolRegistry: new ToolRegistry(),
      createProvider: () => ({ id: "fake", model: "fake", complete: async () => ({ content: "ok", toolCalls: [] }) }),
    })).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 21; i++) {
        const response = await fetch(`http://127.0.0.1:${address.port}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: `hello ${i}` }),
        });
        statuses.push(response.status);
        await response.arrayBuffer();
      }
      assert.deepEqual(statuses.slice(0, 20), Array(20).fill(200));
      assert.equal(statuses[20], 429);
    } finally {
      strictRateLimiter.reset();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
