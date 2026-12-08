/**
 * Stage 13 inbound receiving IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { InboundService } from "../../src/services/inbound/index.js";
import type { InboundOrderStatus } from "../../src/services/inbound/inboundTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { emitInventoryChanged } from "./inventoryChangedBroadcast.js";

function inboundService(): InboundService {
  return new InboundService(getAppDatabase());
}

function asId(value: unknown, code = "ORDER_NOT_FOUND"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asStatusFilter(value: unknown): InboundOrderStatus | "all" {
  if (
    value === "all" ||
    value === "draft" ||
    value === "receiving" ||
    value === "completed" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "all";
}

export function registerInboundIpcHandlers(): void {
  const channels = [
    IpcChannels.INBOUND_LIST,
    IpcChannels.INBOUND_GET,
    IpcChannels.INBOUND_CREATE,
    IpcChannels.INBOUND_UPDATE,
    IpcChannels.INBOUND_DELETE_DRAFT,
    IpcChannels.INBOUND_START,
    IpcChannels.INBOUND_CANCEL,
    IpcChannels.INBOUND_COMPLETE,
    IpcChannels.INBOUND_ITEM_UPSERT,
    IpcChannels.INBOUND_ITEM_REMOVE,
    IpcChannels.INBOUND_ACTIVE_LOCATIONS,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.INBOUND_LIST, (_e, status: unknown) => {
    try {
      return ipcSuccess(inboundService().listOrders(asStatusFilter(status)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_GET, (_e, id: unknown) => {
    try {
      const detail = inboundService().getDetail(asId(id));
      if (!detail) throw new ValidationError("ORDER_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_CREATE, (_e, raw: unknown) => {
    try {
      const body =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      const order = inboundService().createOrder({
        remark: typeof body.remark === "string" ? body.remark : null,
        createdBy: typeof body.createdBy === "string" ? body.createdBy : null,
      });
      return ipcSuccess(order);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_UPDATE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      const order = inboundService().updateOrder(asId(body.id), {
        remark: typeof body.remark === "string" ? body.remark : null,
      });
      return ipcSuccess(order);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_DELETE_DRAFT, (_e, id: unknown) => {
    try {
      inboundService().deleteDraft(asId(id));
      return ipcSuccess({ deleted: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_START, (_e, id: unknown) => {
    try {
      return ipcSuccess(inboundService().startReceiving(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_CANCEL, (_e, id: unknown) => {
    try {
      return ipcSuccess(inboundService().cancelOrder(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_COMPLETE, (_e, id: unknown) => {
    try {
      const detail = inboundService().complete(asId(id));
      emitInventoryChanged();
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_ITEM_UPSERT, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      const item = inboundService().upsertItem({
        orderId: asId(body.orderId),
        productId: asId(body.productId, "UNKNOWN_PRODUCT"),
        locationId: asId(body.locationId, "UNKNOWN_LOCATION"),
        batchNo: typeof body.batchNo === "string" ? body.batchNo : null,
        receivedQty:
          typeof body.receivedQty === "number" ? body.receivedQty : NaN,
        ...(typeof body.expectedQty === "number"
          ? { expectedQty: body.expectedQty }
          : {}),
        remark: typeof body.remark === "string" ? body.remark : null,
      });
      return ipcSuccess(item);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_ITEM_REMOVE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      inboundService().removeItem(
        asId(body.orderId),
        asId(body.itemId, "ITEM_NOT_FOUND"),
      );
      return ipcSuccess({ removed: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_ACTIVE_LOCATIONS, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(
        inboundService().listActiveLocations(asId(warehouseId, "WAREHOUSE_REQUIRED")),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
