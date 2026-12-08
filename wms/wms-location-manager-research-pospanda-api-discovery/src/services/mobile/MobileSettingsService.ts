import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import {
  DEFAULT_MOBILE_API_SETTINGS,
  type MobileApiSettings,
} from "./mobileTypes.js";

const PREFIX = "mobile_api.";

export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const key = Object.keys(headers).find(
    (k) => k.toLowerCase() === name.toLowerCase(),
  );
  if (!key) return undefined;
  const v = headers[key];
  return Array.isArray(v) ? v[0] : v;
}

export class MobileSettingsService {
  constructor(private readonly db: SqliteDatabase) {}

  load(): MobileApiSettings {
    const rows = this.db
      .prepare(`SELECT key, value FROM app_settings WHERE key LIKE ?`)
      .all(`${PREFIX}%`) as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key.slice(PREFIX.length), r.value]));
    const base = { ...DEFAULT_MOBILE_API_SETTINGS };
    if (map.has("enabled")) base.enabled = map.get("enabled") === "1";
    if (map.has("listenHost")) {
      const h = map.get("listenHost");
      base.listenHost = h === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1";
    }
    if (map.has("port")) {
      const p = Number(map.get("port"));
      if (Number.isInteger(p) && p >= 1 && p <= 65535) base.port = p;
    }
    if (map.has("apiToken")) base.apiToken = map.get("apiToken") ?? "";
    if (map.has("requireToken")) {
      base.requireToken = map.get("requireToken") === "1";
    }
    if (map.has("defaultWarehouseId")) {
      const id = Number(map.get("defaultWarehouseId"));
      base.defaultWarehouseId =
        Number.isInteger(id) && id > 0 ? id : null;
    }
    if (map.has("maxBodyBytes")) {
      const n = Number(map.get("maxBodyBytes"));
      if (Number.isInteger(n) && n > 0) base.maxBodyBytes = n;
    }
    if (map.has("maxItems")) {
      const n = Number(map.get("maxItems"));
      if (Number.isInteger(n) && n > 0) base.maxItems = n;
    }
    if (map.has("requestTimeoutMs")) {
      const n = Number(map.get("requestTimeoutMs"));
      if (Number.isInteger(n) && n > 0) base.requestTimeoutMs = n;
    }
    if (map.has("allowedDeviceIds")) {
      try {
        const parsed = JSON.parse(map.get("allowedDeviceIds") ?? "[]");
        if (Array.isArray(parsed)) {
          base.allowedDeviceIds = parsed
            .filter((x): x is string => typeof x === "string")
            .map((x) => x.trim())
            .filter(Boolean);
        }
      } catch {
        // keep default
      }
    }
    return base;
  }

  save(next: MobileApiSettings): MobileApiSettings {
    const values: Record<string, string> = {
      enabled: next.enabled ? "1" : "0",
      listenHost: next.listenHost,
      port: String(next.port),
      apiToken: next.apiToken,
      requireToken: next.requireToken ? "1" : "0",
      defaultWarehouseId:
        next.defaultWarehouseId == null
          ? ""
          : String(next.defaultWarehouseId),
      maxBodyBytes: String(next.maxBodyBytes),
      maxItems: String(next.maxItems),
      requestTimeoutMs: String(next.requestTimeoutMs),
      allowedDeviceIds: JSON.stringify(next.allowedDeviceIds),
    };
    const ts = new Date().toISOString();
    const upsert = this.db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    const run = this.db.transaction(() => {
      for (const [k, v] of Object.entries(values)) {
        upsert.run(`${PREFIX}${k}`, v, ts);
      }
    });
    run();
    return this.load();
  }

  generateToken(): string {
    return randomBytes(24).toString("base64url");
  }

  verifyToken(
    settings: MobileApiSettings,
    provided: string | null | undefined,
  ): boolean {
    if (!settings.requireToken && !settings.apiToken.trim()) {
      return true;
    }
    const expected = settings.apiToken.trim();
    if (!expected) {
      return !settings.requireToken;
    }
    const got = (provided ?? "").trim();
    if (!got) return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(got);
    if (a.length !== b.length) {
      timingSafeEqual(a, a);
      return false;
    }
    return timingSafeEqual(a, b);
  }

  extractTokenFromHeaders(
    headers: Record<string, string | string[] | undefined>,
  ): string | null {
    const auth = headerValue(headers, "authorization");
    if (auth?.toLowerCase().startsWith("bearer ")) {
      return auth.slice(7).trim();
    }
    const xToken = headerValue(headers, "x-api-token");
    return xToken?.trim() || null;
  }
}

export function hashPayload(canonical: string): string {
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function buildPayloadHash(input: {
  sessionCode: string;
  revision: number;
  items: Array<{
    barcode: string;
    quantity?: number;
    quantityMinor?: number;
    decimalScale?: number;
  }>;
}): string {
  const sorted = [...input.items]
    .map((i) => ({
      barcode: i.barcode,
      quantityMinor: i.quantityMinor ?? i.quantity ?? 0,
      decimalScale: i.decimalScale ?? 0,
    }))
    .sort((a, b) => a.barcode.localeCompare(b.barcode));
  return hashPayload(
    JSON.stringify({
      sessionCode: input.sessionCode,
      revision: input.revision,
      items: sorted,
    }),
  );
}
