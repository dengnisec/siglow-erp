import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  InventoryAuditAnomalyService,
  type AuditAnomalyFilter,
  type AuditAnomalyStatus,
  type AuditAnomalyType,
  type AuditScanType,
  type KeysetCursor,
} from "../../src/services/inventoryAudit/index.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { filterCsv, nativeT } from "../nativeUiText.js";

const DEFAULT_SCAN_BATCH_SIZE = 500;

function service(): InventoryAuditAnomalyService {
  return new InventoryAuditAnomalyService(getAppDatabase());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid audit anomaly payload");
  }
  return value as Record<string, unknown>;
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

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ValidationError(`${name} must be a string`);
  return value;
}

function asCursor(value: unknown): KeysetCursor | null {
  if (value === undefined || value === null) return null;
  const raw = object(value);
  if (typeof raw.createdAt !== "string" || typeof raw.id !== "number") {
    throw new ValidationError("invalid pagination cursor");
  }
  return { createdAt: raw.createdAt, id: raw.id };
}

function asAnomalyFilter(raw: Record<string, unknown>): AuditAnomalyFilter {
  const scanRunId = optionalPositiveInt(raw.scanRunId, "scanRunId");
  const anomalyType = optionalString(raw.anomalyType, "anomalyType") as
    | AuditAnomalyType
    | undefined;
  const severity = optionalString(raw.severity, "severity") as
    | NonNullable<AuditAnomalyFilter["severity"]>
    | undefined;
  const status = optionalString(raw.status, "status") as AuditAnomalyStatus | undefined;
  const productId = optionalPositiveInt(raw.productId, "productId");
  const locationId = optionalPositiveInt(raw.locationId, "locationId");
  return {
    ...(scanRunId !== undefined ? { scanRunId } : {}),
    ...(anomalyType !== undefined ? { anomalyType } : {}),
    ...(severity !== undefined ? { severity } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(productId !== undefined ? { productId } : {}),
    ...(locationId !== undefined ? { locationId } : {}),
  };
}

export function registerAuditAnomalyIpcHandlers(): void {
  const channels = [
    IpcChannels.AUDIT_ANOMALY_SCAN_START,
    IpcChannels.AUDIT_ANOMALY_SCAN_CANCEL,
    IpcChannels.AUDIT_ANOMALY_SCAN_GET,
    IpcChannels.AUDIT_ANOMALY_SCAN_LIST,
    IpcChannels.AUDIT_ANOMALY_LIST,
    IpcChannels.AUDIT_ANOMALY_GET,
    IpcChannels.AUDIT_ANOMALY_UPDATE_STATUS,
    IpcChannels.AUDIT_ANOMALY_EXPORT,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.AUDIT_ANOMALY_SCAN_START, async (event, value: unknown) => {
    try {
      const raw = object(value ?? {});
      if (typeof raw.scanType !== "string") {
        throw new ValidationError("scanType is required");
      }
      const scopeType = optionalString(raw.scopeType, "scopeType");
      const started = service().startScan({
        scanType: raw.scanType as AuditScanType,
        ...(scopeType !== undefined ? { scopeType } : {}),
        scopeId: optionalString(raw.scopeId, "scopeId") ?? null,
        createdBy: optionalString(raw.createdBy, "createdBy") ?? null,
      });
      const sendProgress = (scanned: number, anomalies: number, status: string) => {
        event.sender.send(IpcChannels.AUDIT_ANOMALY_SCAN_PROGRESS, {
          scanned,
          anomalies,
          status,
        });
      };
      sendProgress(started.scanned_count, started.anomaly_count, started.status);
      let result = service().runScanBatch(started.id, DEFAULT_SCAN_BATCH_SIZE);
      while (!result.done) {
        sendProgress(
          result.scanRun.scanned_count,
          result.scanRun.anomaly_count,
          result.scanRun.status,
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        result = service().runScanBatch(started.id, DEFAULT_SCAN_BATCH_SIZE);
      }
      return ipcSuccess(result.scanRun);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AUDIT_ANOMALY_SCAN_CANCEL, (_event, value: unknown) => {
    try {
      return ipcSuccess(service().cancelScan(positiveInt(value, "scanRunId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AUDIT_ANOMALY_SCAN_GET, (_event, value: unknown) => {
    try {
      return ipcSuccess(service().getScanRun(positiveInt(value, "scanRunId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AUDIT_ANOMALY_SCAN_LIST, (_event, limit: unknown) => {
    try {
      return ipcSuccess(service().listScanRuns(optionalPositiveInt(limit, "limit") ?? 50));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AUDIT_ANOMALY_LIST, (_event, value: unknown) => {
    try {
      const raw = object(value ?? {});
      const pageSize = optionalPositiveInt(raw.pageSize, "pageSize");
      return ipcSuccess(
        service().listAnomalies(asAnomalyFilter(object(raw.filter ?? {})), {
          cursor: asCursor(raw.cursor),
          ...(pageSize !== undefined ? { pageSize } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AUDIT_ANOMALY_GET, (_event, value: unknown) => {
    try {
      return ipcSuccess(service().getAnomaly(positiveInt(value, "anomalyId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.AUDIT_ANOMALY_UPDATE_STATUS,
    (_event, anomalyId: unknown, status: unknown, resolutionNote: unknown) => {
      try {
        const id = positiveInt(anomalyId, "anomalyId");
        if (
          status !== "open" &&
          status !== "acknowledged" &&
          status !== "resolved" &&
          status !== "ignored"
        ) {
          throw new ValidationError("invalid anomaly status");
        }
        return ipcSuccess(
          service().updateAnomalyStatus(
            id,
            status,
            optionalString(resolutionNote, "resolutionNote") ?? null,
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.AUDIT_ANOMALY_EXPORT, async (_event, value: unknown) => {
    try {
      const { dialog } = await import("electron");
      const fs = await import("node:fs");
      const { inventoryAuditCsvLine } = await import(
        "../../src/services/inventoryAudit/InventoryAuditService.js"
      );
      const raw = object(value ?? {});
      const filter = asAnomalyFilter(raw.filter ? object(raw.filter) : {});
      const result = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.exportAuditAnomalies"),
        defaultPath: "audit-anomalies.csv",
        filters: [filterCsv()],
      });
      if (result.canceled || !result.filePath) {
        return ipcSuccess({ canceled: true as const });
      }
      const tempPath = `${result.filePath}.tmp-${process.pid}-${Date.now()}`;
      let handle: number | undefined;
      let bytesWritten = 0;
      let rows = 0;
      try {
        handle = fs.openSync(tempPath, "wx");
        const write = (line: string) => {
          const bytes = Buffer.from(line, "utf8");
          fs.writeSync(handle!, bytes);
          bytesWritten += bytes.length;
        };
        write("\uFEFF");
        write(
          inventoryAuditCsvLine([
            "Detected At", "Severity", "Type", "Status", "Product Id", "Location Id",
            "Batch", "Transaction Id", "Source Ref", "External Ref", "Recommended Action",
          ]),
        );
        let cursor: KeysetCursor | null = null;
        for (;;) {
          const page = service().listAnomalies(filter, { cursor, pageSize: 500 });
          for (const row of page.rows) {
            write(
              inventoryAuditCsvLine([
                row.detected_at, row.severity, row.anomaly_type, row.status,
                row.product_id, row.location_id, row.batch_no, row.transaction_id,
                row.source_ref, row.external_ref, row.recommended_action,
              ]),
            );
            rows += 1;
          }
          if (!page.hasMore || !page.nextCursor) break;
          cursor = page.nextCursor;
        }
        fs.fsyncSync(handle);
        fs.closeSync(handle);
        handle = undefined;
        fs.renameSync(tempPath, result.filePath);
      } catch (error) {
        if (handle !== undefined) fs.closeSync(handle);
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // ignore
        }
        throw error;
      }
      return ipcSuccess({
        canceled: false as const,
        path: result.filePath,
        bytes: bytesWritten,
        rows,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
