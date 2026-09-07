import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Writable } from "node:stream";
import pino from "pino";
import { SendAssistantMessageResponse } from "@workspace/api-zod";
import { createApp } from "../app";

const API_KEY = "deepseek-test-key-that-must-stay-private";
const originalApiKey = process.env.DEEPSEEK_API_KEY;
const originalFetch = globalThis.fetch;

type AssistantResponse = {
  reply: string;
  demoMode: boolean;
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
): Promise<{ response: Response; body: AssistantResponse }> {
  const response = await originalFetch(`${baseUrl}/api/assistant/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, ...(history ? { history } : {}) }),
  });

  return {
    response,
    body: (await response.json()) as AssistantResponse,
  };
}

function assertSafeFallback(
  response: Response,
  body: AssistantResponse,
  expectedReply: RegExp,
  forbiddenResponseText?: string,
): void {
  const payload = SendAssistantMessageResponse.parse(body);

  assert.equal(response.status, 200);
  assert.equal(payload.demoMode, true);
  assert.match(payload.reply, expectedReply);
  assert(!JSON.stringify(payload).includes(API_KEY));
  assert(!logOutput.includes(API_KEY));

  if (forbiddenResponseText) {
    assert(!JSON.stringify(payload).includes(forbiddenResponseText));
    assert(!logOutput.includes(forbiddenResponseText));
  }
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
      demoMode: false,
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

  it("returns a friendly demo fallback when the API key is missing", async () => {
    delete process.env.DEEPSEEK_API_KEY;
    globalThis.fetch = async () => {
      throw new Error("DeepSeek should not be called without a key");
    };

    const { response, body } = await requestChat("Hello");

    assert.equal(response.status, 200);
    assert.equal(body.demoMode, true);
    assert.match(body.reply, /Demo mode is active/i);
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("returns a valid Malayalam fallback when the API key is missing", async () => {
    delete process.env.DEEPSEEK_API_KEY;
    globalThis.fetch = async () => {
      throw new Error("DeepSeek should not be called without a key");
    };

    const { response, body } = await requestChat("നമസ്കാരം, എനിക്ക് സഹായം വേണം");

    assertSafeFallback(response, body, /[\u0D00-\u0D7F]/);
    assert.match(body.reply, /ഡെമോ മോഡ് സജീവമാണ്/);
  });

  it("returns a fallback and redacts credentials after an upstream error", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    globalThis.fetch = async () => {
      throw new Error(`request failed while using ${API_KEY}`);
    };

    const { response, body } = await requestChat("Help me make a checklist");

    assert.equal(response.status, 200);
    assert.equal(body.demoMode, true);
    assert.match(body.reply, /ready to help/i);
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("returns a valid Malayalam fallback without upstream error details", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    const upstreamErrorBody = `DeepSeek upstream failure: ${API_KEY}`;
    globalThis.fetch = async () => {
      throw new Error(upstreamErrorBody);
    };

    const { response, body } = await requestChat(
      "എനിക്ക് ഒരു ചെക്ക്ലിസ്റ്റ് തയ്യാറാക്കാൻ സഹായിക്കൂ",
    );

    assertSafeFallback(
      response,
      body,
      /[\u0D00-\u0D7F]/,
      upstreamErrorBody,
    );
    assert.match(body.reply, /Jarvis ഇപ്പോൾ ഡെമോ മോഡിൽ പ്രവർത്തിക്കുന്നു/);
  });

  it("aborts a stalled DeepSeek request and returns the normal fallback", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    const originalSetTimeout = globalThis.setTimeout;
    let requestSignal: AbortSignal | undefined;

    globalThis.setTimeout = ((callback: () => void) =>
      originalSetTimeout(callback, 0)) as typeof setTimeout;
    globalThis.fetch = async (_input, init) => {
      requestSignal = init?.signal ?? undefined;
      await new Promise<void>((resolve) => {
        requestSignal?.addEventListener("abort", () => resolve(), {
          once: true,
        });
      });
      throw new DOMException("The operation was aborted.", "AbortError");
    };

    try {
      const { response, body } = await requestChat(
        "Help me make a checklist",
      );

      assert.equal(response.status, 200);
      assert.equal(body.demoMode, true);
      assert.match(body.reply, /ready to help/i);
      assert(requestSignal);
      assert.equal(requestSignal.aborted, true);
      assert(!JSON.stringify(body).includes(API_KEY));
      assert(!logOutput.includes(API_KEY));
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it("returns a fallback when DeepSeek responds without usable content", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse({ choices: [{ message: { content: "   " } }] });

    const { response, body } = await requestChat("Translate this form");

    assert.equal(response.status, 200);
    assert.equal(body.demoMode, true);
    assert.match(body.reply, /ready to help/i);
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });

  it("returns a valid Malayalam fallback when DeepSeek responds empty", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse({ choices: [{ message: { content: "   " } }] });

    const { response, body } = await requestChat(
      "ഈ ഫോം മലയാളത്തിലേക്ക് വിവർത്തനം ചെയ്യൂ",
    );

    assertSafeFallback(response, body, /[\u0D00-\u0D7F]/);
    assert.match(body.reply, /Jarvis ഇപ്പോൾ ഡെമോ മോഡിൽ പ്രവർത്തിക്കുന്നു/);
  });

  it("returns a fallback for non-success responses without exposing the upstream body", async () => {
    process.env.DEEPSEEK_API_KEY = API_KEY;
    globalThis.fetch = async () =>
      makeResponse(
        {
          error: {
            type: "invalid_request_error",
            code: "invalid_api_key",
            message: `The credential ${API_KEY} is invalid`,
          },
        },
        401,
      );

    const { response, body } = await requestChat("Hello");

    assert.equal(response.status, 200);
    assert.equal(body.demoMode, true);
    assert.match(body.reply, /online and ready/i);
    assert(!JSON.stringify(body).includes(API_KEY));
    assert(!logOutput.includes(API_KEY));
  });
});
