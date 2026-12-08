import { ipcMain, shell, dialog } from "electron";
import path from "node:path";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { NotFoundError, ValidationError } from "../../src/db/validation.js";
import {
  FolderScanOrchestrator,
  IntegrationService,
  StagingOutboundService,
  StagingPromotionService,
  parseFolderCsvSourceConfig,
  resolveSourceDirectoryTree,
  type CancelLineInput,
  type ManualReviewInput,
  type StagingOrderStatus,
} from "../../src/services/integration/index.js";
import { INBOUND_SUBDIRS, OUTBOUND_SUBDIRS } from "../../src/services/integration/adapters/sourceConfig.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { resolveWmsDataRoot } from "../db/dataPaths.js";

let orchestratorInstance: FolderScanOrchestrator | null = null;

/** The orchestrator holds live timers/stability state, so it must be a per-process singleton. */
function orchestrator(): FolderScanOrchestrator {
  if (!orchestratorInstance) {
    orchestratorInstance = new FolderScanOrchestrator(getAppDatabase(), resolveWmsDataRoot());
  }
  return orchestratorInstance;
}

function integrationService(): IntegrationService {
  return new IntegrationService(getAppDatabase());
}

function stagingService(): StagingOutboundService {
  return new StagingOutboundService(getAppDatabase());
}

function promotionService(): StagingPromotionService {
  return new StagingPromotionService(getAppDatabase());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid erp-sync payload");
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`${name} is required`);
  }
  return value.trim();
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ValidationError(`${name} must be a string`);
  return value;
}

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return value;
}

function optionalPositiveInt(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return positiveInt(value, name);
}

function requireSourceBySourceCode(sourceCode: string) {
  const source = integrationService().getSourceByCode(sourceCode);
  if (!source) throw new NotFoundError(`INTEGRATION_SOURCE_NOT_FOUND: ${sourceCode}`);
  return source;
}

/** Builds/merges the folder-CSV config_json from a raw IPC payload, validating every field. */
function buildConfigJson(existingConfigJson: string | null, raw: Record<string, unknown>): string {
  const base = existingConfigJson ? safeParse(existingConfigJson) : {};
  const merged: Record<string, unknown> = { ...base };
  const copyIfPresent = (key: string) => {
    if (raw[key] !== undefined) merged[key] = raw[key];
  };
  for (const key of [
    "inboundPath",
    "customRootPath",
    "delimiter",
    "schemaVersion",
    "defaultWarehouseId",
    "scanIntervalSeconds",
    "fileStabilitySeconds",
    "maxFileSizeMb",
    "maxRows",
    "isAutoScanEnabled",
    "statusActionMap",
  ]) {
    copyIfPresent(key);
  }
  // Validate by round-tripping through the parser (throws ValidationError on bad input).
  const normalized = parseFolderCsvSourceConfig(JSON.stringify(merged));
  return JSON.stringify(normalized);
}

