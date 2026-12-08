/**
 * Stage 20.4 Warehouse Map Ops + Heatmap IPC.
 * Geometry draft/publish remains on existing wms:floor-map:* channels.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  WarehouseMapOpsService,
  assertWarehouseMapPermission,
  type PeriodCode,
} from "../../src/services/warehouseMapOps/index.js";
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

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return value;
}

export function registerWarehouseMapOpsIpcHandlers(): void {
  const channels = [
    IpcChannels.WAREHOUSE_MAP_WAREHOUSES,
    IpcChannels.WAREHOUSE_MAP_CURRENT,
    IpcChannels.WAREHOUSE_MAP_VERSIONS,
    IpcChannels.WAREHOUSE_MAP_VERSION_DETAIL,
    IpcChannels.WAREHOUSE_MAP_LOCATION_DETAIL,
    IpcChannels.WAREHOUSE_MAP_SEARCH,
    IpcChannels.WAREHOUSE_MAP_HEATMAP_PREVIEW,
    IpcChannels.WAREHOUSE_MAP_HEATMAP_RUN,
    IpcChannels.WAREHOUSE_MAP_HEATMAP_DETAIL,
    IpcChannels.WAREHOUSE_MAP_HEATMAP_HISTORY,
    IpcChannels.WAREHOUSE_MAP_ROUTE_PREVIEW,
    IpcChannels.WAREHOUSE_MAP_EXCEPTIONS,
    IpcChannels.WAREHOUSE_MAP_EXPORT,
    IpcChannels.WAREHOUSE_MAP_ENTITIES,
    IpcChannels.WAREHOUSE_MAP_LEGACY_GUARD,
  ] as const;
  for (const c of channels) ipcMain.removeHandler(c);

  const svc = () => new WarehouseMapOpsService(getAppDatabase());

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_WAREHOUSES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.view", { role: roleOf(input) });
      return ipcSuccess(svc().listWarehouses());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_CURRENT, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.view", { role: roleOf(input) });
      return ipcSuccess(svc().currentMap(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_VERSIONS, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.view", { role: roleOf(input) });
      return ipcSuccess(svc().listVersions(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_VERSION_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      return ipcSuccess({
        current: svc().currentMap(warehouseId),
        versions: svc().listVersions(warehouseId),
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_LOCATION_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWarehouseMapPermission("warehouse-map.view", { role: roleOf(input) });
      // Ignore client-submitted occupancy / aging — Main recomputes.
      return ipcSuccess(svc().locationDetail(positiveInt(input.locationId, "locationId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_SEARCH, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWarehouseMapPermission("warehouse-map.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().searchSku({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          query: String(input.query ?? ""),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_HEATMAP_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWarehouseMapPermission("warehouse-map.heatmap-view", { role: roleOf(input) });
      return ipcSuccess(
        svc().heatmaps.runHeatmap({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          metricType: String(input.metricType ?? "capacity_utilization"),
          periodCode: (typeof input.periodCode === "string" ? input.periodCode : "30d") as PeriodCode,
          actor: typeof input.actor === "string" ? input.actor : null,
          persist: false,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_HEATMAP_RUN, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWarehouseMapPermission("warehouse-map.heatmap-run", { role: roleOf(input) });
      // Reject trusted client metric values
      if (input.cells != null || input.trustedValues != null) {
        throw new ValidationError("renderer_trusted_heatmap_rejected");
      }
      return ipcSuccess(
        svc().heatmaps.runHeatmap({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          metricType: String(input.metricType ?? "capacity_utilization"),
          periodCode: (typeof input.periodCode === "string" ? input.periodCode : "30d") as PeriodCode,
          periodStart: typeof input.periodStart === "string" ? input.periodStart : null,
          periodEnd: typeof input.periodEnd === "string" ? input.periodEnd : null,
          actor: typeof input.actor === "string" ? input.actor : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
          persist: true,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_HEATMAP_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.heatmap-view", { role: roleOf(input) });
      return ipcSuccess(svc().heatmaps.getRun(positiveInt(input.runId, "runId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_HEATMAP_HISTORY, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.heatmap-view", { role: roleOf(input) });
      return ipcSuccess(svc().heatmaps.listRuns(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_ROUTE_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.route-view", { role: roleOf(input) });
      return ipcSuccess(
        svc().routePreview({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          orderId: typeof input.orderId === "number" ? input.orderId : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_EXCEPTIONS, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.exception-view", { role: roleOf(input) });
      return ipcSuccess(svc().listExceptions(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_EXPORT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWarehouseMapPermission("warehouse-map.export", { role: roleOf(input) });
      const format = String(input.format ?? "csv");
      const runId = positiveInt(input.runId, "runId");
      if (format === "tsv" || format === "xlsx") {
        return ipcSuccess(svc().exportHeatmapXlsxLike(runId));
      }
      return ipcSuccess(svc().exportHeatmapCsv(runId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_ENTITIES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertWarehouseMapPermission("warehouse-map.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      const current = svc().currentMap(warehouseId);
      return ipcSuccess({
        warehouseId,
        layoutId: (current.published as { id?: number } | null)?.id ?? null,
        note: "geometry entities via existing floor-map layout; ops overlays via heatmap cells",
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.WAREHOUSE_MAP_LEGACY_GUARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      svc().recordLegacyBypass(
        String(input.source ?? "drag_stock_move"),
        typeof input.warehouseId === "number" ? input.warehouseId : null,
      );
      return ipcSuccess({ ok: true });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
