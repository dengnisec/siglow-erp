import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../../../db/validation.js";

/**
 * Stage 19.0: `integration_sources.config_json` shape for the folder-CSV adapter.
 * `inboundPath` is always resolved under the integration data root (app userData in
 * production, an injectable temp dir in tests) — never the source tree or Desktop.
 */
export interface FolderCsvSourceConfig {
  adapterCode: "folder_csv_sales_order";
  /** Relative path segment under `integration/<source_code>/` (e.g. "inbound"). Never absolute. */
  inboundPath: string;
  /**
   * Optional absolute root for this source's inbound/outbound tree.
   * When null, uses `<dataRoot>/integration/<sourceCode>/`.
   */
  customRootPath: string | null;
  delimiter: "," | ";";
  encoding: "utf8";
  schemaVersion: string;
  defaultWarehouseId: number | null;
  scanIntervalSeconds: number;
  fileStabilitySeconds: number;
  maxFileSizeMb: number;
  maxRows: number;
  isAutoScanEnabled: boolean;
  /** external_status (lowercased) -> action. Merged over the adapter's built-in defaults. */
  statusActionMap: Record<string, "upsert" | "cancel" | "ignore">;
}

export const FOLDER_CSV_SCHEMA_VERSION = "siglow-sales-order-v1";

export const DEFAULT_STATUS_ACTION_MAP: Record<string, "upsert" | "cancel" | "ignore"> = {
  new: "upsert",
  open: "upsert",
  confirmed: "upsert",
  updated: "upsert",
  amended: "upsert",
  cancelled: "cancel",
  canceled: "cancel",
  closed: "ignore",
  shipped: "ignore",
  completed: "ignore",
  invoiced: "ignore",
};

const DEFAULTS: Omit<FolderCsvSourceConfig, "adapterCode" | "statusActionMap"> = {
  inboundPath: "inbound",
  customRootPath: null,
  delimiter: ",",
  encoding: "utf8",
  schemaVersion: FOLDER_CSV_SCHEMA_VERSION,
  defaultWarehouseId: null,
  scanIntervalSeconds: 60,
  fileStabilitySeconds: 5,
  maxFileSizeMb: 25,
  maxRows: 50_000,
  isAutoScanEnabled: false,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parses+validates `integration_sources.config_json`. Unknown/missing fields fall back to defaults. */
export function parseFolderCsvSourceConfig(configJson: string | null): FolderCsvSourceConfig {
  const raw: Record<string, unknown> = configJson ? safeParseJson(configJson) : {};

  const delimiter = raw.delimiter === ";" ? ";" : ",";
  const inboundPath =
    typeof raw.inboundPath === "string" && raw.inboundPath.trim() !== ""
      ? raw.inboundPath.trim()
      : DEFAULTS.inboundPath;
  if (path.isAbsolute(inboundPath) || inboundPath.includes("..")) {
    throw new ValidationError("inboundPath must be a relative path with no parent traversal");
  }

  let customRootPath: string | null = DEFAULTS.customRootPath;
  if (raw.customRootPath === null || raw.customRootPath === "") {
    customRootPath = null;
  } else if (typeof raw.customRootPath === "string") {
    const trimmed = raw.customRootPath.trim();
    if (trimmed === "") {
      customRootPath = null;
    } else {
      if (trimmed.includes("\0")) {
        throw new ValidationError("customRootPath is invalid");
      }
      const resolved = path.resolve(trimmed);
      if (!path.isAbsolute(resolved)) {
        throw new ValidationError("customRootPath must be an absolute path");
      }
      customRootPath = resolved;
    }
  } else if (raw.customRootPath !== undefined) {
    throw new ValidationError("customRootPath must be a string or null");
  }

  const schemaVersion =
    typeof raw.schemaVersion === "string" && raw.schemaVersion.trim() !== ""
      ? raw.schemaVersion.trim()
      : DEFAULTS.schemaVersion;

  const defaultWarehouseId =
    typeof raw.defaultWarehouseId === "number" && Number.isInteger(raw.defaultWarehouseId) && raw.defaultWarehouseId > 0
      ? raw.defaultWarehouseId
      : null;

  const scanIntervalSeconds = positiveIntOr(raw.scanIntervalSeconds, DEFAULTS.scanIntervalSeconds);
  const fileStabilitySeconds = positiveIntOr(raw.fileStabilitySeconds, DEFAULTS.fileStabilitySeconds, 0);
  const maxFileSizeMb = positiveIntOr(raw.maxFileSizeMb, DEFAULTS.maxFileSizeMb);
  const maxRows = positiveIntOr(raw.maxRows, DEFAULTS.maxRows);
  const isAutoScanEnabled = raw.isAutoScanEnabled === true;

  const statusActionMap: Record<string, "upsert" | "cancel" | "ignore"> = { ...DEFAULT_STATUS_ACTION_MAP };
  if (isPlainObject(raw.statusActionMap)) {
    for (const [key, value] of Object.entries(raw.statusActionMap)) {
      if (value === "upsert" || value === "cancel" || value === "ignore") {
        statusActionMap[key.toLowerCase()] = value;
      }
    }
  }

  return {
    adapterCode: "folder_csv_sales_order",
    inboundPath,
    customRootPath,
    delimiter,
    encoding: "utf8",
    schemaVersion,
    defaultWarehouseId,
    scanIntervalSeconds,
    fileStabilitySeconds,
    maxFileSizeMb,
    maxRows,
    isAutoScanEnabled,
    statusActionMap,
  };
}

function safeParseJson(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    throw new ValidationError("config_json is not valid JSON");
  }
}

