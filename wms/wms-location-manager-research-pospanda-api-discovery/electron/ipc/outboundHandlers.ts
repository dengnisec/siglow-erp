/**
 * Stage 15 outbound shipping IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { OutboundService } from "../../src/services/outbound/index.js";
import type { OutboundOrderStatus } from "../../src/services/outbound/outboundTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { emitInventoryChanged } from "./inventoryChangedBroadcast.js";

function outboundService(): OutboundService {
  return new OutboundService(getAppDatabase());
}

function asId(value: unknown, code = "ORDER_NOT_FOUND"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asStatusFilter(value: unknown): OutboundOrderStatus | "all" {
  if (
    value === "all" ||
    value === "draft" ||
    value === "picking" ||
    value === "completed" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "all";
}

export function registerOutboundIpcHandlers(): void {
  const channels = [
    IpcChannels.OUTBOUND_LIST,
    IpcChannels.OUTBOUND_GET,
    IpcChannels.OUTBOUND_CREATE,
    IpcChannels.OUTBOUND_UPDATE,
    IpcChannels.OUTBOUND_DELETE_DRAFT,
    IpcChannels.OUTBOUND_START,
    IpcChannels.OUTBOUND_CANCEL,
    IpcChannels.OUTBOUND_COMPLETE,
    IpcChannels.OUTBOUND_ITEM_UPSERT,
    IpcChannels.OUTBOUND_ITEM_REMOVE,
    IpcChannels.OUTBOUND_ACTIVE_LOCATIONS,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.OUTBOUND_LIST, (_e, status: unknown) => {
    try {
      return ipcSuccess(outboundService().listOrders(asStatusFilter(status)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_GET, (_e, id: unknown) => {
    try {
      const detail = outboundService().getDetail(asId(id));
      if (!detail) throw new ValidationError("ORDER_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CREATE, (_e, raw: unknown) => {
    try {
      const body =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      return ipcSuccess(
        outboundService().createOrder({
          remark: typeof body.remark === "string" ? body.remark : null,
          createdBy:
            typeof body.createdBy === "string" ? body.createdBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_UPDATE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        outboundService().updateOrder(asId(body.id), {
          remark: typeof body.remark === "string" ? body.remark : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_DELETE_DRAFT, (_e, id: unknown) => {
    try {
      outboundService().deleteDraft(asId(id));
      return ipcSuccess({ deleted: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_START, (_e, id: unknown) => {
    try {
      return ipcSuccess(outboundService().startPicking(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CANCEL, (_e, id: unknown) => {
    try {
      return ipcSuccess(outboundService().cancelOrder(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_COMPLETE, (_e, id: unknown) => {
    try {
      const detail = outboundService().complete(asId(id));
      emitInventoryChanged();
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_ITEM_UPSERT, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        outboundService().upsertItem({
          orderId: asId(body.orderId),
          productId: asId(body.productId, "UNKNOWN_PRODUCT"),
          locationId: asId(body.locationId, "UNKNOWN_LOCATION"),
          batchNo: typeof body.batchNo === "string" ? body.batchNo : null,
          quantity: typeof body.quantity === "number" ? body.quantity : NaN,
          remark: typeof body.remark === "string" ? body.remark : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_ITEM_REMOVE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      outboundService().removeItem(
        asId(body.orderId),
        asId(body.itemId, "ITEM_NOT_FOUND"),
      );
      return ipcSuccess({ removed: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.OUTBOUND_ACTIVE_LOCATIONS,
    (_e, warehouseId: unknown) => {
      try {
        return ipcSuccess(
          outboundService().listActiveLocations(
            asId(warehouseId, "WAREHOUSE_REQUIRED"),
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
