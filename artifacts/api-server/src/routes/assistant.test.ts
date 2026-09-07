import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Writable } from "node:stream";
import pino from "pino";
import { createApp } from "../app";

const API_KEY = "deepseek-test-key-that-must-stay-private";
const originalApiKey = process.env.DEEPSEEK_API_KEY;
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
    delete process.env.DEEPSEEK_API_KEY;
  } else {
    process.env.DEEPSEEK_API_KEY = originalApiKey;
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe("POST /api/assistant/chat", () => {
  it("returns the DeepSeek reply and preserves the provider request shape", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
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
    assert.deepEqual(body, {
      reply: "Live Jarvis response.",
    });
    assert.equal(requestUrl, "https://api.deepseek.com/chat/completions");
    assert(requestInit);
    assert.equal(requestInit.method, "POST");
    assert.equal(
      new Headers(requestInit.headers).get("Authorization"),
      `Bearer ${API_KEY}`,
    );
    const requestBody = JSON.parse(String(requestInit.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      temperature: number;
      max_tokens: number;
    };
    assert.equal(requestBody.model, "deepseek-chat");
    assert.equal(requestBody.temperature, 0.7);
    assert.equal(requestBody.max_tokens, 700);
    assert.deepEqual(
      requestBody.messages.map(({ role, content }) => ({ role, content })),
      [
        {
          role: "system",
          content:
            "You are Jarvis, Faiz's personal assistant. Be helpful, smart, practical, concise, and business-focused. Faiz runs or supports a typing centre. Prioritize useful help with typing, document formatting, applications, forms, customer messages, Malayalam/English translation, office workflows, checklists, and small business decisions. Reply in the language the user primarily uses. If they mix Malayalam and English, naturally mix both. You may use short headings and bullets when useful. Do not pretend to have completed actions you cannot perform. When a request is unclear, ask one focused follow-up question.",
        },
        { role: "user", content: "I need help" },
        { role: "assistant", content: "Of course." },
        { role: "user", content: "Prepare a customer message" },
      ],
    );
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("rejects empty or control-only user input", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    globalThis.fetch = async () => {
      throw new Error("DeepSeek must not be called for invalid input");
    };

    const { response, body } = await requestChat("\u0000 \t\n");

    assert.equal(response.status, 400);
    assert.deepEqual(body, {
      error: "Please send a non-empty message under 4000 characters.",
    });
  });

  it("returns a real configuration error when the API key is missing", async () => {
    delete process.env.DEEPSEEK_API_KEY;
    globalThis.fetch = async () => {
      throw new Error("DeepSeek must not be called without a key");
    };

    const { response, body } = await requestChat("Hello");

    assert.equal(response.status, 503);
    assert.deepEqual(body, {
      error: "Jarvis is not configured yet. Please add the DeepSeek API key.",
    });
  });

  it("does not fabricate an answer after a DeepSeek account failure", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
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
      error: "DeepSeek is currently unavailable for this account.",
    });
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("retries transient provider failures and returns the live reply", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      return attempts < 3
        ? makeResponse({ error: { code: "temporary" } }, 503)
        : makeResponse({
            choices: [{ message: { content: "Recovered live reply." } }],
          });
    };

    const { response, body } = await requestChat("Try again");

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      reply: "Recovered live reply.",
    });
    assert.equal(attempts, 3);
  });

  it("returns a real timeout error without exposing provider details", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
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
        error: "DeepSeek took too long to respond. Please try again.",
      });
      assert.equal(attempts, 3);
      assert(!JSON.stringify(body).includes(API_KEY));
      assert(!logOutput.includes(API_KEY));
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it("returns a real error when DeepSeek provides no usable content", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse({ choices: [{ message: { content: "   " } }] });

    const { response, body } = await requestChat("Translate this form");

    assert.equal(response.status, 502);
    assert.deepEqual(body, {
      error: "DeepSeek returned no usable response.",
    });
  });

  it("preserves Malayalam input and returns a safe error on provider failure", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse({ error: { message: `Provider detail ${API_KEY}` } }, 500);

    const { response, body } = await requestChat(
      "എനിക്ക് ഒരു ചെക്ക്ലിസ്റ്റ് തയ്യാറാക്കാൻ സഹായിക്കൂ",
    );

    assert.equal(response.status, 502);
    assert.deepEqual(body, {
      error: "DeepSeek is unavailable right now. Please try again.",
    });
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });
});