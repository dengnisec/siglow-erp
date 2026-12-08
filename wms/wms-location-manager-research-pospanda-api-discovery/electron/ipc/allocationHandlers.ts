/**
 * Stage 19.2 allocation/reservation IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { AllocationService } from "../../src/services/allocation/index.js";
import { assertNotLegacyReallocationBypass } from "../../src/services/reallocation/legacyReallocationGuard.js";
import type {
  AllocationStrategyCode,
  CommitAllocationInput,
  ManualAllocationOverride,
  ReallocateInput,
  ReleaseAllocationInput,
} from "../../src/services/allocation/allocationTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";

const STRATEGIES: ReadonlySet<string> = new Set([
  "FIFO",
  "FEFO",
  "MIN_SPLIT",
  "LOCATION_PRIORITY",
  "MANUAL",
  "COMPOSITE",
]);

function allocationService(): AllocationService {
  return new AllocationService(getAppDatabase());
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

function optionalNullableString(value: unknown, name: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value !== null && typeof value !== "string") throw new ValidationError(`${name} must be a string`);
  return value;
}

function asStrategy(value: unknown): AllocationStrategyCode {
  if (typeof value !== "string" || !STRATEGIES.has(value)) {
    throw new ValidationError("invalid strategyCode");
  }
  return value as AllocationStrategyCode;
}

function asManualOverrides(raw: unknown): ManualAllocationOverride[] {
  if (!Array.isArray(raw)) throw new ValidationError("manualOverrides must be an array");
  return raw.map((entry) => {
    const o = object(entry);
    return {
      orderLineId: positiveInt(o.orderLineId, "orderLineId"),
      inventoryRelationId: positiveInt(o.inventoryRelationId, "inventoryRelationId"),
      quantity: positiveInt(o.quantity, "quantity"),
    };
  });
}

function asCommitInput(raw: Record<string, unknown>): CommitAllocationInput {
  const input: CommitAllocationInput = {
    orderId: positiveInt(raw.orderId, "orderId"),
    strategyCode: asStrategy(raw.strategyCode),
    allowPartial: raw.allowPartial === true,
  };
  if (raw.expectedOrderUpdatedAt !== undefined) {
    input.expectedOrderUpdatedAt = optionalNullableString(raw.expectedOrderUpdatedAt, "expectedOrderUpdatedAt") ?? null;
  }
  if (raw.manualOverrides !== undefined) {
    input.manualOverrides = asManualOverrides(raw.manualOverrides);
  }
  if (raw.actor !== undefined) {
    input.actor = optionalNullableString(raw.actor, "actor") ?? null;
  }
  return input;
}

function asReleaseInput(raw: Record<string, unknown>): ReleaseAllocationInput {
  return {
    orderId: positiveInt(raw.orderId, "orderId"),
    ...(raw.orderLineId !== undefined && raw.orderLineId !== null
      ? { orderLineId: positiveInt(raw.orderLineId, "orderLineId") }
      : {}),
    ...(raw.actor !== undefined ? { actor: optionalNullableString(raw.actor, "actor") ?? null } : {}),
    ...(raw.reason !== undefined ? { reason: optionalNullableString(raw.reason, "reason") ?? null } : {}),
  };
}

function asReallocateInput(raw: Record<string, unknown>): ReallocateInput {
  const input: ReallocateInput = {
    orderId: positiveInt(raw.orderId, "orderId"),
    strategyCode: asStrategy(raw.strategyCode),
    allowPartial: raw.allowPartial === true,
  };
  if (raw.expectedOrderUpdatedAt !== undefined) {
    input.expectedOrderUpdatedAt = optionalNullableString(raw.expectedOrderUpdatedAt, "expectedOrderUpdatedAt") ?? null;
  }
  if (raw.manualOverrides !== undefined) {
    input.manualOverrides = asManualOverrides(raw.manualOverrides);
  }
  if (raw.actor !== undefined) {
    input.actor = optionalNullableString(raw.actor, "actor") ?? null;
  }
  if (raw.reason !== undefined) {
    input.reason = optionalNullableString(raw.reason, "reason") ?? null;
  }
  return input;
}

export function registerAllocationIpcHandlers(): void {
  const channels = [
    IpcChannels.ALLOCATION_PREVIEW,
    IpcChannels.ALLOCATION_COMMIT,
    IpcChannels.ALLOCATION_RELEASE,
    IpcChannels.ALLOCATION_REALLOCATE,
    IpcChannels.ALLOCATION_RECALCULATE,
    IpcChannels.ALLOCATION_GET_DETAIL,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.ALLOCATION_PREVIEW, (_e, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        allocationService().preview(
          positiveInt(raw.orderId, "orderId"),
          asStrategy(raw.strategyCode),
          raw.allowPartial === true,
          raw.manualOverrides !== undefined ? asManualOverrides(raw.manualOverrides) : undefined,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ALLOCATION_COMMIT, (_e, value: unknown) => {
    try {
      return ipcSuccess(allocationService().commit(asCommitInput(object(value))));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ALLOCATION_RELEASE, (_e, value: unknown) => {
    try {
      return ipcSuccess(allocationService().release(asReleaseInput(object(value))));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ALLOCATION_REALLOCATE, (_e, value: unknown) => {
    try {
      const raw = object(value);
      const orderId = positiveInt(raw.orderId, "orderId");
      assertNotLegacyReallocationBypass(
        typeof raw.source === "string" ? raw.source : "allocation_reallocate_order_level",
        getAppDatabase(),
        {
          orderId,
          actor: typeof raw.actor === "string" ? raw.actor : null,
        },
      );
      // Canonical pre-picking path (reallocate is a deprecated alias).
      return ipcSuccess(allocationService().prePickingReallocate(asReallocateInput(raw)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ALLOCATION_RECALCULATE, (_e, value: unknown) => {
    try {
      const raw = object(value);
      return ipcSuccess(
        allocationService().recalculate(
          positiveInt(raw.orderId, "orderId"),
          optionalNullableString(raw.actor, "actor") ?? null,
          optionalNullableString(raw.reason, "reason") ?? null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ALLOCATION_GET_DETAIL, (_e, orderId: unknown) => {
    try {
      return ipcSuccess(allocationService().getOrderAllocationDetail(positiveInt(orderId, "orderId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
