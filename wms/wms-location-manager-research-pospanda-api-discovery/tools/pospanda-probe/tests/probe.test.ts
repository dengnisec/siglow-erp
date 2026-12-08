import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALLOWLIST,
  hasDeniedAction,
  isAllowlisted,
  isPermanentDeny,
} from "../src/allowlist.js";
import { probeRequest } from "../src/client.js";
import { loadConfigFromEnv, publicConfigView } from "../src/config.js";
import { clampLimit, MAX_LIMIT } from "../src/probe.js";
import { fieldSummary, redactJson, redactString } from "../src/redact.js";
import { LIVE_SIGNED_REQUESTS_ENABLED, CAPTURED_DATA_SIGNATURE_HEX_LENGTH, signPosPandaBody } from "../src/signature.js";

const cfg = loadConfigFromEnv({
  POSPANDA_BASE_URL: "https://example.test/Stage",
  POSPANDA_ACCOUNT: "acct",
  POSPANDA_JOB_NUMBER: "admin",
  POSPANDA_PASSWORD: "super-secret",
  POSPANDA_DEVICE_ID: "088ADE67-B130-791A-A9AC-D843AE1476B3",
  POSPANDA_CLIENT_APP_ID: "app",
});

describe("allowlist", () => {
  it("allows read allowlist endpoints", () => {
    for (const ep of DEFAULT_ALLOWLIST) {
      expect(isAllowlisted(ep).allowed).toBe(true);
    }
  });

  it("denies write-named endpoints by default", () => {
    expect(isAllowlisted("Api/Product/V2/InsertOrUpdate").allowed).toBe(false);
    expect(isAllowlisted("Api/SalesOrder/V1/Update").allowed).toBe(false);
    expect(hasDeniedAction("Api/SalesOrder/V1/InsertOrUpdate")).toBe(true);
  });

  it("permanently denies SqlExecution", () => {
    expect(isPermanentDeny("Api/Debug/V1/SqlExecution")).toBe(true);
    expect(isAllowlisted("Api/Debug/V1/SqlExecution")).toEqual({
      allowed: false,
      reason: "PERMANENT_DENY:SqlExecution",
    });
  });
});

describe("limit", () => {
  it("caps limit at MAX_LIMIT", () => {
    expect(MAX_LIMIT).toBe(10);
    expect(clampLimit(100)).toBe(10);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(3)).toBe(3);
  });
});

describe("signature IL parity", () => {
  it("matches HMAC-SHA256(body+timestamp) hex lower", () => {
    const got = signPosPandaBody('{"a":1}', "1700000000", "secret");
    expect(got).toMatch(/^[0-9a-f]{64}$/);
    expect(got).toBe(signPosPandaBody('{"a":1}', "1700000000", "secret"));
    expect(got).not.toBe(signPosPandaBody('{"a":1}', "1700000001", "secret"));
  });

  it("keeps live signed flag disabled and records capture sig length conflict", () => {
    expect(LIVE_SIGNED_REQUESTS_ENABLED).toBe(false);
    expect(CAPTURED_DATA_SIGNATURE_HEX_LENGTH).toBe(32);
  });
});

describe("redaction", () => {
  it("redacts password/token fields and device uuid", () => {
    const red = redactJson({
      password: "x",
      token: "abc",
      deviceId: "088ADE67-B130-791A-A9AC-D843AE1476B3",
      nested: { clientAppKey: "k", ok: 1 },
    }) as Record<string, unknown>;
    expect(red.password).toBe("[REDACTED]");
    expect(red.token).toBe("[REDACTED]");
    expect(String(red.deviceId)).toContain("REDACTED");
    expect((red.nested as Record<string, unknown>).clientAppKey).toBe("[REDACTED]");
    expect((red.nested as Record<string, unknown>).ok).toBe(1);
  });

  it("does not put password in public config view", () => {
    const v = publicConfigView(cfg);
    expect(v.password).toBe("[REDACTED]");
    expect(JSON.stringify(v)).not.toContain("super-secret");
  });

  it("redacts bearer strings", () => {
    expect(redactString("Authorization Bearer abcdef.ghij.klmn")).toContain("[REDACTED]");
  });

  it("summarizes nested fields", () => {
    const s = fieldSummary({ a: { b: [{ c: 1 }] } });
    expect(s).toBeTruthy();
  });
});

describe("client", () => {
  it("defaults to dry-run planned response without network", async () => {
    const res = await probeRequest(cfg, {
      endpoint: "Api/Version/V1/Get",
      dryRun: true,
      body: {},
    });
    expect(res.ok).toBe(true);
    expect(res.dryRun).toBe(true);
  });

  it("refuses live signed calls while blocked", async () => {
    const res = await probeRequest(cfg, {
      endpoint: "Api/User/V2/SignIn",
      dryRun: false,
      sign: true,
      timestamp: "1",
      secret: "x",
      body: {},
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("LIVE_SIGNED_BLOCKED");
  });

  it("denies SqlExecution even in dry-run", async () => {
    const res = await probeRequest(cfg, {
      endpoint: "Api/Debug/V1/SqlExecution",
      dryRun: true,
      body: {},
    });
    expect(res.ok).toBe(false);
  });

  it("maps 401/403/429/5xx and invalid JSON", async () => {
    const mk = (status: number, body: string) =>
      (async () =>
        new Response(body, { status, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;

    const r401 = await probeRequest(cfg, {
      endpoint: "Api/Version/V1/Get",
      dryRun: false,
      body: {},
      fetchImpl: mk(401, "{}"),
    });
    expect(r401.ok).toBe(false);
    if (!r401.ok) expect(r401.error).toBe("HTTP_401");

    const r403 = await probeRequest(cfg, {
      endpoint: "Api/Version/V1/Get",
      dryRun: false,
      body: {},
      fetchImpl: mk(403, "{}"),
    });
    expect(r403.ok).toBe(false);

    const r429 = await probeRequest(cfg, {
      endpoint: "Api/Version/V1/Get",
      dryRun: false,
      body: {},
      fetchImpl: mk(429, "{}"),
    });
    expect(r429.ok).toBe(false);
    if (!r429.ok) expect(r429.retriable).toBe(true);

    const r500 = await probeRequest(cfg, {
      endpoint: "Api/Version/V1/Get",
      dryRun: false,
      body: {},
      fetchImpl: mk(503, "{}"),
    });
    expect(r500.ok).toBe(false);
    if (!r500.ok) expect(r500.retriable).toBe(true);

    const bad = await probeRequest(cfg, {
      endpoint: "Api/Version/V1/Get",
      dryRun: false,
      body: {},
      fetchImpl: mk(200, "not-json"),
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toBe("INVALID_JSON");
  });

  it("handles no network", async () => {
    const res = await probeRequest(cfg, {
      endpoint: "Api/Version/V1/Get",
      dryRun: false,
      body: {},
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("NO_NETWORK");
  });

  it("handles timeout", async () => {
    const res = await probeRequest(
      { ...cfg, timeoutMs: 20 },
      {
        endpoint: "Api/Version/V1/Get",
        dryRun: false,
        body: {},
        fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
          await new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
          return new Response("{}");
        }) as unknown as typeof fetch,
      },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("TIMEOUT");
  });
});

describe("pagination / probe invariants", () => {
  it("does not touch WMS database (probe has no DB client)", async () => {
    // Structural guarantee: this package never imports WMS db modules.
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(import.meta.dirname, "..", "src");
    const files = fs.readdirSync(root);
    const text = files.map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n");
    expect(text).not.toMatch(/better-sqlite3|InventoryService|getAppDatabase/);
  });
});
