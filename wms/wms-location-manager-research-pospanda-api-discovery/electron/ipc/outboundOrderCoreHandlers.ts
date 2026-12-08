/**
 * Stage 19.1 formal outbound order core IPC handlers (manual create + lifecycle).
 * Main process validates every field; the renderer can never set status, order_no, or
 * external identity fields directly.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { OutboundOrderCoreService } from "../../src/services/outbound/index.js";
import type {
  CreateManualOutboundOrderInput,
  OutboundOrderCoreFilter,
  OutboundOrderCoreLineInput,
  OutboundOrderCoreStatus,
  OutboundOrderPriority,
  UpdateOutboundOrderCoreInput,
} from "../../src/services/outbound/outboundOrderCoreTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";

function coreService(): OutboundOrderCoreService {
  return new OutboundOrderCoreService(getAppDatabase());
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

function optionalPositiveInt(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return positiveInt(value, name);
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (value !== null && typeof value !== "string") throw new ValidationError(`${name} must be a string`);
  return value ?? undefined;
}

function optionalNullableString(value: unknown, name: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value !== null && typeof value !== "string") throw new ValidationError(`${name} must be a string`);
  return value;
}

const STATUSES: ReadonlySet<string> = new Set([
  "draft",
  "ready",
  "planning",
  "allocated",
  "picking",
  "partially_picked",
  "picked",
  "shipping",
  "partially_shipped",
  "shipped",
  "completed",
  "on_hold",
  "cancelled",
  "conflict",
]);

const ORDER_TYPES: ReadonlySet<string> = new Set(["manual", "promoted"]);
const PRIORITIES: ReadonlySet<string> = new Set(["low", "normal", "high", "urgent"]);

function asPriority(value: unknown): OutboundOrderPriority | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !PRIORITIES.has(value)) throw new ValidationError("invalid priority");
  return value as OutboundOrderPriority;
}

function asFilter(raw: Record<string, unknown>): OutboundOrderCoreFilter {
  const filter: OutboundOrderCoreFilter = {};
  if (raw.status !== undefined) {
    if (typeof raw.status !== "string" || !STATUSES.has(raw.status)) throw new ValidationError("invalid status");
    filter.status = raw.status as OutboundOrderCoreStatus;
  }
  if (raw.orderType !== undefined) {
    if (typeof raw.orderType !== "string" || !ORDER_TYPES.has(raw.orderType)) {
      throw new ValidationError("invalid orderType");
    }
    filter.orderType = raw.orderType as "manual" | "promoted";
  }
  const warehouseId = optionalPositiveInt(raw.warehouseId, "warehouseId");
  if (warehouseId !== undefined) filter.warehouseId = warehouseId;
  const search = optionalString(raw.search, "search");
  if (search !== undefined) filter.search = search;
  if (raw.conflictOnly === true) filter.conflictOnly = true;
  return filter;
}

function asCursor(raw: unknown): { createdAt: string; id: number } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.createdAt === "string" && typeof c.id === "number") {
    return { createdAt: c.createdAt, id: c.id };
  }
  return null;
}

function asLineInput(raw: unknown): OutboundOrderCoreLineInput {
  const line = object(raw);
  return {
    productId: positiveInt(line.productId, "productId"),
    orderedQuantity: positiveInt(line.orderedQuantity, "orderedQuantity"),
    ...(line.externalLineId !== undefined
      ? { externalLineId: optionalNullableString(line.externalLineId, "externalLineId") ?? null }
      : {}),
    ...(line.lineNo !== undefined ? { lineNo: line.lineNo === null ? null : positiveInt(line.lineNo, "lineNo") } : {}),
    ...(line.unitOfMeasure !== undefined
      ? { unitOfMeasure: optionalNullableString(line.unitOfMeasure, "unitOfMeasure") ?? null }
      : {}),
    ...(line.remark !== undefined ? { remark: optionalNullableString(line.remark, "remark") ?? null } : {}),
  };
}

function asCreateManualInput(raw: Record<string, unknown>): CreateManualOutboundOrderInput {
  if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
    throw new ValidationError("ORDER_MUST_HAVE_AT_LEAST_ONE_LINE");
  }
  const priority = asPriority(raw.priority);
  return {
    warehouseId: positiveInt(raw.warehouseId, "warehouseId"),
    ...(priority !== undefined ? { priority } : {}),
    ...(raw.orderDate !== undefined ? { orderDate: optionalNullableString(raw.orderDate, "orderDate") ?? null } : {}),
    ...(raw.requiredShipDate !== undefined
      ? { requiredShipDate: optionalNullableString(raw.requiredShipDate, "requiredShipDate") ?? null }
      : {}),
    ...(raw.customerCode !== undefined
      ? { customerCode: optionalNullableString(raw.customerCode, "customerCode") ?? null }
      : {}),
    ...(raw.customerName !== undefined
      ? { customerName: optionalNullableString(raw.customerName, "customerName") ?? null }
      : {}),
    ...(raw.shippingName !== undefined
      ? { shippingName: optionalNullableString(raw.shippingName, "shippingName") ?? null }
      : {}),
    ...(raw.shippingAddress1 !== undefined
      ? { shippingAddress1: optionalNullableString(raw.shippingAddress1, "shippingAddress1") ?? null }
      : {}),
    ...(raw.shippingAddress2 !== undefined
      ? { shippingAddress2: optionalNullableString(raw.shippingAddress2, "shippingAddress2") ?? null }
      : {}),
    ...(raw.shippingCity !== undefined
      ? { shippingCity: optionalNullableString(raw.shippingCity, "shippingCity") ?? null }
      : {}),
    ...(raw.shippingPostcode !== undefined
      ? { shippingPostcode: optionalNullableString(raw.shippingPostcode, "shippingPostcode") ?? null }
      : {}),
    ...(raw.shippingProvince !== undefined
      ? { shippingProvince: optionalNullableString(raw.shippingProvince, "shippingProvince") ?? null }
      : {}),
    ...(raw.shippingCountry !== undefined
      ? { shippingCountry: optionalNullableString(raw.shippingCountry, "shippingCountry") ?? null }
      : {}),
    ...(raw.shippingPhone !== undefined
      ? { shippingPhone: optionalNullableString(raw.shippingPhone, "shippingPhone") ?? null }
      : {}),
    ...(raw.shippingEmail !== undefined
      ? { shippingEmail: optionalNullableString(raw.shippingEmail, "shippingEmail") ?? null }
      : {}),
    ...(raw.notes !== undefined ? { notes: optionalNullableString(raw.notes, "notes") ?? null } : {}),
    ...(raw.internalNotes !== undefined
      ? { internalNotes: optionalNullableString(raw.internalNotes, "internalNotes") ?? null }
      : {}),
    lines: raw.lines.map(asLineInput),
    ...(raw.createdBy !== undefined ? { createdBy: optionalNullableString(raw.createdBy, "createdBy") ?? null } : {}),
  };
}

function asUpdateInput(raw: Record<string, unknown>): UpdateOutboundOrderCoreInput {
  const priority = asPriority(raw.priority);
  return {
    id: positiveInt(raw.id, "id"),
    ...(priority !== undefined ? { priority } : {}),
    ...(raw.orderDate !== undefined ? { orderDate: optionalNullableString(raw.orderDate, "orderDate") ?? null } : {}),
    ...(raw.requiredShipDate !== undefined
      ? { requiredShipDate: optionalNullableString(raw.requiredShipDate, "requiredShipDate") ?? null }
      : {}),
    ...(raw.customerCode !== undefined
      ? { customerCode: optionalNullableString(raw.customerCode, "customerCode") ?? null }
      : {}),
    ...(raw.customerName !== undefined
      ? { customerName: optionalNullableString(raw.customerName, "customerName") ?? null }
      : {}),
    ...(raw.shippingName !== undefined
      ? { shippingName: optionalNullableString(raw.shippingName, "shippingName") ?? null }
      : {}),
    ...(raw.shippingAddress1 !== undefined
      ? { shippingAddress1: optionalNullableString(raw.shippingAddress1, "shippingAddress1") ?? null }
      : {}),
    ...(raw.shippingAddress2 !== undefined
      ? { shippingAddress2: optionalNullableString(raw.shippingAddress2, "shippingAddress2") ?? null }
      : {}),
    ...(raw.shippingCity !== undefined
      ? { shippingCity: optionalNullableString(raw.shippingCity, "shippingCity") ?? null }
      : {}),
    ...(raw.shippingPostcode !== undefined
      ? { shippingPostcode: optionalNullableString(raw.shippingPostcode, "shippingPostcode") ?? null }
      : {}),
    ...(raw.shippingProvince !== undefined
      ? { shippingProvince: optionalNullableString(raw.shippingProvince, "shippingProvince") ?? null }
      : {}),
    ...(raw.shippingCountry !== undefined
      ? { shippingCountry: optionalNullableString(raw.shippingCountry, "shippingCountry") ?? null }
      : {}),
    ...(raw.shippingPhone !== undefined
      ? { shippingPhone: optionalNullableString(raw.shippingPhone, "shippingPhone") ?? null }
      : {}),
    ...(raw.shippingEmail !== undefined
      ? { shippingEmail: optionalNullableString(raw.shippingEmail, "shippingEmail") ?? null }
      : {}),
    ...(raw.notes !== undefined ? { notes: optionalNullableString(raw.notes, "notes") ?? null } : {}),
    ...(raw.internalNotes !== undefined
      ? { internalNotes: optionalNullableString(raw.internalNotes, "internalNotes") ?? null }
      : {}),
    ...(raw.updatedBy !== undefined ? { updatedBy: optionalNullableString(raw.updatedBy, "updatedBy") ?? null } : {}),
  };
}

export function registerOutboundOrderCoreIpcHandlers(): void {
  const channels = [
    IpcChannels.OUTBOUND_CORE_LIST,
    IpcChannels.OUTBOUND_CORE_GET,
    IpcChannels.OUTBOUND_CORE_CREATE_MANUAL,
    IpcChannels.OUTBOUND_CORE_UPDATE,
    IpcChannels.OUTBOUND_CORE_SET_READY,
    IpcChannels.OUTBOUND_CORE_HOLD,
    IpcChannels.OUTBOUND_CORE_RELEASE,
    IpcChannels.OUTBOUND_CORE_CANCEL,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_LIST, (_e, value: unknown) => {
    try {
      const raw = object(value ?? {});
      const pageSize = optionalPositiveInt(raw.pageSize, "pageSize");
      return ipcSuccess(
        coreService().listOrders({
          filter: asFilter(raw),
          cursor: asCursor(raw.cursor),
          ...(pageSize !== undefined ? { pageSize } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_GET, (_e, id: unknown) => {
    try {
      const detail = coreService().getDetail(positiveInt(id, "id"));
      if (!detail) throw new ValidationError("OUTBOUND_ORDER_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_CREATE_MANUAL, (_e, value: unknown) => {
    try {
      return ipcSuccess(coreService().createManual(asCreateManualInput(object(value))));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_UPDATE, (_e, value: unknown) => {
    try {
      return ipcSuccess(coreService().update(asUpdateInput(object(value))));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_SET_READY, (_e, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        coreService().setReady(positiveInt(raw.id, "id"), optionalNullableString(raw.actor, "actor") ?? null),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_HOLD, (_e, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        coreService().hold(
          positiveInt(raw.id, "id"),
          optionalNullableString(raw.actor, "actor") ?? null,
          optionalNullableString(raw.reason, "reason") ?? null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_RELEASE, (_e, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        coreService().release(positiveInt(raw.id, "id"), optionalNullableString(raw.actor, "actor") ?? null),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.OUTBOUND_CORE_CANCEL, (_e, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        coreService().cancel(
          positiveInt(raw.id, "id"),
          optionalNullableString(raw.actor, "actor") ?? null,
          optionalNullableString(raw.reason, "reason") ?? null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
