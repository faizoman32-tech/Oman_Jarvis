import { strict as assert } from "node:assert";
import { once } from "node:events";
import { request as httpRequest, type Server } from "node:http";
import { afterEach, describe, it } from "node:test";
import express from "express";
import pino from "pino";
import { createApp } from "../app";
import { requireAuth, type AuthenticatedRequest } from "./auth";

type Probe = { status: number; body: string; headers: Record<string, string | string[] | undefined> };

// node:http lets the test set Host, Origin and Sec-Fetch-Site exactly as a browser
// or a forged client would; fetch() forbids overriding some of them.
function probe(
  port: number,
  path: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function listen(app: express.Express): Promise<{ server: Server; port: number }> {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return { server, port: address.port };
}

function authProbeApp(): express.Express {
  const app = express();
  app.get("/whoami", requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ clientId: req.auth?.clientId });
  });
  return app;
}

describe("requireAuth", () => {
  let server: Server | undefined;
  const originalNodeEnv = process.env["NODE_ENV"];

  afterEach(async () => {
    if (originalNodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = originalNodeEnv;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  it("trusts the local Jarvis app and local tools in development", async () => {
    process.env["NODE_ENV"] = "development";
    const started = await listen(authProbeApp());
    server = started.server;

    const fromApp = await probe(started.port, "/whoami", {
      host: "localhost:5000",
      origin: "http://localhost:5000",
      "sec-fetch-site": "same-origin",
    });
    assert.equal(fromApp.status, 200);

    const sameOriginGet = await probe(started.port, "/whoami", {
      host: "localhost:5000",
      "sec-fetch-site": "same-origin",
    });
    assert.equal(sameOriginGet.status, 200);

    const localTool = await probe(started.port, "/whoami", { host: `127.0.0.1:${started.port}` });
    assert.equal(localTool.status, 200);
  });

  it("rejects cross-site browser requests even when Host is local", async () => {
    process.env["NODE_ENV"] = "development";
    const started = await listen(authProbeApp());
    server = started.server;

    const foreignOrigin = await probe(started.port, "/whoami", {
      host: "localhost:5001",
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    });
    assert.equal(foreignOrigin.status, 401);

    const otherLocalPort = await probe(started.port, "/whoami", {
      host: "localhost:5001",
      origin: "http://localhost:3000",
    });
    assert.equal(otherLocalPort.status, 401);

    const noCorsCrossSite = await probe(started.port, "/whoami", {
      host: "localhost:5001",
      "sec-fetch-site": "cross-site",
    });
    assert.equal(noCorsCrossSite.status, 401);
  });

  it("rejects non-loopback Host headers (LAN clients and DNS rebinding)", async () => {
    process.env["NODE_ENV"] = "development";
    const started = await listen(authProbeApp());
    server = started.server;

    const lan = await probe(started.port, "/whoami", { host: "192.168.1.20:5000" });
    assert.equal(lan.status, 401);

    const rebound = await probe(started.port, "/whoami", {
      host: "attacker.example:5000",
      "sec-fetch-site": "same-origin",
    });
    assert.equal(rebound.status, 401);

    const lookalike = await probe(started.port, "/whoami", { host: "localhost.attacker.example:5000" });
    assert.equal(lookalike.status, 401);
  });

  it("disables the placeholder key, placeholder session and local trust in production", async () => {
    process.env["NODE_ENV"] = "production";
    const started = await listen(authProbeApp());
    server = started.server;

    const devKey = await probe(started.port, "/whoami", {
      host: "localhost:5001",
      "x-api-key": "jarvis_dev_key_placeholder",
    });
    assert.equal(devKey.status, 401);

    const devSession = await probe(started.port, "/whoami", {
      host: "localhost:5001",
      cookie: "jarvis_session=dev_session_placeholder",
    });
    assert.equal(devSession.status, 401);

    const local = await probe(started.port, "/whoami", {
      host: "localhost:5000",
      origin: "http://localhost:5000",
    });
    assert.equal(local.status, 401);
  });

  it("still accepts the placeholder key in development", async () => {
    process.env["NODE_ENV"] = "development";
    const started = await listen(authProbeApp());
    server = started.server;

    const devKey = await probe(started.port, "/whoami", {
      host: "api.example",
      "x-api-key": "jarvis_dev_key_placeholder",
    });
    assert.equal(devKey.status, 200);
  });
});

describe("CORS policy", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  it("grants CORS only to the local Jarvis app origins", async () => {
    const started = await listen(createApp(pino({ enabled: false })));
    server = started.server;

    const local = await probe(started.port, "/api/healthz", { origin: "http://localhost:5000" });
    assert.equal(local.status, 200);
    assert.equal(local.headers["access-control-allow-origin"], "http://localhost:5000");

    const foreign = await probe(started.port, "/api/healthz", { origin: "https://evil.example" });
    assert.equal(foreign.headers["access-control-allow-origin"], undefined);

    const preflight = await probe(
      started.port,
      "/api/conversations",
      {
        origin: "https://evil.example",
        "access-control-request-method": "GET",
      },
      "OPTIONS",
    );
    assert.equal(preflight.headers["access-control-allow-origin"], undefined);
  });
});
