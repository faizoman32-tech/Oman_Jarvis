import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Writable } from "node:stream";
import pino from "pino";
import { createApp } from "../app";
import {
  ToolConfirmationRequiredError,
  ToolRegistry,
} from "../services/tools";

const API_KEY = "openrouter-test-key-that-must-stay-private";
const originalApiKey = process.env.OPENROUTER_API_KEY;
const originalModel = process.env.OPENROUTER_MODEL;
const originalFetch = globalThis.fetch;

type AssistantResponse = {
  reply: string;
};

type ErrorResponse = {
  error: string;
};

let server: Server;
let baseUrl: string;
let logOutput: string;

function makeResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function requestChat(
  message: string,
  history?: Array<{
    role: "user" | "assistant";
    content: string;
  }>,
): Promise<{ response: Response; body: AssistantResponse | ErrorResponse }> {
  const response = await originalFetch(`${baseUrl}/api/assistant/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, ...(history ? { history } : {}) }),
  });

  return {
    response,
    body: (await response.json()) as AssistantResponse | ErrorResponse,
  };
}

beforeEach(async () => {
  logOutput = "";
  const logStream = new Writable({
    write(chunk, _encoding, callback) {
      logOutput += chunk.toString();
      callback();
    },
  });
  const testLogger = pino({ level: "info" }, logStream);
  server = createApp(testLogger).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) {
    delete process.env.OPENROUTER_API_KEY;
  } else {
    process.env.OPENROUTER_API_KEY = originalApiKey;
  }
  if (originalModel === undefined) {
    delete process.env.OPENROUTER_MODEL;
  } else {
    process.env.OPENROUTER_MODEL = originalModel;
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe("POST /api/assistant/chat", () => {
  it("returns the OpenRouter reply and advertises the registered tool", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    globalThis.fetch = async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return makeResponse({
        choices: [{ message: { content: "  Live Jarvis response.  " } }],
      });
    };

    const { response, body } = await requestChat("Prepare a customer message", [
      { role: "user", content: "I need help" },
      { role: "assistant", content: "Of course." },
    ]);

    assert.equal(response.status, 200);
    assert.deepEqual(body, { reply: "Live Jarvis response." });
    assert.equal(requestUrl, "https://openrouter.ai/api/v1/chat/completions");
    assert(requestInit);
    assert.equal(requestInit.method, "POST");
    assert.equal(
      new Headers(requestInit.headers).get("Authorization"),
      `Bearer ${API_KEY}`,
    );

    const requestBody = JSON.parse(String(requestInit.body)) as {
      model: string;
      tools: Array<{
        type: string;
        function: { name: string; parameters: Record<string, unknown> };
      }>;
      messages: Array<{ role: string; content: string }>;
    };
    assert.equal(
      requestBody.model,
      "nvidia/nemotron-3-ultra-550b-a55b:free",
    );
    assert.equal(requestBody.tools.length, 1);
    assert.equal(requestBody.tools[0]?.function.name, "get_current_time");
    assert.equal(requestBody.tools[0]?.function.parameters.type, "object");
    assert.deepEqual(
      requestBody.messages.slice(-3).map(({ role, content }) => ({
        role,
        content,
      })),
      [
        { role: "user", content: "I need help" },
        { role: "assistant", content: "Of course." },
        { role: "user", content: "Prepare a customer message" },
      ],
    );
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("completes the OpenRouter tool-selection and tool-result flow", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    const requestBodies: Array<{
      messages: Array<{
        role: string;
        content: string | null;
        tool_call_id?: string;
        name?: string;
      }>;
      tools?: Array<{ function: { name: string } }>;
    }> = [];

    globalThis.fetch = async (_input, init) => {
      requestBodies.push(
        JSON.parse(String(init?.body)) as (typeof requestBodies)[number],
      );

      if (requestBodies.length === 1) {
        return makeResponse({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call-time-1",
                    type: "function",
                    function: {
                      name: "get_current_time",
                      arguments: "{}",
                    },
                  },
                ],
              },
            },
          ],
        });
      }

      return makeResponse({
        choices: [
          {
            message: {
              role: "assistant",
              content: "It is the current time in Dubai.",
            },
          },
        ],
      });
    };

    const { response, body } = await requestChat("What time is it?");

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      reply: "It is the current time in Dubai.",
    });
    assert.equal(requestBodies.length, 2);
    assert.equal(
      requestBodies[0]?.tools?.[0]?.function.name,
      "get_current_time",
    );

    const toolMessage = requestBodies[1]?.messages.find(
      (message) => message.role === "tool",
    );
    assert(toolMessage);
    assert.equal(toolMessage.tool_call_id, "call-time-1");
    assert.equal(toolMessage.name, "get_current_time");
    assert.match(toolMessage.content ?? "", /Asia\/Dubai/);
    assert.match(toolMessage.content ?? "", /formatted/);
    assert(!JSON.stringify(requestBodies).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("rejects empty or control-only user input", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    globalThis.fetch = async () => {
      throw new Error("OpenRouter must not be called for invalid input");
    };

    const { response, body } = await requestChat("\u0000 \t\n");

    assert.equal(response.status, 400);
    assert.deepEqual(body, {
      error: "Please send a non-empty message under 4000 characters.",
    });
  });

  it("returns a real configuration error when the API key is missing", async () => {
    delete process.env.OPENROUTER_API_KEY;
    globalThis.fetch = async () => {
      throw new Error("OpenRouter must not be called without a key");
    };

    const { response, body } = await requestChat("Hello");

    assert.equal(response.status, 503);
    assert.deepEqual(body, {
      error: "Jarvis is not configured yet. Please add the OpenRouter API key.",
    });
  });

  it("rejects paid OpenRouter model configuration before making a request", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    process.env.OPENROUTER_MODEL = "google/gemma-4-31b-it";
    globalThis.fetch = async () => {
      throw new Error("Paid model configuration must not reach OpenRouter");
    };

    const { response, body } = await requestChat("Hello");

    assert.equal(response.status, 503);
    assert.deepEqual(body, {
      error: "Jarvis is restricted to free OpenRouter models only.",
    });
  });

  it("does not fabricate an answer after an OpenRouter account failure", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse(
        {
          error: {
            type: "invalid_request_error",
            code: "insufficient_balance",
            message: `The credential ${API_KEY} has no balance`,
          },
        },
        402,
      );

    const { response, body } = await requestChat("Hello");

    assert.equal(response.status, 503);
    assert.deepEqual(body, {
      error: "The selected OpenRouter model is unavailable without paid credits.",
    });
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("retries transient provider failures and returns the live reply", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    let attempts = 0;
    globalThis.fetch = async () =>
      (++attempts < 3
        ? makeResponse({ error: { code: "temporary" } }, 503)
        : makeResponse({
            choices: [{ message: { content: "Recovered live reply." } }],
          }));

    const { response, body } = await requestChat("Try again");

    assert.equal(response.status, 200);
    assert.deepEqual(body, { reply: "Recovered live reply." });
    assert.equal(attempts, 3);
  });

  it("returns a real timeout error without exposing provider details", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    const originalSetTimeout = globalThis.setTimeout;
    let attempts = 0;

    globalThis.setTimeout = ((callback: () => void) =>
      originalSetTimeout(callback, 0)) as typeof setTimeout;
    globalThis.fetch = async (_input, init) => {
      attempts += 1;
      await new Promise<void>((resolve) => {
        init?.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw new DOMException("The operation was aborted.", "AbortError");
    };

    try {
      const { response, body } = await requestChat("Wait for Jarvis");

      assert.equal(response.status, 504);
      assert.deepEqual(body, {
        error: "OpenRouter took too long to respond. Please try again.",
      });
      assert.equal(attempts, 3);
      assert(!JSON.stringify(body).includes(API_KEY));
      assert(!logOutput.includes(API_KEY));
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it("returns a real error when OpenRouter provides no usable content", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse({ choices: [{ message: { content: "   " } }] });

    const { response, body } = await requestChat("Translate this form");

    assert.equal(response.status, 502);
    assert.deepEqual(body, {
      error: "OpenRouter returned no usable response.",
    });
  });

  it("preserves Malayalam input and returns a safe error on provider failure", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse({ error: { message: `Provider detail ${API_KEY}` } }, 500);

    const { response, body } = await requestChat(
      "എനിക്ക് ഒരു ചെക്ക്ലിസ്റ്റ് തയ്യാറാക്കാൻ സഹായിക്കൂ",
    );

    assert.equal(response.status, 502);
    assert.deepEqual(body, {
      error: "OpenRouter is unavailable right now. Please try again.",
    });
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("aborts OpenRouter and skips the error response when the client disconnects", async () => {
    process.env.OPENROUTER_API_KEY = API_KEY;
    let requestSignal: AbortSignal | undefined;
    let providerStartedResolve!: () => void;
    let providerAbortedResolve!: () => void;
    const providerStarted = new Promise<void>((resolve) => {
      providerStartedResolve = resolve;
    });
    const providerAborted = new Promise<void>((resolve) => {
      providerAbortedResolve = resolve;
    });

    globalThis.fetch = async (_input, init) => {
      requestSignal = init?.signal ?? undefined;
      providerStartedResolve();

      await new Promise<void>((_resolve, reject) => {
        requestSignal?.addEventListener(
          "abort",
          () => {
            providerAbortedResolve();
            reject(new DOMException("The operation was aborted.", "AbortError"));
          },
          { once: true },
        );
      });

      throw new Error("The provider should have been aborted");
    };

    const clientController = new AbortController();
    const clientResponse = originalFetch(`${baseUrl}/api/assistant/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Help me make a checklist" }),
      signal: clientController.signal,
    });

    await providerStarted;
    clientController.abort();
    await clientResponse.catch(() => undefined);
    await providerAborted;
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert(requestSignal);
    assert.equal(requestSignal.aborted, true);
    assert(!logOutput.includes("Jarvis request failed"));
    assert(!logOutput.includes(API_KEY));
  });
});

describe("ToolRegistry", () => {
  it("requires confirmation before executing sensitive tools", async () => {
    const registry = new ToolRegistry();
    let executed = false;

    registry.register({
      name: "sensitive_test_tool",
      description: "Test-only sensitive action.",
      permission: "confirmation_required",
      inputSchema: {
        description: "No input.",
        jsonSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        parse: () => ({}),
      },
      execute: () => {
        executed = true;
        return { ok: true };
      },
    });

    await assert.rejects(
      registry.execute("sensitive_test_tool", {}),
      ToolConfirmationRequiredError,
    );
    assert.equal(executed, false);
  });
});
