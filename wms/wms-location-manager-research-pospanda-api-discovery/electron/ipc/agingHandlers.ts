/**
 * Stage 20.0 inventory aging IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  ALLOCATION_AGING_GRAIN,
  ALLOCATION_AGING_NOTE,
  InventoryAgingLayerService,
  InventoryAgingMetricsService,
  InventoryAgingRebuildService,
  InventoryAgingReconcileService,
  assertAgingPermission,
} from "../../src/services/aging/index.js";
import type { AgingAnalysisFilter, ExpiryBucketCode } from "../../src/services/aging/agingTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid payload");
  }
  return value as Record<string, unknown>;
}

function roleOf(raw: Record<string, unknown>): string | null {
  return typeof raw.role === "string" ? raw.role : null;
}

function filterOf(raw: Record<string, unknown>): AgingAnalysisFilter {
  const filter: AgingAnalysisFilter = {
    warehouseId: typeof raw.warehouseId === "number" ? raw.warehouseId : null,
    zone: typeof raw.zone === "number" ? raw.zone : null,
    aisle: typeof raw.aisle === "string" ? raw.aisle : null,
    locationId: typeof raw.locationId === "number" ? raw.locationId : null,
    productId: typeof raw.productId === "number" ? raw.productId : null,
    batchNo: typeof raw.batchNo === "string" ? raw.batchNo : null,
    ageBucketCode: typeof raw.ageBucketCode === "string" ? raw.ageBucketCode : null,
    expiryBucketCode:
      typeof raw.expiryBucketCode === "string"
        ? (raw.expiryBucketCode as ExpiryBucketCode)
        : null,
    slowMovingRuleCode:
      typeof raw.slowMovingRuleCode === "string" ? raw.slowMovingRuleCode : null,
    unknownSourceOnly: raw.unknownSourceOnly === true,
    page: typeof raw.page === "number" ? raw.page : 1,
    pageSize: typeof raw.pageSize === "number" ? raw.pageSize : 50,
    asOf: typeof raw.asOf === "string" ? raw.asOf : null,
  };
  if (typeof raw.sourceType === "string") {
    filter.sourceType = raw.sourceType as NonNullable<AgingAnalysisFilter["sourceType"]>;
  } else {
    filter.sourceType = null;
  }
  return filter;
}

export function registerAgingIpcHandlers(): void {
  const channels = [
    IpcChannels.AGING_DASHBOARD,
    IpcChannels.AGING_RELATIONS_PAGE,
    IpcChannels.AGING_LAYERS_PAGE,
    IpcChannels.AGING_BUCKETS_LIST,
    IpcChannels.AGING_RULES_LIST,
    IpcChannels.AGING_REBUILD_START,
    IpcChannels.AGING_REBUILD_RESUME,
    IpcChannels.AGING_REBUILD_GET,
    IpcChannels.AGING_RECONCILE,
    IpcChannels.AGING_ALLOCATION_NOTE,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.AGING_DASHBOARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAgingPermission("aging.view", { role: roleOf(input) });
      return ipcSuccess(new InventoryAgingMetricsService(getAppDatabase()).dashboard(filterOf(input)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_RELATIONS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAgingPermission("aging.view", { role: roleOf(input) });
      return ipcSuccess(
        new InventoryAgingMetricsService(getAppDatabase()).listRelationMetrics(filterOf(input)),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_LAYERS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAgingPermission("aging.view", { role: roleOf(input) });
      const relationId = input.inventoryRelationId;
      if (typeof relationId !== "number" || !Number.isInteger(relationId) || relationId < 1) {
        throw new ValidationError("inventoryRelationId required");
      }
      const layers = new InventoryAgingLayerService(getAppDatabase()).listActiveLayers(relationId);
      return ipcSuccess({ items: layers });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_BUCKETS_LIST, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAgingPermission("aging.view", { role: roleOf(input) });
      return ipcSuccess(new InventoryAgingMetricsService(getAppDatabase()).listBuckets());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_RULES_LIST, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAgingPermission("aging.view", { role: roleOf(input) });
      return ipcSuccess(new InventoryAgingMetricsService(getAppDatabase()).listSlowMovingRules());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_REBUILD_START, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAgingPermission("aging.rebuild", { role: roleOf(input) });
      const mode = input.mode;
      if (mode !== "dry-run" && mode !== "preview" && mode !== "commit") {
        throw new ValidationError("mode must be dry-run|preview|commit");
      }
      const scopeRaw =
        input.scope && typeof input.scope === "object" && !Array.isArray(input.scope)
          ? (input.scope as Record<string, unknown>)
          : {};
      const scope: {
        warehouseId?: number | null;
        productId?: number | null;
        locationId?: number | null;
        inventoryRelationIds?: number[];
      } = {};
      if (typeof scopeRaw.warehouseId === "number") scope.warehouseId = scopeRaw.warehouseId;
      if (typeof scopeRaw.productId === "number") scope.productId = scopeRaw.productId;
      if (typeof scopeRaw.locationId === "number") scope.locationId = scopeRaw.locationId;
      if (Array.isArray(scopeRaw.inventoryRelationIds)) {
        scope.inventoryRelationIds = scopeRaw.inventoryRelationIds.filter(
          (x): x is number => typeof x === "number",
        );
      }
      return ipcSuccess(
        new InventoryAgingRebuildService(getAppDatabase()).start({
          mode,
          actor: typeof input.actor === "string" ? input.actor : null,
          scope,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_REBUILD_RESUME, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAgingPermission("aging.rebuild", { role: roleOf(input) });
      const runId = input.runId;
      if (typeof runId !== "number" || !Number.isInteger(runId) || runId < 1) {
        throw new ValidationError("runId required");
      }
      return ipcSuccess(new InventoryAgingRebuildService(getAppDatabase()).resume(runId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_REBUILD_GET, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAgingPermission("aging.view", { role: roleOf(input) });
      const runId = input.runId;
      if (typeof runId !== "number" || !Number.isInteger(runId) || runId < 1) {
        throw new ValidationError("runId required");
      }
      const run = new InventoryAgingRebuildService(getAppDatabase()).getRun(runId);
      if (!run) throw new ValidationError("aging_rebuild_not_found");
      return ipcSuccess(run);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_RECONCILE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAgingPermission("aging.reconcile", { role: roleOf(input) });
      return ipcSuccess(
        new InventoryAgingReconcileService(getAppDatabase()).reconcile({
          warehouseId: typeof input.warehouseId === "number" ? input.warehouseId : null,
          writeAnomalies: input.writeAnomalies === true,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.AGING_ALLOCATION_NOTE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAgingPermission("aging.view", { role: roleOf(input) });
      return ipcSuccess({
        grain: ALLOCATION_AGING_GRAIN,
        note: ALLOCATION_AGING_NOTE,
        usesTrueAgingLayers: false,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
