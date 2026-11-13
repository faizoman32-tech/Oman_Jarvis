import { GoogleError, type GoogleConnectionService } from "./connection";

const REQUEST_TIMEOUT_MS = 20_000;

export type GoogleRequest = {
  method?: "GET" | "POST" | "PUT";
  url: string;
  body?: unknown;
  /** Reads may be retried on 429/5xx. Writes never are: a retry could do the work twice. */
  retryable: boolean;
  signal?: AbortSignal;
};

type GoogleErrorBody = { error?: { code?: number; message?: string; status?: string; errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> } };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Turns a Google API error response into a plain, safe message. */
export function googleFailure(status: number, body: GoogleErrorBody, service: string): GoogleError {
  const reasons = [...(body.error?.errors ?? []), ...(body.error?.details ?? [])].map((item) => item.reason ?? "");
  const message = String(body.error?.message ?? "").slice(0, 200);
  if (status === 403 && (reasons.includes("accessNotConfigured") || reasons.includes("SERVICE_DISABLED") || /has not been used|is disabled/i.test(message))) {
    return new GoogleError("api_disabled", `The ${service} API is not enabled in the Jarvis Google Cloud project.`, status);
  }
  if (status === 403 && (reasons.includes("insufficientPermissions") || reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || /insufficient/i.test(message))) {
    return new GoogleError("permission", `Jarvis is not allowed to do this in ${service}. Connect Google again and tick every permission.`, status);
  }
  if (status === 403) return new GoogleError("permission", `${service} refused access: ${message || "permission denied"}.`, status);
  if (status === 404) return new GoogleError("not_found", `${service} could not find that item (it may not exist, or the connected account cannot see it).`, status);
  if (status === 429) return new GoogleError("rate_limited", `${service} is rate-limiting Jarvis. Try again in a minute.`, status);
  if (status >= 500) return new GoogleError("unavailable", `${service} is temporarily unavailable.`, status);
  if (status === 401) return new GoogleError("auth_failed", "Google rejected Jarvis's access. Connect Google again.", status);
  return new GoogleError("invalid_request", `${service} rejected the request${message ? `: ${message}` : ""}.`, status);
}

export class GoogleApi {
  constructor(
    private readonly connection: GoogleConnectionService,
    private readonly ownerKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get endpoints() {
    return this.connection.endpoints;
  }

  async request<T>(request: GoogleRequest, service: string): Promise<T> {
    let refreshed = false;
    let forceRefresh = false;
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.connection.accessToken(this.ownerKey, { forceRefresh });
      forceRefresh = false;
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let response: Response;
      try {
        response = await this.fetchImpl(request.url, {
          method: request.method ?? "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(request.body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
          signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
        });
      } catch {
        if (request.signal?.aborted) throw new GoogleError("timeout", "The operation was cancelled.");
        // The URL could carry ids; the error never includes it or the token.
        throw new GoogleError(timeout.aborted ? "timeout" : "network", timeout.aborted ? `${service} did not answer in time.` : `${service} could not be reached.`);
      }
      if (response.status === 401 && !refreshed) {
        // Rejected before doing anything, so one retry with a fresh token is safe even for writes.
        refreshed = true;
        forceRefresh = true;
        continue;
      }
      if ((response.status === 429 || response.status >= 500) && request.retryable && attempt < 2) {
        await sleep(400 * 2 ** attempt);
        continue;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as GoogleErrorBody;
        throw googleFailure(response.status, body, service);
      }
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    }
  }
}
