import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, oauthConnectionsTable, type ConnectionStatus } from "@workspace/db";
import { decryptSecret, encryptSecret, tokenKeyProblem } from "./crypto";

export const GOOGLE_PROVIDER = "google";

/** Least access Jarvis needs: read mail, write drafts/send, read/write sheets, list spreadsheet names. */
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.metadata.readonly",
] as const;
const REQUIRED_API_SCOPES = GOOGLE_SCOPES.filter((scope) => scope.startsWith("https://"));

export type GoogleEndpoints = {
  auth: string;
  token: string;
  revoke: string;
  userinfo: string;
  gmail: string;
  drive: string;
  sheets: string;
};

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  userinfo: "https://openidconnect.googleapis.com/v1/userinfo",
  gmail: "https://gmail.googleapis.com/gmail/v1",
  drive: "https://www.googleapis.com/drive/v3",
  sheets: "https://sheets.googleapis.com/v4",
};

export const DEFAULT_GOOGLE_REDIRECT_URI = "http://localhost:5001/api/integrations/google/callback";

export type GoogleConfig = { clientId: string; clientSecret: string; redirectUri: string };

export function googleConfigFromEnv(env: NodeJS.ProcessEnv = process.env):
  | { enabled: false; reason: string }
  | ({ enabled: true } & GoogleConfig) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return { enabled: false, reason: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set." };
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    return { enabled: false, reason: "GOOGLE_CLIENT_ID does not look like a Google OAuth client id (…apps.googleusercontent.com)." };
  }
  const keyProblem = tokenKeyProblem(env);
  if (keyProblem) return { enabled: false, reason: keyProblem };
  return { enabled: true, clientId, clientSecret, redirectUri: env.GOOGLE_REDIRECT_URI?.trim() || DEFAULT_GOOGLE_REDIRECT_URI };
}

export type GoogleErrorKind =
  | "not_configured"
  | "not_connected"
  | "reconnect_required"
  | "auth_failed"
  | "permission"
  | "api_disabled"
  | "not_found"
  | "rate_limited"
  | "unavailable"
  | "timeout"
  | "network"
  | "invalid_request"
  | "verification_failed";

/** Safe, user-facing Google failure. Messages never contain tokens or secrets. */
export class GoogleError extends Error {
  constructor(readonly kind: GoogleErrorKind, message: string, readonly status = 0) {
    super(message);
    this.name = "GoogleError";
  }
}

export type GoogleConnectionView = {
  provider: "google";
  configured: boolean;
  configurationProblem: string | null;
  status: ConnectionStatus | "disconnected";
  accountEmail: string | null;
  scopes: string[];
  connectedAt: string | null;
  lastError: string | null;
};

type Pending = { ownerKey: string; verifier: string; expiresAt: number };
type TokenResponse = { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; error?: string; error_description?: string };

export type GoogleServiceOptions = {
  endpoints?: Partial<GoogleEndpoints>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
};

const STATE_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