function safeParse(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function asManualReviewInput(raw: Record<string, unknown>): ManualReviewInput {
  const orderId = positiveInt(raw.orderId, "orderId");
  const reviewedBy = requiredString(raw.reviewedBy, "reviewedBy");
  let lineMatches: ManualReviewInput["lineMatches"];
  if (raw.lineMatches !== undefined) {
    if (!Array.isArray(raw.lineMatches)) throw new ValidationError("lineMatches must be an array");
    lineMatches = raw.lineMatches.map((entry) => {
      const e = object(entry);
      return {
        lineId: positiveInt(e.lineId, "lineId"),
        productId: e.productId === null ? null : positiveInt(e.productId, "productId"),
      };
    });
  }
  return {
    orderId,
    reviewedBy,
    ...(raw.warehouseId !== undefined
      ? { warehouseId: raw.warehouseId === null ? null : positiveInt(raw.warehouseId, "warehouseId") }
      : {}),
    ...(lineMatches !== undefined ? { lineMatches } : {}),
    ...(raw.reason !== undefined ? { reason: optionalString(raw.reason, "reason") ?? null } : {}),
  };
}

function asCancelLineInput(raw: Record<string, unknown>): CancelLineInput {
  return {
    orderId: positiveInt(raw.orderId, "orderId"),
    lineId: positiveInt(raw.lineId, "lineId"),
    cancelledBy: requiredString(raw.cancelledBy, "cancelledBy"),
    ...(raw.reason !== undefined ? { reason: optionalString(raw.reason, "reason") ?? null } : {}),
  };
}

const INBOUND_SUBDIR_SET = new Set<string>(INBOUND_SUBDIRS);
const OUTBOUND_SUBDIR_SET = new Set<string>(OUTBOUND_SUBDIRS);

function dirsForSourceCode(sourceCode: string) {
  const source = requireSourceBySourceCode(sourceCode);
  const config = parseFolderCsvSourceConfig(source.config_json ?? null);
  return resolveSourceDirectoryTree(resolveWmsDataRoot(), sourceCode, config.customRootPath);
}

/** Opens a whitelisted subdirectory only — never an arbitrary renderer-supplied path. */
function resolveWhitelistedFolder(
  sourceCode: string,
  direction: "inbound" | "outbound",
  subdir: string,
): string {
  if (direction === "inbound" && !INBOUND_SUBDIR_SET.has(subdir)) {
    throw new ValidationError(`invalid inbound subdir: ${subdir}`);
  }
  if (direction === "outbound" && !OUTBOUND_SUBDIR_SET.has(subdir)) {
    throw new ValidationError(`invalid outbound subdir: ${subdir}`);
  }
  const dirs = dirsForSourceCode(sourceCode);
  return direction === "inbound"
    ? dirs.inbound[subdir as (typeof INBOUND_SUBDIRS)[number]]
    : dirs.outbound[subdir as (typeof OUTBOUND_SUBDIRS)[number]];
}

export function registerErpSyncIpcHandlers(): void {
  const channels = [
    IpcChannels.ERP_SYNC_SOURCE_CONFIGURE,
    IpcChannels.ERP_SYNC_STATUS,
    IpcChannels.ERP_SYNC_START,
    IpcChannels.ERP_SYNC_STOP,
    IpcChannels.ERP_SYNC_SCAN_NOW,
    IpcChannels.ERP_SYNC_FILES_LIST,
    IpcChannels.ERP_SYNC_FILE_GET,
    IpcChannels.ERP_SYNC_FILE_FORCE_IMPORT,
    IpcChannels.ERP_SYNC_FILE_DISMISS_DUPLICATE,
    IpcChannels.ERP_SYNC_FOLDER_OPEN,
    IpcChannels.ERP_SYNC_PICK_FOLDER,
    IpcChannels.ERP_SYNC_RESULT_FILE_OPEN,
    IpcChannels.ERP_SYNC_ARCHIVE_FOLDER_OPEN,
    IpcChannels.ERP_SYNC_STAGING_ORDERS_LIST,
    IpcChannels.ERP_SYNC_STAGING_ORDER_DETAIL,
    IpcChannels.ERP_SYNC_STAGING_ORDER_MANUAL_REVIEW,
    IpcChannels.ERP_SYNC_STAGING_ORDER_CANCEL_LINE,
    IpcChannels.ERP_SYNC_STAGING_ORDER_PROMOTION_PREVIEW,
    IpcChannels.ERP_SYNC_STAGING_ORDER_PROMOTE,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.ERP_SYNC_SOURCE_CONFIGURE, (_event, value: unknown) => {
    try {
      const raw = object(value);
      const sourceCode = requiredString(raw.sourceCode, "sourceCode");
      const existing = integrationService().getSourceByCode(sourceCode);
      const configJson = buildConfigJson(existing?.config_json ?? null, raw);
      if (existing) {
        integrationService().updateSourceConfig(existing.id, configJson, "folder_csv_sales_order");
      } else {
        const sourceName = requiredString(raw.sourceName, "sourceName");
        integrationService().createSource({
          sourceCode,
          sourceName,
          sourceType: "erp",
          connectionMode: "folder",
          adapterCode: "folder_csv_sales_order",
          configJson,
        });
      }
      return ipcSuccess(orchestrator().getStatus(sourceCode));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STATUS, (_event, value: unknown) => {
    try {
      const sourceCode = requiredString(value, "sourceCode");
      const status = orchestrator().getStatus(sourceCode);
      if (status.isAutoScanEnabled && !status.isTimerRunning) {
        return ipcSuccess(orchestrator().start(sourceCode));
      }
      return ipcSuccess(status);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_START, async (_event, value: unknown) => {
    try {
      const sourceCode = requiredString(value, "sourceCode");
      const source = requireSourceBySourceCode(sourceCode);
      const configJson = buildConfigJson(source.config_json ?? null, { isAutoScanEnabled: true });
      integrationService().updateSourceConfig(source.id, configJson, "folder_csv_sales_order");
      orchestrator().start(sourceCode);
      try {
        await orchestrator().scanOnce(sourceCode, "scheduled");
      } catch {
        // Keep auto timer alive even if the immediate kick hits a transient error.
      }
      return ipcSuccess(orchestrator().getStatus(sourceCode));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STOP, (_event, value: unknown) => {
    try {
      const sourceCode = requiredString(value, "sourceCode");
      const source = requireSourceBySourceCode(sourceCode);
      const configJson = buildConfigJson(source.config_json ?? null, { isAutoScanEnabled: false });
      integrationService().updateSourceConfig(source.id, configJson, "folder_csv_sales_order");
      return ipcSuccess(orchestrator().stop(sourceCode));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_SCAN_NOW, async (_event, value: unknown) => {
    try {
      const sourceCode = requiredString(value, "sourceCode");
      return ipcSuccess(await orchestrator().scanOnce(sourceCode, "manual"));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_FILES_LIST, (_event, value: unknown) => {
    try {
      const raw = object(value);
      const sourceCode = requiredString(raw.sourceCode, "sourceCode");
      const source = requireSourceBySourceCode(sourceCode);
      const status = optionalString(raw.status, "status");
      const page = optionalPositiveInt(raw.page, "page") ?? 1;
      const pageSize = Math.min(optionalPositiveInt(raw.pageSize, "pageSize") ?? 50, 200);
      const db = getAppDatabase();
      const clauses = ["source_id = ?"];
      const params: unknown[] = [source.id];
      if (status) {
        clauses.push("status = ?");
        params.push(status);
      }
      const where = `WHERE ${clauses.join(" AND ")}`;
      const total = (
        db.prepare(`SELECT COUNT(*) AS c FROM integration_ingest_files ${where}`).get(...params) as {
          c: number;
        }
      ).c;
      const rows = db
        .prepare(
          `SELECT * FROM integration_ingest_files ${where}
           ORDER BY discovered_at DESC, id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, (page - 1) * pageSize);
      return ipcSuccess({
        rows,
        page,
        pageSize,
        totalRows: total,
        pageCount: Math.max(1, Math.ceil(total / pageSize)),
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_FILE_GET, (_event, value: unknown) => {
    try {
      const ingestFileId = positiveInt(value, "ingestFileId");
      const db = getAppDatabase();
      const row = db
        .prepare(`SELECT * FROM integration_ingest_files WHERE id = ?`)
        .get(ingestFileId) as Record<string, unknown> | undefined;
      if (!row) throw new NotFoundError("INGEST_FILE_NOT_FOUND");
      const events = row.integration_job_id
        ? integrationService().listEvents(Number(row.integration_job_id))
        : [];
      return ipcSuccess({ file: row, events });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_FILE_FORCE_IMPORT, async (_event, value: unknown) => {
    try {
      const raw = object(value);
      const ingestFileId = positiveInt(raw.ingestFileId, "ingestFileId");
      const actor = requiredString(raw.actor, "actor");
      const reason = optionalString(raw.reason, "reason");
      const result = await orchestrator().forceImportDuplicate(ingestFileId, {
        actor,
        reason: reason ?? null,
      });
      return ipcSuccess(result);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_FILE_DISMISS_DUPLICATE, (_event, value: unknown) => {
    try {
      const raw = object(value);
      const ingestFileId = positiveInt(raw.ingestFileId, "ingestFileId");
      const actor = requiredString(raw.actor, "actor");
      const reason = optionalString(raw.reason, "reason");
      return ipcSuccess(
        orchestrator().dismissDuplicate(ingestFileId, { actor, reason: reason ?? null }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_FOLDER_OPEN, async (_event, value: unknown) => {
    try {
      const raw = object(value);
      const sourceCode = requiredString(raw.sourceCode, "sourceCode");
      const direction = raw.direction === "outbound" ? "outbound" : "inbound";
      const subdir = requiredString(raw.subdir, "subdir");
      const dir = resolveWhitelistedFolder(sourceCode, direction, subdir);
      const openError = await shell.openPath(dir);
      if (openError) throw new ValidationError(`failed to open folder: ${openError}`);
      return ipcSuccess({ opened: true as const, path: dir });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_PICK_FOLDER, async () => {
    try {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) {
        return ipcSuccess({ canceled: true as const, path: null });
      }
      const picked = path.resolve(result.filePaths[0]);
      // Validate the same way config parse does.
      parseFolderCsvSourceConfig(JSON.stringify({ customRootPath: picked }));
      return ipcSuccess({ canceled: false as const, path: picked });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_ARCHIVE_FOLDER_OPEN, async (_event, value: unknown) => {
    try {
      const raw = object(value);
      const sourceCode = requiredString(raw.sourceCode, "sourceCode");
      const direction = raw.direction === "outbound" ? "outbound" : "inbound";
      const dir = resolveWhitelistedFolder(sourceCode, direction, "archive");
      const openError = await shell.openPath(dir);
      if (openError) throw new ValidationError(`failed to open archive folder: ${openError}`);
      return ipcSuccess({ opened: true as const, path: dir });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_RESULT_FILE_OPEN, async (_event, value: unknown) => {
    try {
      const ingestFileId = positiveInt(value, "ingestFileId");
      const db = getAppDatabase();
      const row = db
        .prepare(`SELECT source_id, result_rel_path FROM integration_ingest_files WHERE id = ?`)
        .get(ingestFileId) as { source_id: number; result_rel_path: string | null } | undefined;
      if (!row) throw new NotFoundError("INGEST_FILE_NOT_FOUND");
      if (!row.result_rel_path) throw new ValidationError("NO_RESULT_FILE");
      const source = integrationService().getSourceById(row.source_id);
      if (!source) throw new NotFoundError("INTEGRATION_SOURCE_NOT_FOUND");
      const dirs = dirsForSourceCode(source.source_code);
      // result_rel_path is always written relative to dirs.outboundRoot by the adapter
      // (FolderCsvSalesOrderAdapter.acknowledge); re-derive and reject anything that would
      // escape the source's own outbound directory tree.
      const resolved = path.resolve(dirs.outboundRoot, row.result_rel_path);
      const rootWithSep = dirs.outboundRoot.endsWith(path.sep) ? dirs.outboundRoot : dirs.outboundRoot + path.sep;
      if (!resolved.startsWith(rootWithSep)) {
        throw new ValidationError("result file path is outside the source directory tree");
      }
      shell.showItemInFolder(resolved);
      return ipcSuccess({ opened: true as const, path: resolved });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STAGING_ORDERS_LIST, (_event, value: unknown) => {
    try {
      const raw = object(value ?? {});
      const sourceId = optionalPositiveInt(raw.sourceId, "sourceId");
      const status = optionalString(raw.status, "status") as StagingOrderStatus | undefined;
      const warehouseId = optionalPositiveInt(raw.warehouseId, "warehouseId");
      const search = optionalString(raw.search, "search");
      const pageSize = optionalPositiveInt(raw.pageSize, "pageSize");
      let cursor: { createdAt: string; id: number } | null = null;
      if (raw.cursor && typeof raw.cursor === "object" && !Array.isArray(raw.cursor)) {
        const c = raw.cursor as Record<string, unknown>;
        if (typeof c.createdAt === "string" && typeof c.id === "number") {
          cursor = { createdAt: c.createdAt, id: c.id };
        }
      }
      return ipcSuccess(
        stagingService().listOrders({
          filter: {
            ...(sourceId !== undefined ? { sourceId } : {}),
            ...(status !== undefined ? { status } : {}),
            ...(warehouseId !== undefined ? { warehouseId } : {}),
            ...(search !== undefined ? { search } : {}),
          },
          cursor,
          ...(pageSize !== undefined ? { pageSize } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STAGING_ORDER_DETAIL, (_event, value: unknown) => {
    try {
      const orderId = positiveInt(value, "orderId");
      const detail = stagingService().getOrderDetail(orderId);
      if (!detail) throw new NotFoundError("STAGING_ORDER_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STAGING_ORDER_MANUAL_REVIEW, (_event, value: unknown) => {
    try {
      return ipcSuccess(stagingService().manualReview(asManualReviewInput(object(value))));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STAGING_ORDER_CANCEL_LINE, (_event, value: unknown) => {
    try {
      return ipcSuccess(stagingService().cancelLine(asCancelLineInput(object(value))));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STAGING_ORDER_PROMOTION_PREVIEW, (_event, value: unknown) => {
    try {
      const stagingOrderId = positiveInt(value, "stagingOrderId");
      return ipcSuccess(promotionService().preview(stagingOrderId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ERP_SYNC_STAGING_ORDER_PROMOTE, (_event, value: unknown) => {
    try {
      const raw = object(value);
      const stagingOrderId = positiveInt(raw.stagingOrderId, "stagingOrderId");
      const actor = requiredString(raw.actor, "actor");
      const expectedUpdatedAt = optionalString(raw.expectedUpdatedAt, "expectedUpdatedAt");
      return ipcSuccess(
        promotionService().promote({
          stagingOrderId,
          actor,
          ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
