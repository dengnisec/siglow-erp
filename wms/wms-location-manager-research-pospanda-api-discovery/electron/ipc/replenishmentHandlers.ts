/**
 * Stage 20.6 Replenishment IPC handlers.
 * Renderer must not submit trusted need / candidates / capacity / priority.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  ReplenishmentService,
  assertReplenishmentPermission,
  assertNotReplenishmentLegacyBypass,
} from "../../src/services/replenishment/index.js";
import { WarehouseHeatmapService } from "../../src/services/warehouseMapOps/WarehouseHeatmapService.js";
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

function nonNegInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new ValidationError(`${name} must be a non-negative integer`);
  }
  return value;
}

function svc(): ReplenishmentService {
  return new ReplenishmentService(getAppDatabase());
}

export function registerReplenishmentIpcHandlers(): void {
  const channels = [
    IpcChannels.REPLENISHMENT_DASHBOARD,
    IpcChannels.REPLENISHMENT_SUGGESTIONS_PAGE,
    IpcChannels.REPLENISHMENT_PREVIEW,
    IpcChannels.REPLENISHMENT_COMMIT,
    IpcChannels.REPLENISHMENT_TASKS_PAGE,
    IpcChannels.REPLENISHMENT_TASK_DETAIL,
    IpcChannels.REPLENISHMENT_TASK_ASSIGN,
    IpcChannels.REPLENISHMENT_TASK_START,
    IpcChannels.REPLENISHMENT_SCAN_SOURCE,
    IpcChannels.REPLENISHMENT_SCAN_PRODUCT,
    IpcChannels.REPLENISHMENT_SCAN_BATCH,
    IpcChannels.REPLENISHMENT_SCAN_TARGET,
    IpcChannels.REPLENISHMENT_EXECUTE,
    IpcChannels.REPLENISHMENT_TASK_CANCEL,
    IpcChannels.REPLENISHMENT_POLICIES,
    IpcChannels.REPLENISHMENT_POLICY_SAVE,
    IpcChannels.REPLENISHMENT_PROFILES,
    IpcChannels.REPLENISHMENT_PROFILE_SAVE,
    IpcChannels.REPLENISHMENT_METRICS,
    IpcChannels.REPLENISHMENT_HEATMAP,
    IpcChannels.REPLENISHMENT_EVENTS_PAGE,
    IpcChannels.REPLENISHMENT_RUNS_PAGE,
    IpcChannels.REPLENISHMENT_WAVE_CHECK,
    IpcChannels.REPLENISHMENT_COMPARE_PICK,
    IpcChannels.REPLENISHMENT_LEGACY_GUARD,
  ] as const;
  for (const c of channels) ipcMain.removeHandler(c);

  ipcMain.handle(IpcChannels.REPLENISHMENT_DASHBOARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().metrics.dashboard(positiveInt(input.warehouseId, "warehouseId")),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_SUGGESTIONS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      const runId = positiveInt(input.runId, "runId");
      return ipcSuccess(svc().planning.listSuggestionsForRun(runId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.preview", { role: roleOf(input) });
      // Ignore any client-supplied need/gap/candidates
      return ipcSuccess(
        svc().planning.preview({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          triggerType:
            typeof input.triggerType === "string"
              ? (input.triggerType as never)
              : undefined,
          productId:
            typeof input.productId === "number"
              ? positiveInt(input.productId, "productId")
              : undefined,
          profileId:
            typeof input.profileId === "number"
              ? positiveInt(input.profileId, "profileId")
              : undefined,
          zone: typeof input.zone === "number" ? input.zone : undefined,
          createdBy: typeof input.createdBy === "string" ? input.createdBy : null,
          clientEventId:
            typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_COMMIT, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.commit", { role: roleOf(input) });
      return ipcSuccess(
        svc().planning.commit({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ...(typeof input.runId === "number"
            ? { runId: positiveInt(input.runId, "runId") }
            : {}),
          ...(typeof input.triggerType === "string"
            ? { triggerType: input.triggerType as never }
            : {}),
          ...(typeof input.productId === "number"
            ? { productId: positiveInt(input.productId, "productId") }
            : {}),
          ...(typeof input.profileId === "number"
            ? { profileId: positiveInt(input.profileId, "profileId") }
            : {}),
          ...(Array.isArray(input.suggestionIds)
            ? { suggestionIds: input.suggestionIds as number[] }
            : {}),
          createdBy: typeof input.createdBy === "string" ? input.createdBy : null,
          clientEventId:
            typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_TASKS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().tasks.listTasks(
          positiveInt(input.warehouseId, "warehouseId"),
          typeof input.page === "number" ? input.page : 1,
          typeof input.pageSize === "number" ? input.pageSize : 50,
          typeof input.status === "string" ? input.status : null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_TASK_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      return ipcSuccess(svc().tasks.getTaskDetail(positiveInt(input.taskId, "taskId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_TASK_ASSIGN, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.assign", { role: roleOf(input) });
      if (typeof input.assignedTo !== "string" || !input.assignedTo.trim()) {
        throw new ValidationError("assignedTo required");
      }
      return ipcSuccess(
        svc().tasks.assign(
          positiveInt(input.taskId, "taskId"),
          input.assignedTo.trim(),
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_TASK_START, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.execute", { role: roleOf(input) });
      return ipcSuccess(
        svc().tasks.start(
          positiveInt(input.taskId, "taskId"),
          typeof input.operatorId === "string" ? input.operatorId : null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  const scan =
    (eventType: "scan_source" | "scan_product" | "scan_batch" | "scan_target") =>
    (_e: unknown, raw: unknown) => {
      try {
        const input = object(raw ?? {});
        assertReplenishmentPermission("replenishment.execute", {
          role: roleOf(input),
        });
        return ipcSuccess(
          svc().execution.recordScan({
            taskId: positiveInt(input.taskId, "taskId"),
            eventType,
            deviceId: String(input.deviceId ?? ""),
            clientEventId: String(input.clientEventId ?? ""),
            operatorId:
              typeof input.operatorId === "string" ? input.operatorId : null,
            payload: object(input.payload ?? {}),
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    };

  ipcMain.handle(IpcChannels.REPLENISHMENT_SCAN_SOURCE, scan("scan_source"));
  ipcMain.handle(IpcChannels.REPLENISHMENT_SCAN_PRODUCT, scan("scan_product"));
  ipcMain.handle(IpcChannels.REPLENISHMENT_SCAN_BATCH, scan("scan_batch"));
  ipcMain.handle(IpcChannels.REPLENISHMENT_SCAN_TARGET, scan("scan_target"));

  ipcMain.handle(IpcChannels.REPLENISHMENT_EXECUTE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.execute", { role: roleOf(input) });
      // quantity is operator-entered physical count — Main revalidates against holds/remaining
      return ipcSuccess(
        svc().execution.execute({
          taskId: positiveInt(input.taskId, "taskId"),
          sourceLocationId: positiveInt(input.sourceLocationId, "sourceLocationId"),
          quantity: positiveInt(input.quantity, "quantity"),
          batchNo:
            input.batchNo == null || input.batchNo === ""
              ? null
              : String(input.batchNo),
          agingLayerId:
            typeof input.agingLayerId === "number" ? input.agingLayerId : null,
          deviceId: String(input.deviceId ?? ""),
          clientEventId: String(input.clientEventId ?? ""),
          operatorId:
            typeof input.operatorId === "string" ? input.operatorId : null,
          operatorName:
            typeof input.operatorName === "string" ? input.operatorName : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_TASK_CANCEL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.cancel", { role: roleOf(input) });
      return ipcSuccess(
        svc().tasks.cancel(
          positiveInt(input.taskId, "taskId"),
          typeof input.reason === "string" ? input.reason : "cancelled",
          typeof input.actor === "string" ? input.actor : null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_POLICIES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.policy-view", {
        role: roleOf(input),
      });
      const warehouseId =
        typeof input.warehouseId === "number"
          ? positiveInt(input.warehouseId, "warehouseId")
          : undefined;
      return ipcSuccess(svc().policies.listPolicies(warehouseId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_POLICY_SAVE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.policy-manage", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().policies.savePolicy({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ...(typeof input.name === "string" ? { name: input.name } : {}),
          ...(typeof input.defaultMinimum === "number"
            ? { defaultMinimum: input.defaultMinimum }
            : {}),
          ...(typeof input.defaultMaximum === "number"
            ? { defaultMaximum: input.defaultMaximum }
            : {}),
          ...(typeof input.defaultSafetyStock === "number"
            ? { defaultSafetyStock: input.defaultSafetyStock }
            : {}),
          ...(typeof input.agingStrategy === "string"
            ? { agingStrategy: input.agingStrategy as never }
            : {}),
          ...(typeof input.fullCaseFirst === "boolean"
            ? { fullCaseFirst: input.fullCaseFirst }
            : {}),
          ...(typeof input.allowReserveDirectPick === "boolean"
            ? { allowReserveDirectPick: input.allowReserveDirectPick }
            : {}),
          ...(typeof input.waveShortageStrategy === "string"
            ? { waveShortageStrategy: input.waveShortageStrategy as never }
            : {}),
          ...(typeof input.unknownCapacityStrategy === "string"
            ? { unknownCapacityStrategy: input.unknownCapacityStrategy as never }
            : {}),
          createdBy: typeof input.createdBy === "string" ? input.createdBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_PROFILES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().policies.listProfiles(positiveInt(input.warehouseId, "warehouseId")),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_PROFILE_SAVE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.policy-manage", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().policies.saveProfile({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          productId: positiveInt(input.productId, "productId"),
          locationId: positiveInt(input.locationId, "locationId"),
          isPrimary: Boolean(input.isPrimary),
          minimumQuantity: nonNegInt(input.minimumQuantity, "minimumQuantity"),
          maximumQuantity: nonNegInt(input.maximumQuantity, "maximumQuantity"),
          safetyStockQuantity:
            typeof input.safetyStockQuantity === "number"
              ? nonNegInt(input.safetyStockQuantity, "safetyStockQuantity")
              : 0,
          targetQuantity:
            typeof input.targetQuantity === "number"
              ? input.targetQuantity
              : null,
          caseQuantity:
            typeof input.caseQuantity === "number" ? input.caseQuantity : null,
          priority: typeof input.priority === "number" ? input.priority : 50,
          batchConstraint:
            typeof input.batchConstraint === "string"
              ? input.batchConstraint
              : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_METRICS, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().metrics.computeMetrics(positiveInt(input.warehouseId, "warehouseId")),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_HEATMAP, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      const metric =
        typeof input.metricType === "string"
          ? input.metricType
          : "replenishment_need";
      return ipcSuccess(
        new WarehouseHeatmapService(getAppDatabase()).runHeatmap({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          metricType: metric,
          actor: typeof input.actor === "string" ? input.actor : null,
          clientEventId:
            typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_EVENTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().metrics.listEvents(
          positiveInt(input.warehouseId, "warehouseId"),
          typeof input.page === "number" ? input.page : 1,
          typeof input.pageSize === "number" ? input.pageSize : 50,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_RUNS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().metrics.listRuns(
          positiveInt(input.warehouseId, "warehouseId"),
          typeof input.page === "number" ? input.page : 1,
          typeof input.pageSize === "number" ? input.pageSize : 50,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_WAVE_CHECK, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.preview", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().planning.waveShortageCheck({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          waveId: positiveInt(input.waveId, "waveId"),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_COMPARE_PICK, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertReplenishmentPermission("replenishment.preview", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().planning.compareDirectPickVsReplenish({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          productId: positiveInt(input.productId, "productId"),
          profileId: positiveInt(input.profileId, "profileId"),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.REPLENISHMENT_LEGACY_GUARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertNotReplenishmentLegacyBypass(
        String(input.source ?? "legacy_replenishment"),
        getAppDatabase(),
        {
          actor: typeof input.actor === "string" ? input.actor : null,
          warehouseId:
            typeof input.warehouseId === "number" ? input.warehouseId : null,
          productId: typeof input.productId === "number" ? input.productId : null,
          locationId:
            typeof input.locationId === "number" ? input.locationId : null,
        },
      );
      return ipcSuccess({ ok: true });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