/** Google OAuth connection for one Jarvis owner: connect, refresh, disconnect, status. */
export class GoogleConnectionService {
  readonly endpoints: GoogleEndpoints;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly config: GoogleConfig, options: GoogleServiceOptions = {}) {
    this.endpoints = { ...GOOGLE_ENDPOINTS, ...options.endpoints };
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.env = options.env ?? process.env;
  }

  /** Builds Google's consent URL. The state is one-time and tied to this owner (CSRF protection), with PKCE. */
  startConnect(ownerKey: string): string {
    for (const [state, entry] of this.pending) if (entry.expiresAt < this.now()) this.pending.delete(state);
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    this.pending.set(state, { ownerKey, verifier, expiresAt: this.now() + STATE_TTL_MS });
    const url = new URL(this.endpoints.auth);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: "code",
      scope: GOOGLE_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    }).toString();
    return url.toString();
  }

  private async post(url: string, form: Record<string, string>): Promise<{ status: number; body: TokenResponse }> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new GoogleError(timedOut ? "timeout" : "network", timedOut ? "Google did not answer in time." : "Google could not be reached.");
    }
    const body = (await response.json().catch(() => ({}))) as TokenResponse;
    return { status: response.status, body };
  }

  /** Completes the consent flow. Returns the owner and the connected account. */
  async finishConnect(state: string, code: string): Promise<{ ownerKey: string; accountEmail: string }> {
    const entry = this.pending.get(state);
    this.pending.delete(state);
    if (!entry || entry.expiresAt < this.now()) {
      throw new GoogleError("invalid_request", "This Google sign-in link has expired or was already used. Start again from Jarvis.");
    }
    const token = await this.post(this.endpoints.token, {
      grant_type: "authorization_code",
      code,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: this.config.redirectUri,
      code_verifier: entry.verifier,
    });
    if (token.status !== 200 || !token.body.access_token) {
      throw new GoogleError("auth_failed", `Google refused the sign-in (${String(token.body.error ?? token.status)}).`, token.status);
    }
    if (!token.body.refresh_token) {
      throw new GoogleError(
        "auth_failed",
        "Google did not give Jarvis lasting access. Remove Jarvis at https://myaccount.google.com/permissions and connect again.",
      );
    }
    const granted = (token.body.scope ?? "").split(/\s+/).filter(Boolean);
    const missing = REQUIRED_API_SCOPES.filter((scope) => !granted.includes(scope));
    if (missing.length) {
      throw new GoogleError(
        "permission",
        `Some permissions were not allowed (${missing.map((scope) => scope.split("/").pop()).join(", ")}). Connect again and tick every box.`,
      );
    }
    const accountEmail = await this.fetchEmail(token.body.access_token);
    const expiresAt = new Date(this.now() + (token.body.expires_in ?? 3600) * 1000);
    const values = {
      accountEmail,
      scopes: granted.join(" "),
      refreshTokenEnc: encryptSecret(token.body.refresh_token, this.env),
      accessTokenEnc: encryptSecret(token.body.access_token, this.env),
      accessTokenExpiresAt: expiresAt,
      status: "connected" as const,
      lastError: null,
      connectedAt: new Date(this.now()),
      updatedAt: new Date(this.now()),
    };
    await db.insert(oauthConnectionsTable).values({ ownerKey: entry.ownerKey, provider: GOOGLE_PROVIDER, ...values })
      .onConflictDoUpdate({ target: [oauthConnectionsTable.ownerKey, oauthConnectionsTable.provider], set: values });
    return { ownerKey: entry.ownerKey, accountEmail };
  }

  private async fetchEmail(accessToken: string): Promise<string> {
    try {
      const response = await this.fetchImpl(this.endpoints.userinfo, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const body = (await response.json()) as { email?: string };
      if (response.ok && typeof body.email === "string") return body.email;
    } catch {
      // Fall through: the account is connected even if its address is not shown.
    }
    return "unknown account";
  }

  private async row(ownerKey: string) {
    const [row] = await db.select().from(oauthConnectionsTable)
      .where(and(eq(oauthConnectionsTable.ownerKey, ownerKey), eq(oauthConnectionsTable.provider, GOOGLE_PROVIDER)));
    return row;
  }

  async status(ownerKey: string): Promise<GoogleConnectionView> {
    const row = await this.row(ownerKey);
    return {
      provider: "google",
      configured: true,
      configurationProblem: null,
      status: row?.status ?? "disconnected",
      accountEmail: row?.accountEmail ?? null,
      scopes: row?.scopes ? row.scopes.split(" ") : [],
      connectedAt: row?.connectedAt.toISOString() ?? null,
      lastError: row?.lastError ?? null,
    };
  }

  private async markReconnect(ownerKey: string, message: string): Promise<void> {
    await db.update(oauthConnectionsTable)
      .set({ status: "reconnect_required", accessTokenEnc: null, refreshTokenEnc: null, accessTokenExpiresAt: null, lastError: message, updatedAt: new Date(this.now()) })
      .where(and(eq(oauthConnectionsTable.ownerKey, ownerKey), eq(oauthConnectionsTable.provider, GOOGLE_PROVIDER)));
  }

  /** A valid access token, refreshed when needed. Never logged or returned to clients. */
  async accessToken(ownerKey: string, options: { forceRefresh?: boolean } = {}): Promise<string> {
    const row = await this.row(ownerKey);
    if (!row) throw new GoogleError("not_connected", "Google is not connected. Open the Jarvis web app and choose Connect Google.");
    if (row.status === "reconnect_required" || !row.refreshTokenEnc) {
      throw new GoogleError("reconnect_required", "Google access has ended (Google ends test-mode access after 7 days, or it was revoked). Connect Google again.");
    }
    const fresh = row.accessTokenEnc && row.accessTokenExpiresAt && row.accessTokenExpiresAt.getTime() - this.now() > 60_000;
    if (fresh && !options.forceRefresh) return decryptSecret(row.accessTokenEnc!, this.env);

    const token = await this.post(this.endpoints.token, {
      grant_type: "refresh_token",
      refresh_token: decryptSecret(row.refreshTokenEnc, this.env),
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
    });
    if (token.status === 400 && token.body.error === "invalid_grant") {
      const message = "Google access has ended (expired or revoked). Connect Google again.";
      await this.markReconnect(ownerKey, message);
      throw new GoogleError("reconnect_required", message, 400);
    }
    if (token.status !== 200 || !token.body.access_token) {
      const message = token.status === 401 ? "Google rejected Jarvis's client credentials (check GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)." : `Google could not refresh access (${token.status}).`;
      await db.update(oauthConnectionsTable).set({ lastError: message, updatedAt: new Date(this.now()) })
        .where(eq(oauthConnectionsTable.id, row.id));
      throw new GoogleError(token.status >= 500 ? "unavailable" : "auth_failed", message, token.status);
    }
    await db.update(oauthConnectionsTable).set({
      accessTokenEnc: encryptSecret(token.body.access_token, this.env),
      accessTokenExpiresAt: new Date(this.now() + (token.body.expires_in ?? 3600) * 1000),
      status: "connected",
      lastError: null,
      updatedAt: new Date(this.now()),
    }).where(eq(oauthConnectionsTable.id, row.id));
    return token.body.access_token;
  }

  /** Revokes Jarvis's access at Google (best effort) and forgets the tokens. */
  async disconnect(ownerKey: string): Promise<{ revokedAtGoogle: boolean }> {
    const row = await this.row(ownerKey);
    if (!row) return { revokedAtGoogle: false };
    let revokedAtGoogle = false;
    if (row.refreshTokenEnc) {
      try {
        const result = await this.post(this.endpoints.revoke, { token: decryptSecret(row.refreshTokenEnc, this.env) });
        revokedAtGoogle = result.status === 200;
      } catch {
        revokedAtGoogle = false;
      }
    }
    await db.delete(oauthConnectionsTable).where(eq(oauthConnectionsTable.id, row.id));
    return { revokedAtGoogle };
  }
}

/** Status for when Google is not configured on this server. */
export function unconfiguredGoogleView(reason: string): GoogleConnectionView {
  return { provider: "google", configured: false, configurationProblem: reason, status: "disconnected", accountEmail: null, scopes: [], connectedAt: null, lastError: null };
}
