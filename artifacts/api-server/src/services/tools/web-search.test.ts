import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createToolRegistry } from "./index";
import { ToolHandlerError } from "./types";
import { webSearchTool } from "./web-search";

type FetchCall = { url: URL; headers: Headers };

const TEST_KEY = "test-brave-key-not-real";
const originalFetch = globalThis.fetch;
const originalKey = process.env.BRAVE_SEARCH_API_KEY;
let calls: FetchCall[] = [];

function stubFetch(respond: () => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(input instanceof Request ? input.url : input), headers: new Headers(init?.headers) });
    return respond();
  }) as typeof fetch;
}

async function run(input: unknown) {
  return webSearchTool.execute(webSearchTool.inputSchema.parse(input), {});
}

async function assertSearchFails(pattern: RegExp): Promise<void> {
  await assert.rejects(run({ query: "jarvis" }), (error: unknown) => {
    assert(error instanceof ToolHandlerError);
    assert.equal(error.code, "execution_failed");
    assert.match(error.message, pattern);
    assert(!error.message.includes(TEST_KEY));
    return true;
  });
}

describe("web_search tool", () => {
  beforeEach(() => {
    calls = [];
    process.env.BRAVE_SEARCH_API_KEY = TEST_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = originalKey;
  });

  it("queries the Brave Search API and returns clean, capped results", async () => {
    stubFetch(() =>
      Response.json({
        web: {
          results: [
            { title: "Jarvis <b>docs</b>", url: "https://example.com/docs", description: "Fast &amp; <strong>safe</strong>" },
            { title: "No URL", description: "dropped" },
            { title: "Script link", url: "javascript:alert(1)", description: "dropped" },
            { title: "Second", url: "https://example.org/", description: "" },
            { title: "Third", url: "https://example.net/", description: "over the limit" },
          ],
        },
      }),
    );

    const result = await run({ query: "  jarvis assistant  ", maxResults: 2 });

    assert.deepEqual(result, {
      query: "jarvis assistant",
      results: [
        { title: "Jarvis docs", url: "https://example.com/docs", snippet: "Fast & safe" },
        { title: "Second", url: "https://example.org/", snippet: "No preview available." },
      ],
      resultCount: 2,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url.origin + calls[0]!.url.pathname, "https://api.search.brave.com/res/v1/web/search");
    assert.equal(calls[0]!.url.searchParams.get("q"), "jarvis assistant");
    assert.equal(calls[0]!.url.searchParams.get("count"), "2");
    assert.equal(calls[0]!.headers.get("x-subscription-token"), TEST_KEY);
    assert(!calls[0]!.url.search.includes(TEST_KEY));
  });

  it("returns an empty result list when the provider finds nothing", async () => {
    stubFetch(() => Response.json({ query: { original: "zzz" } }));
    assert.deepEqual(await run({ query: "zzz" }), { query: "zzz", results: [], resultCount: 0 });
  });

  it("distinguishes auth, quota, rate-limit, provider and network failures", async () => {
    const cases: Array<[number, RegExp]> = [
      [401, /rejected the configured key/],
      [403, /rejected the configured key/],
      [402, /no remaining quota/],
      [429, /rate limited/],
      [503, /temporarily unavailable/],
      [400, /status 400/],
    ];
    for (const [status, pattern] of cases) {
      stubFetch(() => new Response("{}", { status }));
      await assertSearchFails(pattern);
    }

    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    await assertSearchFails(/could not reach the search provider/);

    stubFetch(() => new Response("not json", { status: 200 }));
    await assertSearchFails(/unreadable response/);
  });

  it("fails clearly without calling the network when no key is configured", async () => {
    delete process.env.BRAVE_SEARCH_API_KEY;
    stubFetch(() => Response.json({}));
    await assertSearchFails(/not configured/);
    assert.equal(calls.length, 0);
  });

  it("is only offered to the model when a key is configured", () => {
    const names = () => createToolRegistry().getRegisteredDefinitions().map((tool) => tool.function.name);

    assert(names().includes("web_search"));
    delete process.env.BRAVE_SEARCH_API_KEY;
    assert(!names().includes("web_search"));
  });

  it("validates its arguments", () => {
    const parse = webSearchTool.inputSchema.parse;
    assert.throws(() => parse({}));
    assert.throws(() => parse({ query: "   " }));
    assert.throws(() => parse({ query: "x".repeat(501) }));
    assert.throws(() => parse({ query: "a", maxResults: 0 }));
    assert.throws(() => parse({ query: "a", maxResults: 6 }));
    assert.throws(() => parse({ query: "a", maxResults: 1.5 }));
    assert.throws(() => parse({ query: "a", extra: true }));
  });
});
