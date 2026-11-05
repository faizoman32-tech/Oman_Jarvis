import type { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger";
import type { AuthenticatedRequest } from "./auth";

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REQUESTS = 100;
const CLEANUP_INTERVAL_MS = 5 * 60_000;

export interface RateLimitConfig {
  windowMs?: number;
  maxRequests?: number;
  keyGenerator?: (req: Request) => string;
  skipSuccessfulRequests?: boolean;
  skipFailedRequests?: boolean;
  handler?: (req: Request, res: Response) => void;
}

function clientKey(scope: string, req: Request): string {
  const clientId = (req as AuthenticatedRequest).auth?.clientId;
  if (clientId) return `${scope}:auth:${clientId}`;
  return `${scope}:ip:${req.ip || req.socket.remoteAddress || "unknown"}`;
}

export class RateLimiter {
  private store = new Map<string, RateLimitEntry>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly keyGenerator: (req: Request) => string;
  private readonly skipSuccessfulRequests: boolean;
  private readonly skipFailedRequests: boolean;
  private readonly handler: (req: Request, res: Response) => void;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(config: RateLimitConfig = {}) {
    this.windowMs = config.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxRequests = config.maxRequests ?? DEFAULT_MAX_REQUESTS;
    this.keyGenerator = config.keyGenerator ?? this.defaultKeyGenerator;
    this.skipSuccessfulRequests = config.skipSuccessfulRequests ?? false;
    this.skipFailedRequests = config.skipFailedRequests ?? false;
    this.handler = config.handler ?? this.defaultHandler;

    this.startCleanupTimer();
  }

  // Bucket by authenticated client, otherwise by IP. Never by a client-supplied,
  // unverified credential: an attacker could rotate fake keys to get a fresh bucket
  // per request (defeating brute-force limits), and the key would reach the logs.
  private defaultKeyGenerator(req: Request): string {
    return clientKey("global", req);
  }

  private defaultHandler(req: Request, res: Response): void {
    res.status(429).json({
      error: "Too many requests",
      message: "Rate limit exceeded. Please try again later.",
      retryAfter: Math.ceil(this.windowMs / 1000),
    });
  }

  private startCleanupTimer(): void {
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.store.entries()) {
        if (entry.resetAt < now) {
          this.store.delete(key);
        }
      }
    }, CLEANUP_INTERVAL_MS);

    if (this.cleanupTimer.unref) {
      this.cleanupTimer.unref();
    }
  }

  stop(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.store.clear();
  }

  middleware(): (req: Request, res: Response, next: NextFunction) => void {
    return (req: Request, res: Response, next: NextFunction): void => {
      const key = this.keyGenerator(req);
      const now = Date.now();
      const entry = this.store.get(key);

      if (!entry || entry.resetAt < now) {
        this.store.set(key, { count: 1, resetAt: now + this.windowMs });
        res.setHeader("X-RateLimit-Limit", this.maxRequests);
        res.setHeader("X-RateLimit-Remaining", this.maxRequests - 1);
        res.setHeader("X-RateLimit-Reset", Math.ceil((now + this.windowMs) / 1000));
        return next();
      }

      if (entry.count >= this.maxRequests) {
        const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
        res.setHeader("X-RateLimit-Limit", this.maxRequests);
        res.setHeader("X-RateLimit-Remaining", 0);
        res.setHeader("X-RateLimit-Reset", Math.ceil(entry.resetAt / 1000));
        res.setHeader("Retry-After", retryAfter);
        logger.warn({ key, count: entry.count, limit: this.maxRequests }, "Rate limit exceeded");
        return this.handler(req, res);
      }

      entry.count++;
      res.setHeader("X-RateLimit-Limit", this.maxRequests);
      res.setHeader("X-RateLimit-Remaining", this.maxRequests - entry.count);
      res.setHeader("X-RateLimit-Reset", Math.ceil(entry.resetAt / 1000));
      next();
    };
  }

  /** Forgets all counts (used to isolate tests from each other). */
  reset(): void {
    this.store.clear();
  }

  getStats(): { totalKeys: number; entries: Array<{ key: string; count: number; resetAt: number }> } {
    const now = Date.now();
    const entries: Array<{ key: string; count: number; resetAt: number }> = [];
    for (const [key, entry] of this.store.entries()) {
      if (entry.resetAt >= now) {
        entries.push({ key, count: entry.count, resetAt: entry.resetAt });
      }
    }
    return { totalKeys: entries.length, entries };
  }

  resetKey(key: string): boolean {
    return this.store.delete(key);
  }
}

export function createRateLimiter(config?: RateLimitConfig): RateLimiter {
  return new RateLimiter(config);
}

export const globalRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 100,
});

export const strictRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  keyGenerator: (req) => clientKey("strict", req),
});

export const approvalRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyGenerator: (req) => clientKey("approval", req),
});