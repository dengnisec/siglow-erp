/**
 * Stage 20.3 Smart Picking IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  PickingOptimizationService,
  assertSmartPickingPermission,
  assertNotSmartPickingLegacyBypass,
  type AgingMode,
  type FefoNullExpiryMode,
  type RouteMode,
  type UnknownCaseMode,
} from "../../src/services/smartPicking/index.js";
import { AllocationService } from "../../src/services/allocation/AllocationService.js";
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

export function registerSmartPickingIpcHandlers(): void {
  const channels = [
    IpcChannels.SMART_PICKING_DASHBOARD,
    IpcChannels.SMART_PICKING_ORDERS_PAGE,
    IpcChannels.SMART_PICKING_ORDER_DETAIL,
    IpcChannels.SMART_PICKING_PREVIEW,
    IpcChannels.SMART_PICKING_COMMIT,
    IpcChannels.SMART_PICKING_PLANS,
    IpcChannels.SMART_PICKING_PLAN_DETAIL,
    IpcChannels.SMART_PICKING_COMPARE,
    IpcChannels.SMART_PICKING_WAVES_PAGE,
    IpcChannels.SMART_PICKING_WAVE_PREVIEW,
    IpcChannels.SMART_PICKING_WAVE_COMMIT,
    IpcChannels.SMART_PICKING_OPERATOR_LOAD,
    IpcChannels.SMART_PICKING_CONGESTION,
    IpcChannels.SMART_PICKING_SHORT_PICKS,
    IpcChannels.SMART_PICKING_REALLOCATE,
    IpcChannels.SMART_PICKING_POLICIES,
    IpcChannels.SMART_PICKING_POLICY_SAVE,
    IpcChannels.SMART_PICKING_RUNS_PAGE,
    IpcChannels.SMART_PICKING_LEGACY_GUARD,
  ] as const;
  for (const c of channels) ipcMain.removeHandler(c);

  const svc = () => new PickingOptimizationService(getAppDatabase());

  ipcMain.handle(IpcChannels.SMART_PICKING_DASHBOARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess(svc().dashboard(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_ORDERS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().listOrdersPage({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          page: typeof input.page === "number" ? input.page : 1,
          pageSize: typeof input.pageSize === "number" ? input.pageSize : 50,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_ORDER_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      const orderId = positiveInt(input.orderId, "orderId");
      const runs = svc()
        .listRuns(positiveInt(input.warehouseId ?? 1, "warehouseId"), 20)
        .filter((r) => Number(r.order_id) === orderId);
      return ipcSuccess({ orderId, runs });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertSmartPickingPermission("smart-picking.preview", { role: roleOf(input) });
      // Ignore client-submitted scores / availability — Main recomputes.
      return ipcSuccess(
        svc().previewOrder({
          orderId: positiveInt(input.orderId, "orderId"),
          policyId: typeof input.policyId === "number" ? input.policyId : null,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_COMMIT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertSmartPickingPermission("smart-picking.commit", { role: roleOf(input) });
      return ipcSuccess(
        svc().commitOrder({
          orderId: positiveInt(input.orderId, "orderId"),
          runId: typeof input.runId === "number" ? input.runId : null,
          planCandidateId: typeof input.planCandidateId === "number" ? input.planCandidateId : null,
          policyId: typeof input.policyId === "number" ? input.policyId : null,
          actor: typeof input.actor === "string" ? input.actor : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
          overrideReason: typeof input.overrideReason === "string" ? input.overrideReason : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_PLANS, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      const run = svc().getRun(positiveInt(input.runId, "runId"));
      return ipcSuccess(run.plans);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_PLAN_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess(svc().getRun(positiveInt(input.runId, "runId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_COMPARE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertSmartPickingPermission("smart-picking.preview", { role: roleOf(input) });
      return ipcSuccess(
        svc().compareStrategies({
          orderId: positiveInt(input.orderId, "orderId"),
          policyId: typeof input.policyId === "number" ? input.policyId : null,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_WAVES_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess({ items: [], total: 0, note: "wave optimize uses existing wave APIs + order preview" });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_WAVE_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.wave-optimize", { role: roleOf(input) });
      const orderIds = Array.isArray(input.orderIds)
        ? input.orderIds.filter((x): x is number => typeof x === "number")
        : [];
      const runs = orderIds.map((orderId) =>
        svc().previewOrder({
          orderId,
          policyId: typeof input.policyId === "number" ? input.policyId : null,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
      return ipcSuccess({ runs });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_WAVE_COMMIT, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.wave-optimize", { role: roleOf(input) });
      const orderIds = Array.isArray(input.orderIds)
        ? input.orderIds.filter((x): x is number => typeof x === "number")
        : [];
      const runs = orderIds.map((orderId) =>
        svc().commitOrder({
          orderId,
          actor: typeof input.actor === "string" ? input.actor : null,
          clientEventId:
            typeof input.clientEventId === "string"
              ? `${input.clientEventId}:${orderId}`
              : null,
        }),
      );
      return ipcSuccess({ runs });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_OPERATOR_LOAD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess(svc().operatorLoad(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_CONGESTION, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess(svc().congestion(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_SHORT_PICKS, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess({ items: [], note: "short pick recovery reuses AllocationService.reallocate" });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_REALLOCATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertSmartPickingPermission("smart-picking.reallocate", { role: roleOf(input) });
      const alloc = new AllocationService(getAppDatabase());
      alloc.release({
        orderId: positiveInt(input.orderId, "orderId"),
        actor: typeof input.actor === "string" ? input.actor : null,
        reason: "smart_picking_reallocate",
      });
      return ipcSuccess(
        svc().commitOrder({
          orderId: positiveInt(input.orderId, "orderId"),
          actor: typeof input.actor === "string" ? input.actor : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_POLICIES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.policy-view", { role: roleOf(input) });
      return ipcSuccess(svc().listPolicies(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_POLICY_SAVE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertSmartPickingPermission("smart-picking.policy-manage", { role: roleOf(input) });
      return ipcSuccess(
        svc().savePolicy({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ...(typeof input.policyCode === "string" ? { policyCode: input.policyCode } : {}),
          ...(typeof input.primaryAgingMode === "string"
            ? { primaryAgingMode: input.primaryAgingMode as AgingMode }
            : {}),
          ...(typeof input.fullCaseFirst === "boolean" ? { fullCaseFirst: input.fullCaseFirst } : {}),
          ...(typeof input.topN === "number" ? { topN: input.topN } : {}),
          ...(typeof input.fefoNullExpiryMode === "string"
            ? { fefoNullExpiryMode: input.fefoNullExpiryMode as FefoNullExpiryMode }
            : {}),
          ...(typeof input.unknownCaseMode === "string"
            ? { unknownCaseMode: input.unknownCaseMode as UnknownCaseMode }
            : {}),
          ...(typeof input.routeMode === "string" ? { routeMode: input.routeMode as RouteMode } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_RUNS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertSmartPickingPermission("smart-picking.view", { role: roleOf(input) });
      return ipcSuccess(svc().listRuns(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.SMART_PICKING_LEGACY_GUARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertNotSmartPickingLegacyBypass(String(input.source ?? "direct_relation_allocate"), getAppDatabase(), {
        actor: typeof input.actor === "string" ? input.actor : null,
        orderId: typeof input.orderId === "number" ? input.orderId : null,
      });
      return ipcSuccess({ ok: true });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
