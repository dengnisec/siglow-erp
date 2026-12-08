import { createHash } from "node:crypto";
import QRCode from "qrcode";

export const CONFIG_SCHEMA_VERSION = 1;
export const CONFIG_TYPE = "siglow-quickcount-config";

export interface MobileConfigQrPayload {
  type: typeof CONFIG_TYPE;
  schemaVersion: number;
  serverUrl: string;
  apiVersion: number;
  serverName: string;
  generatedAt: string;
  token?: string;
}

export interface MobileConfigQrResult {
  payload: MobileConfigQrPayload;
  json: string;
  dataUrl: string;
  includesToken: boolean;
  /** Redacted JSON safe for logs (token replaced). */
  logSafeJson: string;
}

export class MobileConfigQrError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MobileConfigQrError";
    this.code = code;
  }
}

/** Validate http(s) LAN/server URL for config QR. */
export function validateServerUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new MobileConfigQrError("INVALID_SERVER_URL", "serverUrl 不能为空");
  }
  const url = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new MobileConfigQrError("INVALID_SERVER_URL", "serverUrl 格式不合法");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new MobileConfigQrError(
      "INVALID_SERVER_URL",
      "serverUrl 仅支持 http/https",
    );
  }
  if (!parsed.hostname) {
    throw new MobileConfigQrError("INVALID_SERVER_URL", "serverUrl 缺少主机名");
  }
  // Reject credentials embedded in URL
  if (parsed.username || parsed.password) {
    throw new MobileConfigQrError(
      "INVALID_SERVER_URL",
      "serverUrl 不得包含用户名或密码",
    );
  }
  return parsed.toString().replace(/\/$/, "");
}

export function buildConfigPayload(input: {
  serverUrl: string;
  serverName?: string;
  apiVersion?: number;
  includeToken?: boolean;
  token?: string | null;
  generatedAt?: string;
}): MobileConfigQrPayload {
  const serverUrl = validateServerUrl(input.serverUrl);
  const payload: MobileConfigQrPayload = {
    type: CONFIG_TYPE,
    schemaVersion: CONFIG_SCHEMA_VERSION,
    serverUrl,
    apiVersion: input.apiVersion ?? 1,
    serverName: (input.serverName ?? "SIGLOW-WMS").slice(0, 128),
    generatedAt: input.generatedAt ?? new Date().toISOString(),
  };
  if (input.includeToken === true) {
    const token = (input.token ?? "").trim();
    if (!token) {
      throw new MobileConfigQrError(
        "TOKEN_REQUIRED",
        "已选择包含 Token，但当前未配置 Token",
      );
    }
    payload.token = token;
  }
  return payload;
}

export function redactConfigJson(json: string): string {
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    if (typeof o.token === "string" && o.token.length > 0) {
      o.token = "***REDACTED***";
    }
    if (typeof o.apiToken === "string" && o.apiToken.length > 0) {
      o.apiToken = "***REDACTED***";
    }
    return JSON.stringify(o);
  } catch {
    return "[unparseable]";
  }
}

export async function generateConfigQr(input: {
  serverUrl: string;
  serverName?: string;
  includeToken?: boolean;
  token?: string | null;
}): Promise<MobileConfigQrResult> {
  const payload = buildConfigPayload(input);
  const json = JSON.stringify(payload);
  const dataUrl = await QRCode.toDataURL(json, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 320,
  });
  return {
    payload,
    json,
    dataUrl,
    includesToken: Boolean(payload.token),
    logSafeJson: redactConfigJson(json),
  };
}

/** Parse + validate config JSON from Android/PDA (camera, wedge, clipboard). */
export function parseConfigQrJson(raw: unknown): MobileConfigQrPayload {
  let text: string;
  if (typeof raw === "string") {
    text = raw.trim();
  } else if (raw && typeof raw === "object") {
    text = JSON.stringify(raw);
  } else {
    throw new MobileConfigQrError("INVALID_JSON", "配置 JSON 格式错误");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MobileConfigQrError("INVALID_JSON", "配置 JSON 格式错误");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new MobileConfigQrError("INVALID_JSON", "配置 JSON 格式错误");
  }
  const o = parsed as Record<string, unknown>;
  if (o.type !== CONFIG_TYPE) {
    throw new MobileConfigQrError("INVALID_TYPE", "配置 type 不正确");
  }
  if (o.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new MobileConfigQrError(
      "UNSUPPORTED_SCHEMA",
      `不支持的 schemaVersion: ${String(o.schemaVersion)}`,
    );
  }
  const serverUrl = validateServerUrl(o.serverUrl);
  const apiVersion =
    typeof o.apiVersion === "number" && Number.isInteger(o.apiVersion)
      ? o.apiVersion
      : 1;
  if (apiVersion !== 1) {
    throw new MobileConfigQrError(
      "API_VERSION_INCOMPATIBLE",
      `API 版本不兼容: ${apiVersion}`,
    );
  }
  const token =
    typeof o.token === "string"
      ? o.token
      : typeof o.apiToken === "string"
        ? o.apiToken
        : undefined;
  return {
    type: CONFIG_TYPE,
    schemaVersion: CONFIG_SCHEMA_VERSION,
    serverUrl,
    apiVersion,
    serverName:
      typeof o.serverName === "string" && o.serverName.trim()
        ? o.serverName.trim()
        : "SIGLOW-WMS",
    generatedAt:
      typeof o.generatedAt === "string"
        ? o.generatedAt
        : new Date().toISOString(),
    ...(token ? { token } : {}),
  };
}

export function configContentHash(payload: MobileConfigQrPayload): string {
  const { token: _t, ...rest } = payload;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
}
