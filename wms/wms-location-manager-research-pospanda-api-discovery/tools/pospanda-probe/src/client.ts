import { isAllowlisted } from "./allowlist.js";
import { LIVE_SIGNED_REQUESTS_ENABLED, signPosPandaBody } from "./signature.js";
import type { ProbeConfig } from "./config.js";

export type ProbeHttpResult =
  | {
      ok: true;
      status: number;
      json: unknown;
      dryRun: boolean;
    }
  | {
      ok: false;
      status?: number;
      error: string;
      dryRun: boolean;
      retriable?: boolean;
    };

export interface RequestOptions {
  endpoint: string;
  body?: unknown;
  dryRun: boolean;
  /** If true, attempt HMAC header — still gated by LIVE_SIGNED_REQUESTS_ENABLED. */
  sign?: boolean;
  timestamp?: string;
  secret?: string;
  fetchImpl?: typeof fetch;
}

function joinUrl(base: string, endpoint: string): string {
  const path = endpoint.replace(/^\/+/, "");
  if (!base) return path;
  return `${base.replace(/\/+$/, "")}/${path}`;
}

export async function probeRequest(
  cfg: ProbeConfig,
  opts: RequestOptions,
): Promise<ProbeHttpResult> {
  const decision = isAllowlisted(opts.endpoint);
  if (!decision.allowed) {
    return { ok: false, error: `ENDPOINT_DENIED:${decision.reason}`, dryRun: opts.dryRun };
  }

  const url = joinUrl(cfg.baseUrl, opts.endpoint);
  const bodyText = opts.body === undefined ? "{}" : JSON.stringify(opts.body);

  if (opts.dryRun) {
    return {
      ok: true,
      status: 0,
      dryRun: true,
      json: {
        planned: {
          method: "POST",
          url: cfg.baseUrl ? url : `(missing POSPANDA_BASE_URL)/${opts.endpoint}`,
          endpoint: opts.endpoint,
          bodyKeys:
            opts.body && typeof opts.body === "object"
              ? Object.keys(opts.body as object)
              : [],
          signRequested: Boolean(opts.sign),
          liveSignedEnabled: LIVE_SIGNED_REQUESTS_ENABLED,
        },
      },
    };
  }

  if (!cfg.baseUrl) {
    return { ok: false, error: "MISSING_BASE_URL", dryRun: false };
  }

  if (opts.sign) {
    if (!LIVE_SIGNED_REQUESTS_ENABLED) {
      return {
        ok: false,
        error: "LIVE_SIGNED_BLOCKED:timestamp_or_secret_mapping_unverified",
        dryRun: false,
      };
    }
    if (!opts.timestamp || !opts.secret) {
      return { ok: false, error: "SIGN_MISSING_TIMESTAMP_OR_SECRET", dryRun: false };
    }
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (opts.sign && opts.timestamp && opts.secret) {
    headers["Data-Signature"] = signPosPandaBody(bodyText, opts.timestamp, opts.secret);
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), cfg.timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: bodyText,
      signal: ac.signal,
    });
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text) as unknown;
      } catch {
        return {
          ok: false,
          status: res.status,
          error: "INVALID_JSON",
          dryRun: false,
          retriable: false,
        };
      }
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: res.status, error: `HTTP_${res.status}`, dryRun: false };
    }
    if (res.status === 429) {
      return {
        ok: false,
        status: 429,
        error: "HTTP_429",
        dryRun: false,
        retriable: true,
      };
    }
    if (res.status >= 500) {
      return {
        ok: false,
        status: res.status,
        error: `HTTP_${res.status}`,
        dryRun: false,
        retriable: true,
      };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP_${res.status}`, dryRun: false };
    }
    return { ok: true, status: res.status, json, dryRun: false };
  } catch (e) {
    const msg = e instanceof Error ? e.name : "NETWORK_ERROR";
    if (msg === "AbortError") {
      return { ok: false, error: "TIMEOUT", dryRun: false, retriable: true };
    }
    return { ok: false, error: "NO_NETWORK", dryRun: false, retriable: true };
  } finally {
    clearTimeout(timer);
  }
}
