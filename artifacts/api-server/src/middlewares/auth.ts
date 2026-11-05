import type { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger";

export type AuthenticatedRequest = Request & {
  auth?: {
    type: "api_key" | "session";
    clientId: string;
    scopes: string[];
  };
};

const API_KEY_HEADER = "x-api-key";
const API_KEY_PREFIX = "jarvis_";

function isProduction(): boolean {
  return process.env["NODE_ENV"] === "production";
}

// Development-only credentials. They are public in this repository, so they must
// never authenticate anything when NODE_ENV is "production".
const DEV_API_KEY = "jarvis_dev_key_placeholder";
const DEV_SESSION_ID = "dev_session_placeholder";

const VALID_API_KEYS = new Map<string, { clientId: string; scopes: string[] }>([
  [DEV_API_KEY, { clientId: "jarvis-dev", scopes: ["chat", "tools", "approvals", "memory"] }],
]);

function validateApiKey(key: string): { clientId: string; scopes: string[] } | null {
  if (!key.startsWith(API_KEY_PREFIX)) return null;
  if (key === DEV_API_KEY && isProduction()) return null;
  return VALID_API_KEYS.get(key) ?? null;
}

function extractApiKey(req: Request): string | null {
  const headerKey = req.get(API_KEY_HEADER);
  if (headerKey) return headerKey;

  const authHeader = req.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  return null;
}

function extractSessionCookie(req: Request): string | null {
  const cookie = req.get("cookie");
  if (!cookie) return null;

  const match = cookie.match(/jarvis_session=([^;]+)/);
  return match ? match[1] : null;
}

function validateSession(sessionId: string): { clientId: string; scopes: string[] } | null {
  if (sessionId === DEV_SESSION_ID && !isProduction()) {
    return { clientId: "jarvis-local", scopes: ["chat", "tools", "approvals", "memory"] };
  }
  return null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const apiKey = extractApiKey(req);
  if (apiKey) {
    const validated = validateApiKey(apiKey);
    if (validated) {
      req.auth = { type: "api_key", ...validated };
      return next();
    }
    logger.warn({ keyPrefix: apiKey.slice(0, 8) }, "Invalid API key attempted");
    res.status(401).json({ error: "Invalid API key" });
    return;
  }

  const sessionId = extractSessionCookie(req);
  if (sessionId) {
    const validated = validateSession(sessionId);
    if (validated) {
      req.auth = { type: "session", ...validated };
      return next();
    }
    logger.warn({ sessionPrefix: sessionId.slice(0, 8) }, "Invalid session attempted");
    res.status(401).json({ error: "Invalid or expired session" });
    return;
  }

  if (!isProduction() && isTrustedLocalRequest(req)) {
    req.auth = { type: "session", clientId: "jarvis-local", scopes: ["chat", "tools", "approvals", "memory"] };
    return next();
  }

  res.status(401).json({ error: "Authentication required. Provide API key via X-API-Key header or Authorization: Bearer header, or valid session cookie." });
}

export const LOCAL_APP_ORIGINS: ReadonlySet<string> = new Set([
  "http://localhost:5000",
  "http://127.0.0.1:5000",
]);

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostnameOf(host: string): string {
  // Strip the port, keeping bracketed IPv6 literals intact.
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
}

// Development-only trust for requests from this machine's own Jarvis app.
// The Host header must name a loopback host (this blocks LAN clients and DNS
// rebinding, because the Vite proxy forwards the browser's Host unchanged), and a
// browser request must not come from another site: browsers always send Origin on
// cross-origin fetches and Sec-Fetch-Site on all fetches, and pages cannot forge
// either header. Non-browser tools on this machine send neither and stay trusted.
function isTrustedLocalRequest(req: Request): boolean {
  const host = req.get("host");
  if (!host || !LOCAL_HOSTNAMES.has(hostnameOf(host).toLowerCase())) {
    return false;
  }

  const origin = req.get("origin");
  if (origin !== undefined && !LOCAL_APP_ORIGINS.has(origin)) {
    return false;
  }

  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
    return origin !== undefined;
  }

  return true;
}

export function requireScope(...requiredScopes: string[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const hasScope = requiredScopes.every(scope => req.auth!.scopes.includes(scope));
    if (!hasScope) {
      res.status(403).json({ error: `Insufficient permissions. Required scopes: ${requiredScopes.join(", ")}` });
      return;
    }
    next();
  };
}

export function registerApiKey(key: string, clientId: string, scopes: string[]): void {
  if (!key.startsWith(API_KEY_PREFIX)) {
    throw new Error(`API key must start with "${API_KEY_PREFIX}"`);
  }
  VALID_API_KEYS.set(key, { clientId, scopes });
}

export function revokeApiKey(key: string): boolean {
  return VALID_API_KEYS.delete(key);
}

export function listApiKeys(): Array<{ key: string; clientId: string; scopes: string[] }> {
  return Array.from(VALID_API_KEYS.entries()).map(([key, value]) => ({
    key: `${key.slice(0, 8)}...${key.slice(-4)}`,
    ...value,
  }));
}