function positiveIntOr(value: unknown, fallback: number, min = 1): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= min) {
    return value;
  }
  return fallback;
}

export const INBOUND_SUBDIRS = ["ready", "processing", "processed", "failed", "duplicate", "conflict", "archive"] as const;
export const OUTBOUND_SUBDIRS = ["ready", "sent", "failed", "archive"] as const;

export interface SourceDirectoryTree {
  root: string;
  inboundRoot: string;
  outboundRoot: string;
  inbound: Record<(typeof INBOUND_SUBDIRS)[number], string>;
  outbound: Record<(typeof OUTBOUND_SUBDIRS)[number], string>;
}

/**
 * Ensures `{inbound,outbound}/...` exist under `root` and returns the resolved tree.
 */
export function ensureDirectoryTreeAtRoot(root: string): SourceDirectoryTree {
  const resolvedRoot = path.resolve(root);
  if (!path.isAbsolute(resolvedRoot)) {
    throw new ValidationError("source root must be an absolute path");
  }
  fs.mkdirSync(resolvedRoot, { recursive: true });
  const inboundRoot = path.join(resolvedRoot, "inbound");
  const outboundRoot = path.join(resolvedRoot, "outbound");

  const inbound = {} as Record<(typeof INBOUND_SUBDIRS)[number], string>;
  for (const sub of INBOUND_SUBDIRS) {
    const dir = path.join(inboundRoot, sub);
    fs.mkdirSync(dir, { recursive: true });
    inbound[sub] = dir;
  }
  const outbound = {} as Record<(typeof OUTBOUND_SUBDIRS)[number], string>;
  for (const sub of OUTBOUND_SUBDIRS) {
    const dir = path.join(outboundRoot, sub);
    fs.mkdirSync(dir, { recursive: true });
    outbound[sub] = dir;
  }
  return { root: resolvedRoot, inboundRoot, outboundRoot, inbound, outbound };
}

/**
 * Ensures `<dataRoot>/integration/<sourceCode>/{inbound,outbound}/...` exists and returns the
 * resolved tree. `dataRoot` is always injected by the caller (app userData in production, a
 * temp dir in tests) — this module never guesses a location itself.
 */
export function ensureSourceDirectoryTree(dataRoot: string, sourceCode: string): SourceDirectoryTree {
  if (!sourceCode || /[\\/]/.test(sourceCode)) {
    throw new ValidationError("sourceCode must not contain path separators");
  }
  return ensureDirectoryTreeAtRoot(path.join(dataRoot, "integration", sourceCode));
}

/**
 * Resolves the directory tree for a source, honoring optional `customRootPath`.
 */
export function resolveSourceDirectoryTree(
  dataRoot: string,
  sourceCode: string,
  customRootPath: string | null | undefined,
): SourceDirectoryTree {
  if (customRootPath != null && String(customRootPath).trim() !== "") {
    return ensureDirectoryTreeAtRoot(String(customRootPath).trim());
  }
  return ensureSourceDirectoryTree(dataRoot, sourceCode);
}
