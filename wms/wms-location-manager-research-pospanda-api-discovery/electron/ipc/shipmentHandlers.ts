/**
 * Stage 19.7 shipment confirmation IPC handlers.
 */
import { app, dialog, ipcMain } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  ShipmentConfirmationService,
  assertShipmentPermission,
  assertNotLegacyShipmentBypass,
} from "../../src/services/shipment/index.js";
import type { ShipmentPartialPolicy } from "../../src/services/shipment/shipmentTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { nativeT } from "../nativeUiText.js";

function normalizeXlsxExportPath(filePath: string): string {
  let normalized = path.resolve(filePath);
  normalized = normalized.replace(/\.xlsx\.pdf\.xlsx$/i, ".xlsx");
  normalized = normalized.replace(/\.xlsx\.pdf$/i, ".xlsx");
  normalized = normalized.replace(/\.pdf\.xlsx$/i, ".xlsx");
  if (!normalized.toLowerCase().endsWith(".xlsx")) {
    normalized = `${normalized}.xlsx`;
  }
  return normalized;
}

function svc(): ShipmentConfirmationService {
  return new ShipmentConfirmationService(getAppDatabase());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid payload");
  }
  return value as Record<string, unknown>;
}

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return value;
}

function reqString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ValidationError(`${name} required`);
  return value.trim();
}

function roleOf(raw: Record<string, unknown>): string | null {
  return typeof raw.role === "string" ? raw.role : null;
}

