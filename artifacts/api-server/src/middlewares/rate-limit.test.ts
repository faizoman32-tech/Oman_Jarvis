import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, describe, it } from "node:test";
import express from "express";
import { createRateLimiter, type RateLimiter } from "./rate-limit";
import type { AuthenticatedRequest } from "./auth";

async function listen(limiter: RateLimiter, clientIdHeader = false): Promise<{ server: Server; url: string }> {
  const app = express();
  if (clientIdHeader) {
    // Simulates requireAuth having verified the caller before the limiter runs.
    app.use((req: AuthenticatedRequest, _res, next) => {
      const clientId = req.get("x-test-client");
      if (clientId) req.auth = { type: "api_key", clientId, scopes: [] };
      next();
    });
  }
  app.use(limiter.middleware());
  app.get("/", (_req, res) => {
    res.json({ ok: true });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

describe("RateLimiter", () => {
  let server: Server | undefined;
  let limiter: RateLimiter | undefined;

  afterEach(async () => {
    limiter?.stop();
    limiter = undefined;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  it("allows requests up to the limit, then returns 429 with headers", async () => {
    limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 3 });
    const started = await listen(limiter);
    server = started.server;

    const statuses: number[] = [];
    let last: Response | undefined;
    for (let i = 0; i < 4; i++) {
      last = await fetch(started.url);
      statuses.push(last.status);
      if (i === 0) {
        assert.equal(last.headers.get("x-ratelimit-limit"), "3");
        assert.equal(last.headers.get("x-ratelimit-remaining"), "2");
        assert(Number(last.headers.get("x-ratelimit-reset")) > Date.now() / 1000);
      }
    }

    assert.deepEqual(statuses, [200, 200, 200, 429]);
    assert.equal(last!.headers.get("x-ratelimit-remaining"), "0");
    const retryAfter = Number(last!.headers.get("retry-after"));
    assert(retryAfter > 0 && retryAfter <= 60);
  });

  it("cannot be bypassed by sending a different made-up API key on each request", async () => {
    limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });
    const started = await listen(limiter);
    server = started.server;

    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await fetch(started.url, { headers: { "x-api-key": `jarvis_guess_${i}` } });
      statuses.push(response.status);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
  });

  it("keeps separate budgets for separately authenticated clients", async () => {
    limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1 });
    const started = await listen(limiter, true);
    server = started.server;

    const a1 = await fetch(started.url, { headers: { "x-test-client": "client-a" } });
    const a2 = await fetch(started.url, { headers: { "x-test-client": "client-a" } });
    const b1 = await fetch(started.url, { headers: { "x-test-client": "client-b" } });
    assert.deepEqual([a1.status, a2.status, b1.status], [200, 429, 200]);
  });

  it("starts a fresh window after the previous one expires", async () => {
    limiter = createRateLimiter({ windowMs: 150, maxRequests: 1 });
    const started = await listen(limiter);
    server = started.server;

    assert.equal((await fetch(started.url)).status, 200);
    assert.equal((await fetch(started.url)).status, 429);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await fetch(started.url)).status, 200);
  });
});
