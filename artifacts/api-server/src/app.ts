import express, { type ErrorRequestHandler, type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import type { Logger } from "pino";
import { publicApiRouter, protectedApiRouter } from "./routes";
import type { IRouter } from "express";
import { logger } from "./lib/logger";
import { LOCAL_APP_ORIGINS, requireAuth } from "./middlewares/auth";
import { globalRateLimiter } from "./middlewares/rate-limit";

export function createApp(appLogger: Logger = logger, customRouter?: IRouter): Express {
  const app: Express = express();

  app.use(
    pinoHttp({
      logger: appLogger,
      serializers: {
        req(req) {
          return {
            id: req.id,
            method: req.method,
            url: req.url?.split("?")[0],
          };
        },
        res(res) {
          return {
            statusCode: res.statusCode,
          };
        },
      },
    }),
  );
  // The Jarvis web app reaches the API through its same-origin dev proxy, so CORS
  // is only granted to the local app origins, never to arbitrary sites.
  app.use(cors({ origin: (origin, callback) => callback(null, origin !== undefined && LOCAL_APP_ORIGINS.has(origin)) }));
  // Document uploads carry their own, larger JSON limit (routes/records.ts);
  // everything else keeps the default small limit.
  const jsonBody = express.json();
  app.use((req, res, next) => (req.path === "/api/documents" ? next() : jsonBody(req, res, next)));
  app.use(express.urlencoded({ extended: true }));

  app.use("/api", globalRateLimiter.middleware());

  if (customRouter) {
    app.use("/api", customRouter);
  } else {
    app.use("/api", publicApiRouter);
    app.use("/api", requireAuth, protectedApiRouter);
  }

  const unhandledApiError: ErrorRequestHandler = (error, _req, res, _next) => {
    // Body-parser errors are the client's mistake, not a server failure.
    const bodyError = (error as { type?: unknown } | undefined)?.type;
    if (bodyError === "entity.parse.failed" && !res.headersSent) {
      res.status(400).json({ error: "The request body is not valid JSON." });
      return;
    }
    if (bodyError === "entity.too.large" && !res.headersSent) {
      res.status(413).json({ error: "The request body is too large." });
      return;
    }
    appLogger.error(
      { errorName: error instanceof Error ? error.name : "unknown" },
      "Unhandled API error",
    );
    if (!res.headersSent) {
      res.status(500).json({ error: "The server could not complete the request." });
    }
  };
  app.use(unhandledApiError);

  return app;
}

const app = createApp();

export default app;