export function registerShipmentIpcHandlers(): void {
  const channels = [
    IpcChannels.SHIPMENT_CREATE,
    IpcChannels.SHIPMENT_PREVIEW,
    IpcChannels.SHIPMENT_CONFIRM,
    IpcChannels.SHIPMENT_CONFIRM_PARTIAL,
    IpcChannels.SHIPMENT_BACKORDER_PREVIEW,
    IpcChannels.SHIPMENT_BACKORDER_CREATE,
    IpcChannels.SHIPMENT_CANCEL,
    IpcChannels.SHIPMENT_DETAIL,
    IpcChannels.SHIPMENT_PAGE,
    IpcChannels.SHIPMENT_ELIGIBLE_ORDERS_PAGE,
    IpcChannels.SHIPMENT_EVENTS_PAGE,
    IpcChannels.SHIPMENT_TRANSACTIONS_PAGE,
    IpcChannels.SHIPMENT_EXPORT_SHIPPABLE,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.SHIPMENT_CREATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.create", { role: roleOf(input) });
      assertNotLegacyShipmentBypass(
        typeof input.source === "string" ? input.source : "shipment_create",
        getAppDatabase(),
        { orderId: typeof input.outboundOrderId === "number" ? input.outboundOrderId : null },
      );
      return ipcSuccess(
        svc().createDraft({
          outboundOrderId: positiveInt(input.outboundOrderId, "outboundOrderId"),
          partialPolicy: (typeof input.partialPolicy === "string"
            ? input.partialPolicy
            : "FULL_ONLY") as ShipmentPartialPolicy,
          actor: typeof input.actor === "string" ? input.actor : null,
          role: roleOf(input),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.preview", { role: roleOf(input) });
      return ipcSuccess(
        svc().preview(positiveInt(input.shipmentId, "shipmentId"), typeof input.actor === "string" ? input.actor : null),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_CONFIRM, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.confirm", { role: roleOf(input) });
      assertNotLegacyShipmentBypass(
        typeof input.source === "string" ? input.source : "shipment_confirm",
        getAppDatabase(),
      );
      return ipcSuccess(
        svc().confirm({
          shipmentId: positiveInt(input.shipmentId, "shipmentId"),
          idempotencyKey: reqString(input.idempotencyKey, "idempotencyKey"),
          snapshotToken: typeof input.snapshotToken === "string" ? input.snapshotToken : null,
          mode: "full",
          actor: typeof input.actor === "string" ? input.actor : null,
          role: roleOf(input),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_CONFIRM_PARTIAL, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.confirm-partial", { role: roleOf(input) });
      const payload: {
        shipmentId: number;
        idempotencyKey: string;
        snapshotToken: string | null;
        mode: "partial";
        actor: string | null;
        role: string | null;
        itemQuantities?: Array<{ shipmentItemId: number; quantity: number }>;
      } = {
        shipmentId: positiveInt(input.shipmentId, "shipmentId"),
        idempotencyKey: reqString(input.idempotencyKey, "idempotencyKey"),
        snapshotToken: typeof input.snapshotToken === "string" ? input.snapshotToken : null,
        mode: "partial",
        actor: typeof input.actor === "string" ? input.actor : null,
        role: roleOf(input),
      };
      if (Array.isArray(input.itemQuantities)) {
        payload.itemQuantities = (input.itemQuantities as Array<Record<string, unknown>>).map((q) => ({
          shipmentItemId: positiveInt(q.shipmentItemId, "shipmentItemId"),
          quantity: positiveInt(q.quantity, "quantity"),
        }));
      }
      return ipcSuccess(svc().confirm(payload));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_CANCEL, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.cancel", { role: roleOf(input) });
      return ipcSuccess(
        svc().cancel(
          positiveInt(input.shipmentId, "shipmentId"),
          typeof input.actor === "string" ? input.actor : null,
          typeof input.reason === "string" ? input.reason : null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_DETAIL, (_e, shipmentId: unknown) => {
    try {
      assertShipmentPermission("shipment.view");
      return ipcSuccess(svc().getDetail(positiveInt(shipmentId, "shipmentId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertShipmentPermission("shipment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().page({
          warehouseId: input.warehouseId == null ? null : positiveInt(input.warehouseId, "warehouseId"),
          status: typeof input.status === "string" ? input.status : null,
          limit: typeof input.limit === "number" ? input.limit : 50,
          cursor: input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_ELIGIBLE_ORDERS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertShipmentPermission("shipment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().eligibleOrdersPage({
          warehouseId: input.warehouseId == null ? null : positiveInt(input.warehouseId, "warehouseId"),
          limit: typeof input.limit === "number" ? input.limit : 50,
          cursor: input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_BACKORDER_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().backorderPreview({
          shipmentId: positiveInt(input.shipmentId, "shipmentId"),
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_BACKORDER_CREATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.supervise", { role: roleOf(input) });
      return ipcSuccess(
        svc().backorderCreate({
          shipmentId: positiveInt(input.shipmentId, "shipmentId"),
          actor: typeof input.actor === "string" ? input.actor : null,
          idempotencyKey: typeof input.idempotencyKey === "string" ? input.idempotencyKey : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_EVENTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().eventsPage(
          positiveInt(input.shipmentId, "shipmentId"),
          input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
          typeof input.limit === "number" ? input.limit : 50,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_TRANSACTIONS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().transactionsPage(
          positiveInt(input.shipmentId, "shipmentId"),
          input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
          typeof input.limit === "number" ? input.limit : 50,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SHIPMENT_EXPORT_SHIPPABLE, async (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertShipmentPermission("shipment.view", { role: roleOf(input) });
      const shipmentId = positiveInt(input.shipmentId, "shipmentId");
      const built = await svc().buildShippableExport(shipmentId);

      let filePath: string | null =
        typeof input.outputPath === "string" && input.outputPath.length > 0
          ? path.resolve(input.outputPath)
          : null;

      if (!filePath) {
        const safeStem = built.fileName.replace(/[<>:"/\\|?*]/g, "_").trim() || "shipment";
        const defaultPath = path.join(app.getPath("desktop"), safeStem);
        const save = await dialog.showSaveDialog({
          title: nativeT("electron.dialog.exportShippableLines"),
          defaultPath,
          // No xlsx filter: Windows would append ".xlsx" into the name field.
        });
        if (save.canceled || !save.filePath) {
          return ipcSuccess({ cancelled: true as const });
        }
        filePath = save.filePath;
      }

      filePath = normalizeXlsxExportPath(filePath);

      const resolved = path.resolve(filePath);
      if (!path.isAbsolute(resolved) || resolved.includes("\0")) {
        throw new ValidationError("invalid_export_path");
      }
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, built.buffer);

      return ipcSuccess({
        cancelled: false as const,
        path: resolved,
        fileName: built.fileName,
        rowCount: built.rowCount,
        customerName: built.customerName,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
