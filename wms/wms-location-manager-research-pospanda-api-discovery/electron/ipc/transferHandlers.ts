/**
 * Stage 14 inventory transfer IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { TransferService } from "../../src/services/transfer/index.js";
import type { TransferOrderStatus } from "../../src/services/transfer/transferTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { emitInventoryChanged } from "./inventoryChangedBroadcast.js";

function transferService(): TransferService {
  return new TransferService(getAppDatabase());
}

function asId(value: unknown, code = "ORDER_NOT_FOUND"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asStatusFilter(value: unknown): TransferOrderStatus | "all" {
  if (
    value === "all" ||
    value === "draft" ||
    value === "transferring" ||
    value === "completed" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "all";
}

export function registerTransferIpcHandlers(): void {
  const channels = [
    IpcChannels.TRANSFER_LIST,
    IpcChannels.TRANSFER_GET,
    IpcChannels.TRANSFER_CREATE,
    IpcChannels.TRANSFER_UPDATE,
    IpcChannels.TRANSFER_DELETE_DRAFT,
    IpcChannels.TRANSFER_START,
    IpcChannels.TRANSFER_CANCEL,
    IpcChannels.TRANSFER_COMPLETE,
    IpcChannels.TRANSFER_ITEM_UPSERT,
    IpcChannels.TRANSFER_ITEM_REMOVE,
    IpcChannels.TRANSFER_ACTIVE_LOCATIONS,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.TRANSFER_LIST, (_e, status: unknown) => {
    try {
      return ipcSuccess(transferService().listOrders(asStatusFilter(status)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_GET, (_e, id: unknown) => {
    try {
      const detail = transferService().getDetail(asId(id));
      if (!detail) throw new ValidationError("ORDER_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_CREATE, (_e, raw: unknown) => {
    try {
      const body =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      return ipcSuccess(
        transferService().createOrder({
          remark: typeof body.remark === "string" ? body.remark : null,
          createdBy:
            typeof body.createdBy === "string" ? body.createdBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_UPDATE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        transferService().updateOrder(asId(body.id), {
          remark: typeof body.remark === "string" ? body.remark : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_DELETE_DRAFT, (_e, id: unknown) => {
    try {
      transferService().deleteDraft(asId(id));
      return ipcSuccess({ deleted: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_START, (_e, id: unknown) => {
    try {
      return ipcSuccess(transferService().startTransferring(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_CANCEL, (_e, id: unknown) => {
    try {
      return ipcSuccess(transferService().cancelOrder(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_COMPLETE, (_e, id: unknown) => {
    try {
      const detail = transferService().complete(asId(id));
      emitInventoryChanged();
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_ITEM_UPSERT, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        transferService().upsertItem({
          orderId: asId(body.orderId),
          productId: asId(body.productId, "UNKNOWN_PRODUCT"),
          sourceLocationId: asId(body.sourceLocationId, "UNKNOWN_LOCATION"),
          targetLocationId: asId(body.targetLocationId, "UNKNOWN_LOCATION"),
          batchNo: typeof body.batchNo === "string" ? body.batchNo : null,
          quantity: typeof body.quantity === "number" ? body.quantity : NaN,
          remark: typeof body.remark === "string" ? body.remark : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.TRANSFER_ITEM_REMOVE, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      transferService().removeItem(
        asId(body.orderId),
        asId(body.itemId, "ITEM_NOT_FOUND"),
      );
      return ipcSuccess({ removed: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.TRANSFER_ACTIVE_LOCATIONS,
    (_e, warehouseId: unknown) => {
      try {
        return ipcSuccess(
          transferService().listActiveLocations(
            asId(warehouseId, "WAREHOUSE_REQUIRED"),
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
