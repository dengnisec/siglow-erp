/**
 * Stage 16 stocktake IPC handlers.
 */
import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { StocktakeService } from "../../src/services/stocktake/index.js";
import {
  getMobileHttpServer,
  MobileCountJobService,
  MobileSettingsService,
} from "../../src/services/mobile/index.js";
import type {
  StocktakeItemFilter,
  StocktakeOrderStatus,
  StocktakeScopeType,
} from "../../src/services/stocktake/stocktakeTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { emitInventoryChanged } from "./inventoryChangedBroadcast.js";
import { sanitizeFileName } from "../printing/labelPrintIo.js";
import { filterCsv, nativeT } from "../nativeUiText.js";

function stocktakeService(): StocktakeService {
  return new StocktakeService(getAppDatabase());
}

function asId(value: unknown, code = "ORDER_NOT_FOUND"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asStatusFilter(value: unknown): StocktakeOrderStatus | "all" {
  if (
    value === "all" ||
    value === "draft" ||
    value === "counting" ||
    value === "review" ||
    value === "completed" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "all";
}

function asScopeType(value: unknown): StocktakeScopeType {
  if (value === "warehouse" || value === "aisle" || value === "locations") {
    return value;
  }
  throw new ValidationError("INVALID_SCOPE_TYPE");
}

function asItemFilter(value: unknown): StocktakeItemFilter {
  if (
    value === "all" ||
    value === "uncounted" ||
    value === "counted" ||
    value === "match" ||
    value === "surplus" ||
    value === "shortage" ||
    value === "conflict"
  ) {
    return value;
  }
  return "all";
}

export function registerStocktakeIpcHandlers(): void {
  const channels = [
    IpcChannels.STOCKTAKE_LIST,
    IpcChannels.STOCKTAKE_GET,
    IpcChannels.STOCKTAKE_CREATE,
    IpcChannels.STOCKTAKE_UPDATE,
    IpcChannels.STOCKTAKE_DELETE_DRAFT,
    IpcChannels.STOCKTAKE_START,
    IpcChannels.STOCKTAKE_PDA_CLAIM_QR,
    IpcChannels.STOCKTAKE_CANCEL,
    IpcChannels.STOCKTAKE_ENTER_REVIEW,
    IpcChannels.STOCKTAKE_COMPLETE,
    IpcChannels.STOCKTAKE_ITEM_UPDATE_COUNT,
    IpcChannels.STOCKTAKE_ITEM_ADD_SURPLUS,
    IpcChannels.STOCKTAKE_ITEMS_PAGE,
    IpcChannels.STOCKTAKE_SCOPE_OPTIONS,
    IpcChannels.STOCKTAKE_SCOPE_PREVIEW,
    IpcChannels.STOCKTAKE_EXPORT_DIFFERENCES,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.STOCKTAKE_LIST, (_e, status: unknown) => {
    try {
      return ipcSuccess(stocktakeService().listOrders(asStatusFilter(status)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_GET, (_e, id: unknown) => {
    try {
      const detail = stocktakeService().getDetail(asId(id));
      if (!detail) throw new ValidationError("ORDER_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_CREATE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      const createInput: {
        warehouseId: number;
        scopeType: ReturnType<typeof asScopeType>;
        aisles?: string[];
        locationIds?: number[];
        remark?: string | null;
        createdBy?: string | null;
        countMode?: "detailed" | "quick";
      } = {
        warehouseId: asId(body.warehouseId, "WAREHOUSE_REQUIRED"),
        scopeType: asScopeType(body.scopeType),
        remark: typeof body.remark === "string" ? body.remark : null,
        createdBy:
          typeof body.createdBy === "string" ? body.createdBy : null,
        countMode: body.countMode === "quick" ? "quick" : "detailed",
      };
      if (Array.isArray(body.aisles)) {
        createInput.aisles = body.aisles.filter(
          (a): a is string => typeof a === "string",
        );
      }
      if (Array.isArray(body.locationIds)) {
        createInput.locationIds = body.locationIds.filter(
          (n): n is number => typeof n === "number",
        );
      }
      return ipcSuccess(stocktakeService().createOrder(createInput));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_UPDATE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        stocktakeService().updateOrder(asId(body.id), {
          remark: typeof body.remark === "string" ? body.remark : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_DELETE_DRAFT, (_e, id: unknown) => {
    try {
      stocktakeService().deleteDraft(asId(id));
      return ipcSuccess({ deleted: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_START, (_e, id: unknown) => {
    try {
      return ipcSuccess(stocktakeService().start(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_PDA_CLAIM_QR, async (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      const orderId = asId(body.orderId);
      const db = getAppDatabase();
      const server = getMobileHttpServer(db);
      const status = server.getStatus();
      const settings = new MobileSettingsService(db).load();
      const serverUrl =
        typeof body.serverUrl === "string" && body.serverUrl.trim()
          ? body.serverUrl.trim()
          : (status.serverUrls.find((u) => !u.includes("127.0.0.1")) ??
            status.serverUrls[0] ??
            `http://127.0.0.1:${settings.port}`);
      const result = await new MobileCountJobService(db).ensurePdaClaimQrForStocktake({
        stocktakeOrderId: orderId,
        serverUrl,
        operator: typeof body.operator === "string" ? body.operator : null,
      });
      return ipcSuccess({
        jobId: result.jobId,
        jobUuid: result.jobUuid,
        assignmentId: result.assignmentId,
        assignmentUuid: result.assignmentUuid,
        zoneName: result.zoneName,
        createdJob: result.createdJob,
        serverUrl,
        payload: result.qr.payload,
        json: result.qr.json,
        dataUrl: result.qr.dataUrl,
        expiresAt: result.qr.payload.expiresAt,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_CANCEL, (_e, id: unknown) => {
    try {
      return ipcSuccess(stocktakeService().cancelOrder(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_ENTER_REVIEW, (_e, id: unknown) => {
    try {
      return ipcSuccess(stocktakeService().enterReview(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_COMPLETE, (_e, id: unknown) => {
    try {
      const result = stocktakeService().complete(asId(id));
      if (result.outcome === "completed" && (result.adjustedLines ?? 0) > 0) {
        emitInventoryChanged();
      }
      return ipcSuccess(result);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_ITEM_UPDATE_COUNT, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        stocktakeService().updateCount(
          asId(body.orderId),
          asId(body.itemId, "ITEM_NOT_FOUND"),
          typeof body.countedQuantity === "number"
            ? body.countedQuantity
            : NaN,
          typeof body.remark === "string" ? body.remark : null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_ITEM_ADD_SURPLUS, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        stocktakeService().addSurplusItem({
          orderId: asId(body.orderId),
          productId: asId(body.productId, "UNKNOWN_PRODUCT"),
          locationId: asId(body.locationId, "UNKNOWN_LOCATION"),
          batchNo: typeof body.batchNo === "string" ? body.batchNo : null,
          countedQuantity:
            typeof body.countedQuantity === "number"
              ? body.countedQuantity
              : NaN,
          remark: typeof body.remark === "string" ? body.remark : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_ITEMS_PAGE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        stocktakeService().listItemsPage({
          orderId: asId(body.orderId),
          page: typeof body.page === "number" ? body.page : 1,
          pageSize: typeof body.pageSize === "number" ? body.pageSize : 100,
          filter: asItemFilter(body.filter),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_SCOPE_OPTIONS, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(
        stocktakeService().listScopeOptions(
          asId(warehouseId, "WAREHOUSE_REQUIRED"),
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_SCOPE_PREVIEW, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      const previewInput: {
        warehouseId: number;
        scopeType: ReturnType<typeof asScopeType>;
        aisles?: string[];
        locationIds?: number[];
      } = {
        warehouseId: asId(body.warehouseId, "WAREHOUSE_REQUIRED"),
        scopeType: asScopeType(body.scopeType),
      };
      if (Array.isArray(body.aisles)) {
        previewInput.aisles = body.aisles.filter(
          (a): a is string => typeof a === "string",
        );
      }
      if (Array.isArray(body.locationIds)) {
        previewInput.locationIds = body.locationIds.filter(
          (n): n is number => typeof n === "number",
        );
      }
      return ipcSuccess(stocktakeService().previewScope(previewInput));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_EXPORT_DIFFERENCES, async (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      const orderId = asId(body.orderId);
      const allItems = body.allItems === true;
      const detail = stocktakeService().getDetail(orderId);
      if (!detail) throw new ValidationError("ORDER_NOT_FOUND");
      const csv = stocktakeService().buildDifferencesCsv(orderId, { allItems });
      const save = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.exportStocktakeDifferences"),
        defaultPath: sanitizeFileName(
          `${detail.order.order_no}-differences.csv`,
        ),
        filters: [filterCsv()],
      });
      if (save.canceled || !save.filePath) {
        return ipcSuccess({ cancelled: true as const });
      }
      fs.writeFileSync(save.filePath, csv, "utf8");
      return ipcSuccess({ cancelled: false as const, path: save.filePath });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
