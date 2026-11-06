import { strict as assert } from "node:assert";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterEach, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import {
  AnthropicProvider,
  DEFAULT_ANTHROPIC_MODEL,
  fromAnthropicMessage,
  toAnthropicConversation,
} from "./anthropic";
import { createAIProvider } from "./select-provider";
import { ProviderError } from "./provider";
import { runAssistant } from "./assistant-service";
import type { AssistantProviderMessage } from "./types";
import { createActivityLogger } from "../audit/activity";
import { ToolRegistry } from "../tools";
import { calculatorTool } from "../tools/calculator";
import type { PersistentMemoryStore } from "../memory";

const TEST_KEY = "sk-ant-test-key-not-real";

type Recorded = { body: Record<string, unknown>; headers: IncomingMessage["headers"] };
type Reply = (body: Record<string, unknown>, res: ServerResponse) => void;

let server: Server | undefined;

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

/** A local stand-in for POST /v1/messages that records requests and plays scripted replies. */
async function fakeApi(replies: Reply[]): Promise<{ client: Anthropic; requests: Recorded[] }> {
  const requests: Recorded[] = [];
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      requests.push({ body, headers: req.headers });
      replies[Math.min(requests.length - 1, replies.length - 1)]!(body, res);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const client = new Anthropic({ apiKey: TEST_KEY, baseURL: `http://127.0.0.1:${address.port}`, maxRetries: 0 });
  return { client, requests };
}

function message(content: unknown[], stopReason = "end_turn") {
  return {
    id: "msg_test", type: "message", role: "assistant", model: DEFAULT_ANTHROPIC_MODEL,
    content, stop_reason: stopReason, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

const json = (payload: unknown, status = 200): Reply => (_body, res) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
};

const apiError = (status: number, type: string): Reply =>
  json({ type: "error", error: { type, message: `fake ${type}` } }, status);

function sse(events: Array<[string, unknown]>): Reply {
  return (_body, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    res.end();
  };
}

describe("Claude conversation mapping", () => {
  const history: AssistantProviderMessage[] = [
    { role: "system", content: "You are Jarvis." },
    { role: "system", content: "Memory: likes tea." },
    { role: "user", content: "Multiply then check." },
    {
      role: "assistant", content: null,
      tool_calls: [
        { id: "t1", type: "function", function: { name: "calculator", arguments: '{"operation":"multiply","left":6,"right":7}' } },
        { id: "t2", type: "function", function: { name: "calculator", arguments: "{bad json" } },
      ],
    },
    { role: "tool", tool_call_id: "t1", content: '{"ok":true,"data":{"result":42}}' },
    { role: "tool", tool_call_id: "t2", content: '{"ok":false,"error":{"code":"invalid_arguments"}}' },
    { role: "system", content: "Tool budget spent." },
  ];

  it("moves leading system text to the system prompt and keeps the rest append-only", () => {
    const converted = toAnthropicConversation(history, "claude-opus-5-5");

    assert.equal(converted.system, "You are Jarvis.\n\nMemory: likes tea.");
    assert.deepEqual(converted.messages, [
      { role: "user", content: "Multiply then check." },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "t1", name: "calculator", input: { operation: "multiply", left: 6, right: 7 } },
          { type: "tool_use", id: "t2", name: "calculator", input: {} },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: '{"ok":true,"data":{"result":42}}' },
          { type: "tool_result", tool_use_id: "t2", content: '{"ok":false,"error":{"code":"invalid_arguments"}}', is_error: true },
        ],
      },
      { role: "system", content: "Tool budget spent." },
    ]);
  });

  it("puts late instructions in the user turn on models without mid-conversation system messages", () => {
    const converted = toAnthropicConversation(history, "claude-sonnet-5");
    const last = converted.messages.at(-1)!;
    assert.equal(last.role, "user");
    assert(Array.isArray(last.content));
    assert.deepEqual(last.content.at(-1), { type: "text", text: "[Instruction from the Jarvis app] Tool budget spent." });
  });

  it("sends Claude's own earlier turn back exactly as returned, thinking included", () => {
    const stored = [
      { type: "thinking", thinking: "", signature: "sig-abc" },
      { type: "tool_use", id: "t1", name: "calculator", input: { operation: "add", left: 1, right: 2 } },
    ];
    const converted = toAnthropicConversation([
      { role: "user", content: "add" },
      { role: "assistant", content: null, tool_calls: [], providerContent: stored },
    ], "claude-opus-5-5");
    assert.deepEqual(converted.messages[1], { role: "assistant", content: stored });
  });
});

