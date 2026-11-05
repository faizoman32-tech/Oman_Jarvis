import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

// Node races each resolved address (IPv6 and IPv4) with only 250 ms per attempt by
// default. On higher-latency links the TCP handshake to a remote Postgres host
// (e.g. Neon) takes longer than that, so every attempt is abandoned and connect
// fails with ETIMEDOUT after ~0.8 s. Give each attempt enough time to complete.
const MIN_CONNECT_ATTEMPT_TIMEOUT_MS = 2_500;
if (getDefaultAutoSelectFamilyAttemptTimeout() < MIN_CONNECT_ATTEMPT_TIMEOUT_MS) {
  setDefaultAutoSelectFamilyAttemptTimeout(MIN_CONNECT_ATTEMPT_TIMEOUT_MS);
}

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool, { schema });

export * from "./schema";
