import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { InventoryService, type CreateCorrectionInput } from "../../src/services/inventory/index.js";
import { getAppDatabase } from "../db/lifecycle.js";

function service(): InventoryService {
  return new InventoryService(getAppDatabase());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid correction payload");
  }
  return value as Record<string, unknown>;
}

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return value;
}

function nullableString(value: unknown, name: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string") return value;
  throw new ValidationError(`${name} must be a string or null`);
}

function asCreateCorrectionInput(raw: Record<string, unknown>): CreateCorrectionInput {
  const originalTransactionId = positiveInt(raw.originalTransactionId, "originalTransactionId");
  if (raw.mode !== "reverse" && raw.mode !== "correction") {
    throw new ValidationError("mode must be 'reverse' or 'correction'");
  }
  if (typeof raw.reasonCode !== "string" || raw.reasonCode.trim() === "") {
    throw new ValidationError("reasonCode is required");
  }
  const requestedDelta =
    raw.requestedDelta === undefined ? undefined : Number(raw.requestedDelta);
  if (requestedDelta !== undefined && !Number.isInteger(requestedDelta)) {
    throw new ValidationError("requestedDelta must be an integer");
  }
  return {
    originalTransactionId,
    mode: raw.mode,
    ...(requestedDelta !== undefined ? { requestedDelta } : {}),
    reasonCode: raw.reasonCode,
    remark: nullableString(raw.remark, "remark") ?? null,
    operatorId: nullableString(raw.operatorId, "operatorId") ?? null,
    operatorNameSnapshot: nullableString(raw.operatorNameSnapshot, "operatorNameSnapshot") ?? null,
    deviceRef: nullableString(raw.deviceRef, "deviceRef") ?? null,
  };
}

export function registerInventoryCorrectionIpcHandlers(): void {
  const channels = [
    IpcChannels.INVENTORY_CORRECTION_PREVIEW,
    IpcChannels.INVENTORY_CORRECTION_CREATE,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.INVENTORY_CORRECTION_PREVIEW, (_event, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        service().previewCorrection({
          originalTransactionId: positiveInt(raw.originalTransactionId, "originalTransactionId"),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INVENTORY_CORRECTION_CREATE, (_event, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(service().createCorrection(asCreateCorrectionInput(raw)));
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
