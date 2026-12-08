/**
 * Stage 19.3 routing IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { RoutingService } from "../../src/services/routing/index.js";
import { assertNotLegacyRoutingBypass } from "../../src/services/routing/legacyRoutingGuard.js";
import type { CommitRouteInput, RouteStrategyCode } from "../../src/services/routing/routingTypes.js";
import { IMPLEMENTED_ROUTE_STRATEGIES } from "../../src/services/routing/routingTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";

function routingService(): RoutingService {
  return new RoutingService(getAppDatabase());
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

function asStrategy(value: unknown): RouteStrategyCode {
  if (typeof value !== "string" || !IMPLEMENTED_ROUTE_STRATEGIES.has(value as RouteStrategyCode)) {
    throw new ValidationError("invalid strategyCode");
  }
  return value as RouteStrategyCode;
}

function optionalPositiveInt(value: unknown, name: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return positiveInt(value, name);
}

export function registerRoutingIpcHandlers(): void {
  ipcMain.handle(IpcChannels.ROUTING_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertNotLegacyRoutingBypass(typeof input.source === "string" ? input.source : "routing_preview");
      const preview = routingService().preview(
        positiveInt(input.orderId, "orderId"),
        asStrategy(input.strategyCode),
        optionalPositiveInt(input.routeProfileId, "routeProfileId"),
        Array.isArray(input.manualStopOrder)
          ? input.manualStopOrder.map((v, i) => positiveInt(v, `manualStopOrder[${i}]`))
          : null,
      );
      return ipcSuccess(preview);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_COMMIT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertNotLegacyRoutingBypass(typeof input.source === "string" ? input.source : "routing_commit");
      const payload: CommitRouteInput = {
        orderId: positiveInt(input.orderId, "orderId"),
        strategyCode: asStrategy(input.strategyCode),
        routeProfileId: optionalPositiveInt(input.routeProfileId, "routeProfileId") ?? null,
        previewToken: typeof input.previewToken === "string" ? input.previewToken : null,
        actor: typeof input.actor === "string" ? input.actor : null,
        manualStopOrder: Array.isArray(input.manualStopOrder)
          ? input.manualStopOrder.map((v, i) => positiveInt(v, `manualStopOrder[${i}]`))
          : null,
      };
      return ipcSuccess(routingService().commit(payload));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_RECALCULATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      return ipcSuccess(
        routingService().recalculate(
          positiveInt(input.orderId, "orderId"),
          typeof input.actor === "string" ? input.actor : null,
          typeof input.reason === "string" ? input.reason : null,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_MANUAL_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      const order = Array.isArray(input.manualStopOrder)
        ? input.manualStopOrder.map((v, i) => positiveInt(v, `manualStopOrder[${i}]`))
        : null;
      if (!order || order.length === 0) throw new ValidationError("manualStopOrder required");
      return ipcSuccess(
        routingService().preview(positiveInt(input.orderId, "orderId"), "MANUAL", null, order),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_MANUAL_COMMIT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      const order = Array.isArray(input.manualStopOrder)
        ? input.manualStopOrder.map((v, i) => positiveInt(v, `manualStopOrder[${i}]`))
        : null;
      if (!order || order.length === 0) throw new ValidationError("manualStopOrder required");
      return ipcSuccess(
        routingService().commit({
          orderId: positiveInt(input.orderId, "orderId"),
          strategyCode: "MANUAL",
          manualStopOrder: order,
          previewToken: typeof input.previewToken === "string" ? input.previewToken : null,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_GET_ORDER_DETAIL, (_e, orderId: unknown) => {
    try {
      return ipcSuccess(routingService().getOrderRouteDetail(positiveInt(orderId, "orderId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_ROUTE_DETAIL, (_e, routeId: unknown) => {
    try {
      return ipcSuccess(routingService().getRouteDetail(positiveInt(routeId, "routeId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_PROFILES_LIST, (_e, warehouseId: unknown) => {
    try {
      const id = positiveInt(warehouseId, "warehouseId");
      const svc = routingService();
      svc.ensureDefaultProfile(id);
      return ipcSuccess(svc.listProfiles(id));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.ROUTING_LOCATION_MAPPING_STATUS, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      const detail = routingService().preview(
        positiveInt(input.orderId, "orderId"),
        "LOCATION_SEQUENCE",
      );
      return ipcSuccess({
        orderId: detail.orderId,
        stops: detail.stops
          .filter((s) => s.stopType === "pick")
          .map((s) => ({
            locationId: s.locationId,
            locationCode: s.locationCode,
            mappingStatus: s.explanation.mappingStatus,
            nodeId: s.nodeId,
          })),
        warnings: detail.warnings,
        conflicts: detail.conflicts,
      });
    } catch (err) {
      return ipcFailure(err);
    }
  });
}
