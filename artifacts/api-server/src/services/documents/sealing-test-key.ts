import { randomBytes } from "node:crypto";

/**
 * Test-only encryption key for sealing sensitive documents. Imported first by test files so they never
 * depend on, or touch, the real JARVIS_TOKEN_KEY.
 */
process.env.JARVIS_TOKEN_KEY = randomBytes(32).toString("base64");
