import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  InventoryAuditService,
  type InventoryAuditFilter,
  type InventoryAuditSort,
} from "../../src/services/inventoryAudit/index.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { filterCsv, nativeT } from "../nativeUiText.js";

function service(): InventoryAuditService {
  return new InventoryAuditService(getAppDatabase());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid inventory audit payload");
  }
  return value as Record<string, unknown>;
}

function optionalPositiveInt(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return value;
}

function id(value: unknown, name = "id"): number {
  const parsed = optionalPositiveInt(value, name);
  if (parsed === undefined) throw new ValidationError(`${name} is required`);
  return parsed;
}

function nullableString(value: unknown, name: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string") return value;
  throw new ValidationError(`${name} must be a string or null`);
}

function filter(value: unknown): InventoryAuditFilter {
  if (value === undefined) return {};
  const raw = object(value);
  const result: InventoryAuditFilter = {};
  for (const key of ["warehouseId", "productId", "locationId"] as const) {
    if (raw[key] !== undefined && raw[key] !== null) {
      result[key] = id(raw[key], key);
    }
  }
  for (const key of [
    "dateFrom", "dateTo", "transactionType", "sourceType", "sourceRef",
    "operatorId", "query",
  ] as const) {
    const parsed = nullableString(raw[key], key);
    if (parsed !== undefined) result[key] = parsed;
  }
  if (Object.prototype.hasOwnProperty.call(raw, "batchNo")) {
    result.batchNo = nullableString(raw.batchNo, "batchNo") ?? null;
  }
  return result;
}

function sort(value: unknown): InventoryAuditSort {
  if (value === undefined) return { field: "created_at", direction: "desc" };
  const raw = object(value);
  const fields = new Set([
    "created_at", "transaction_no", "quantity_delta",
    "product_reference", "location_code",
  ]);
  if (
    typeof raw.field !== "string" ||
    !fields.has(raw.field) ||
    (raw.direction !== "asc" && raw.direction !== "desc")
  ) {
    throw new ValidationError("invalid inventory audit sort");
  }
  return {
    field: raw.field as InventoryAuditSort["field"],
    direction: raw.direction,
  };
}

function pagePayload(value: unknown) {
  const raw = object(value ?? {});
  return {
    filter: filter(raw.filter),
    page: optionalPositiveInt(raw.page, "page"),
    pageSize: optionalPositiveInt(raw.pageSize, "pageSize"),
  };
}

function writeCsvAtomically(filePath: string, lines: Iterable<string>): number {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  let handle: number | undefined;
  let bytesWritten = 0;
  try {
    handle = fs.openSync(tempPath, "wx");
    for (const line of lines) {
      const bytes = Buffer.from(line, "utf8");
      fs.writeSync(handle, bytes);
      bytesWritten += bytes.length;
    }
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(tempPath, filePath);
    return bytesWritten;
  } catch (error) {
    if (handle !== undefined) fs.closeSync(handle);
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failure; preserve the original error.
    }
    throw error;
  }
}

export function registerInventoryAuditIpcHandlers(): void {
  const channels = [
    IpcChannels.INVENTORY_AUDIT_TRANSACTIONS_PAGE,
    IpcChannels.INVENTORY_AUDIT_TRANSACTION_DETAIL,
    IpcChannels.INVENTORY_AUDIT_EVENTS_PAGE,
    IpcChannels.INVENTORY_AUDIT_EVENT_DETAIL,
    IpcChannels.INVENTORY_AUDIT_TIMELINE,
    IpcChannels.INVENTORY_AUDIT_FILTER_OPTIONS,
    IpcChannels.INVENTORY_AUDIT_EXPORT_TRANSACTIONS,
    IpcChannels.INVENTORY_AUDIT_RELATIONSHIP_SUMMARY,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.INVENTORY_AUDIT_FILTER_OPTIONS, () => {
    try {
      return ipcSuccess(service().filterOptions());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INVENTORY_AUDIT_TRANSACTIONS_PAGE, (_event, value) => {
    try {
      const raw = object(value ?? {});
      const input = pagePayload(raw);
      const paginationMode =
        raw.paginationMode === "keyset" || raw.paginationMode === "offset"
          ? raw.paginationMode
          : "keyset";
      let cursor: { createdAt: string; id: number } | undefined;
      if (raw.cursor && typeof raw.cursor === "object" && !Array.isArray(raw.cursor)) {
        const c = raw.cursor as Record<string, unknown>;
        if (typeof c.createdAt === "string" && typeof c.id === "number") {
          cursor = { createdAt: c.createdAt, id: c.id };
        } else if (raw.cursor != null) {
          throw new ValidationError("invalid pagination cursor");
        }
      }
      const direction =
        raw.direction === "prev" || raw.direction === "next" ? raw.direction : "next";
      return ipcSuccess(
        service().listTransactionsPage(
          input.filter,
          input.page,
          input.pageSize,
          sort(raw.sort),
          {
            paginationMode,
            ...(cursor ? { cursor } : {}),
            direction,
          },
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INVENTORY_AUDIT_TRANSACTION_DETAIL, (_event, value) => {
    try {
      return ipcSuccess(service().getTransactionDetail(id(value)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INVENTORY_AUDIT_EVENTS_PAGE, (_event, value) => {
    try {
      const input = pagePayload(value ?? {});
      return ipcSuccess(
        service().listEventsPage(input.filter, input.page, input.pageSize),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INVENTORY_AUDIT_EVENT_DETAIL, (_event, value) => {
    try {
      if (typeof value !== "string") throw new ValidationError("event key is required");
      return ipcSuccess(service().getEventDetail(value));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INVENTORY_AUDIT_TIMELINE, (_event, value) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        service().timeline(
          id(raw.productId, "productId"),
          id(raw.locationId, "locationId"),
          nullableString(raw.batchNo, "batchNo"),
          optionalPositiveInt(raw.page, "page"),
          optionalPositiveInt(raw.pageSize, "pageSize"),
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INVENTORY_AUDIT_RELATIONSHIP_SUMMARY, (_event, value) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        service().relationshipSummary(
          id(raw.productId, "productId"),
          id(raw.locationId, "locationId"),
          nullableString(raw.batchNo, "batchNo"),
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.INVENTORY_AUDIT_EXPORT_TRANSACTIONS,
    async (_event, value) => {
      try {
        const raw = object(value ?? {});
        const auditFilter = filter(raw.filter);
        const save = await dialog.showSaveDialog({
          title: nativeT("electron.dialog.exportInventoryAudit"),
          defaultPath: "inventory-audit.csv",
          filters: [filterCsv()],
        });
        if (save.canceled || !save.filePath) {
          return ipcSuccess({ cancelled: true as const });
        }
        const bytesWritten = writeCsvAtomically(
          save.filePath,
          service().exportTransactionsCsv(auditFilter),
        );
        return ipcSuccess({ cancelled: false as const, bytesWritten });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