describe("Claude response mapping", () => {
  it("returns text, tool calls and the blocks to send back", () => {
    const result = fromAnthropicMessage(message([
      { type: "thinking", thinking: "", signature: "s" },
      { type: "text", text: "Let me check." },
      { type: "tool_use", id: "t1", name: "calculator", input: { operation: "add", left: 1, right: 2 } },
    ], "tool_use") as unknown as Anthropic.Beta.BetaMessage);

    assert.equal(result.content, "Let me check.");
    assert.deepEqual(result.toolCalls, [{ id: "t1", type: "function", function: { name: "calculator", arguments: '{"operation":"add","left":1,"right":2}' } }]);
    assert.equal((result.providerContent as unknown[]).length, 3);
  });

  it("never runs or replays tool calls from the part a refusal fallback replaced", () => {
    const result = fromAnthropicMessage(message([
      { type: "thinking", thinking: "", signature: "declined" },
      { type: "text", text: "Partial " },
      { type: "tool_use", id: "declined-call", name: "file_ops", input: {} },
      { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-5" } },
      { type: "text", text: "answer." },
    ]) as unknown as Anthropic.Beta.BetaMessage);

    assert.equal(result.content, "Partial answer.");
    assert.deepEqual(result.toolCalls, []);
    assert.deepEqual((result.providerContent as Array<{ type: string }>).map((block) => block.type), ["text", "text"]);
  });

  it("treats refusals, cut-off tool calls and empty replies as errors", () => {
    assert.throws(() => fromAnthropicMessage(message([], "refusal") as unknown as Anthropic.Beta.BetaMessage), (error: unknown) =>
      error instanceof ProviderError && error.kind === "refused");
    assert.throws(() => fromAnthropicMessage(message([{ type: "tool_use", id: "t", name: "calculator", input: {} }], "max_tokens") as unknown as Anthropic.Beta.BetaMessage), /cut off/);
    assert.throws(() => fromAnthropicMessage(message([]) as unknown as Anthropic.Beta.BetaMessage), (error: unknown) =>
      error instanceof ProviderError && error.kind === "empty_response");
  });
});

describe("AnthropicProvider against the Messages API", () => {
  const tools = [{ type: "function" as const, function: { name: "calculator", description: "Math", parameters: { type: "object", properties: {} } } }];

  it("sends the model, tools, refusal fallback and key header, and maps the reply", async () => {
    const { client, requests } = await fakeApi([json(message([{ type: "text", text: "Hello from Claude." }]))]);
    const provider = new AnthropicProvider(TEST_KEY, "claude-opus-5-5", client);

    const result = await provider.complete([{ role: "system", content: "sys" }, { role: "user", content: "hi" }], tools, undefined, { toolChoice: "none" });

    assert.equal(result.content, "Hello from Claude.");
    const { body, headers } = requests[0]!;
    assert.equal(body.model, "claude-opus-5-5");
    assert.equal(body.system, "sys");
    assert.equal(body.fallbacks, "default");
    assert.deepEqual(body.tool_choice, { type: "none" });
    assert.equal(body.stream, false);
    assert.equal("temperature" in body, false);
    assert.equal("thinking" in body, false);
    assert.match(String(headers["anthropic-beta"]), /server-side-fallback-2026-07-01/);
    // SDK 1.x sends the key as a bearer token.
    assert.equal(headers.authorization, `Bearer ${TEST_KEY}`);
  });

  it("omits the fallback option on models without server-side fallback", async () => {
    const { client, requests } = await fakeApi([json(message([{ type: "text", text: "ok" }]))]);
    await new AnthropicProvider(TEST_KEY, "claude-haiku-5-5", client).complete([{ role: "user", content: "hi" }], []);
    assert.equal("fallbacks" in requests[0]!.body, false);
    assert.equal(requests[0]!.headers["anthropic-beta"], undefined);
  });

  it("streams text pieces as they arrive and returns the full message", async () => {
    const { client, requests } = await fakeApi([sse([
      ["message_start", { type: "message_start", message: message([], null as unknown as string) }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t9", name: "calculator", input: {} } }],
      ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"operation":"add",' } }],
      ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"left":2,"right":3}' } }],
      ["content_block_stop", { type: "content_block_stop", index: 1 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 9 } }],
      ["message_stop", { type: "message_stop" }],
    ])]);
    const pieces: string[] = [];

    const result = await new AnthropicProvider(TEST_KEY, "claude-opus-5-5", client)
      .complete([{ role: "user", content: "add" }], tools, undefined, { onDelta: (text) => pieces.push(text) });

    assert.deepEqual(pieces, ["Hel", "lo"]);
    assert.equal(result.content, "Hello");
    assert.deepEqual(result.toolCalls, [{ id: "t9", type: "function", function: { name: "calculator", arguments: '{"operation":"add","left":2,"right":3}' } }]);
    assert.equal(requests[0]!.body.stream, true);
  });

  it("classifies API errors without exposing the key", async () => {
    const cases: Array<[Reply, number, RegExp]> = [
      [apiError(401, "authentication_error"), 502, /ANTHROPIC_API_KEY/],
      [apiError(402, "billing_error"), 503, /no available credit/],
      [apiError(404, "not_found_error"), 503, /not available/],
      [apiError(429, "rate_limit_error"), 429, /rate limit/],
      [apiError(529, "overloaded_error"), 502, /temporarily unavailable/],
      [apiError(400, "invalid_request_error"), 502, /rejected the request/],
    ];
    for (const [reply, status, pattern] of cases) {
      const { client } = await fakeApi([reply]);
      await assert.rejects(
        new AnthropicProvider(TEST_KEY, "claude-opus-5-5", client).complete([{ role: "user", content: "hi" }], []),
        (error: unknown) => {
          assert(error instanceof ProviderError);
          assert.equal(error.status, status);
          assert.match(error.message, pattern);
          assert(!error.message.includes(TEST_KEY));
          return true;
        },
      );
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  it("reports a missing key clearly instead of calling the API", async () => {
    await assert.rejects(new AnthropicProvider(undefined).complete([{ role: "user", content: "hi" }], []), (error: unknown) =>
      error instanceof ProviderError && error.status === 503 && /ANTHROPIC_API_KEY/.test(error.message));
  });

  it("runs Jarvis's tool loop and replays Claude's turn unchanged on the next request", async () => {
    const firstTurn = [
      { type: "thinking", thinking: "", signature: "sig-turn-1" },
      { type: "tool_use", id: "calc-1", name: "calculator", input: { operation: "multiply", left: 6, right: 7 } },
    ];
    const { client, requests } = await fakeApi([
      json(message(firstTurn, "tool_use")),
      json(message([{ type: "text", text: "6 x 7 = 42" }])),
    ]);
    const registry = new ToolRegistry();
    registry.register(calculatorTool);

    const result = await runAssistant({
      message: "What is 6 times 7?",
      history: [],
      provider: new AnthropicProvider(TEST_KEY, "claude-opus-5-5", client),
      toolRegistry: registry,
      memory: { getRelevantContext: async () => [] } as unknown as PersistentMemoryStore,
      integrations: { listConnected: () => [] },
      activity: createActivityLogger({ info: () => undefined, warn: () => undefined }),
      approvals: {} as never,
    });

    assert.equal(result.reply, "6 x 7 = 42");
    const second = requests[1]!.body.messages as Array<{ role: string; content: unknown }>;
    assert.deepEqual(second[1], { role: "assistant", content: firstTurn });
    const toolResult = (second[2]!.content as Array<{ type: string; tool_use_id: string; content: string }>)[0]!;
    assert.equal(toolResult.type, "tool_result");
    assert.equal(toolResult.tool_use_id, "calc-1");
    assert.equal((JSON.parse(toolResult.content) as { data: { result: number } }).data.result, 42);
    assert.deepEqual(requests[1]!.body.tools, requests[0]!.body.tools, "tools stay identical between turns");
    assert.equal(requests[1]!.body.system, requests[0]!.body.system, "system prompt stays identical between turns");
  });
});

describe("provider selection", () => {
  it("uses Claude when configured and OpenRouter otherwise, with an explicit override", () => {
    assert.equal(createAIProvider({ ANTHROPIC_API_KEY: "k" }).id, "anthropic");
    assert.equal(createAIProvider({ ANTHROPIC_API_KEY: "k" }).model, DEFAULT_ANTHROPIC_MODEL);
    assert.equal(createAIProvider({ ANTHROPIC_API_KEY: "k", ANTHROPIC_MODEL: "claude-sonnet-5-5" }).model, "claude-sonnet-5-5");
    assert.equal(createAIProvider({ OPENROUTER_API_KEY: "k" }).id, "openrouter");
    assert.equal(createAIProvider({ ANTHROPIC_API_KEY: "k", JARVIS_AI_PROVIDER: "openrouter" }).id, "openrouter");
    assert.equal(createAIProvider({ JARVIS_AI_PROVIDER: "anthropic" }).id, "anthropic");
  });

  it("rejects an unknown provider name with a clear configuration error", async () => {
    const provider = createAIProvider({ JARVIS_AI_PROVIDER: "gpt" });
    await assert.rejects(provider.complete([], []), (error: unknown) =>
      error instanceof ProviderError && error.status === 503 && /anthropic" or "openrouter/.test(error.message));
  });
});
