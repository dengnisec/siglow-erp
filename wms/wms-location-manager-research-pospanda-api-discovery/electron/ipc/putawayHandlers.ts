/**
 * Stage 20.2 Smart Putaway IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  PutawayExecutionService,
  PutawayPdaService,
  PutawayRecommendationService,
  PutawayTaskService,
  assertPutawayPermission,
  type PutawayOverrideReason,
  type PutawaySourceType,
  type PutawayTaskStatus,
  type UnknownDataStrategy,
} from "../../src/services/putaway/index.js";
import { getAppDatabase } from "../db/lifecycle.js";
import {
  getMobileHttpServer,
  MobileSettingsService,
} from "../../src/services/mobile/index.js";
import QRCode from "qrcode";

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

export function registerPutawayIpcHandlers(): void {
  const channels = [
    IpcChannels.PUTAWAY_TASKS_PAGE,
    IpcChannels.PUTAWAY_TASK_DETAIL,
    IpcChannels.PUTAWAY_RECOMMEND_PREVIEW,
    IpcChannels.PUTAWAY_BATCH_RECOMMEND_PREVIEW,
    IpcChannels.PUTAWAY_RECOMMENDATION_DETAIL,
    IpcChannels.PUTAWAY_CANDIDATES,
    IpcChannels.PUTAWAY_TASK_START,
    IpcChannels.PUTAWAY_SCAN_SOURCE,
    IpcChannels.PUTAWAY_SCAN_PRODUCT,
    IpcChannels.PUTAWAY_SCAN_BATCH,
    IpcChannels.PUTAWAY_SCAN_TARGET,
    IpcChannels.PUTAWAY_EXECUTE,
    IpcChannels.PUTAWAY_OVERRIDE,
    IpcChannels.PUTAWAY_TASK_COMPLETE,
    IpcChannels.PUTAWAY_POLICIES,
    IpcChannels.PUTAWAY_POLICY_SAVE,
    IpcChannels.PUTAWAY_EVENTS_PAGE,
    IpcChannels.PUTAWAY_TASK_CREATE,
    IpcChannels.PUTAWAY_LEGACY_GUARD,
    IpcChannels.PUTAWAY_PDA_PUBLISH,
    IpcChannels.PUTAWAY_PDA_LOOKUP,
  ] as const;
  for (const c of channels) ipcMain.removeHandler(c);

  const tasks = () => new PutawayTaskService(getAppDatabase());
  const recommend = () => new PutawayRecommendationService(getAppDatabase());
  const execute = () => new PutawayExecutionService(getAppDatabase());
  const pda = () => new PutawayPdaService(getAppDatabase());

  ipcMain.handle(IpcChannels.PUTAWAY_TASKS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.view", { role: roleOf(input) });
      return ipcSuccess(
        tasks().listTasks({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          status: (input.status as PutawayTaskStatus | PutawayTaskStatus[] | null) ?? null,
          page: typeof input.page === "number" ? input.page : 1,
          pageSize: typeof input.pageSize === "number" ? input.pageSize : 50,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_TASK_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.view", { role: roleOf(input) });
      const taskId = positiveInt(input.taskId, "taskId");
      const svc = tasks();
      return ipcSuccess({
        task: svc.getTask(taskId),
        items: svc.listTaskItems(taskId),
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_TASK_CREATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertPutawayPermission("putaway.task-create", { role: roleOf(input) });
      return ipcSuccess(
        tasks().createTask({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          sourceType: input.sourceType as PutawaySourceType,
          sourceId: typeof input.sourceId === "string" ? input.sourceId : null,
          sourceLineId: typeof input.sourceLineId === "string" ? input.sourceLineId : null,
          inventoryRelationId:
            typeof input.inventoryRelationId === "number" ? input.inventoryRelationId : null,
          productId: positiveInt(input.productId, "productId"),
          batchNo: typeof input.batchNo === "string" ? input.batchNo : null,
          expiryDate: typeof input.expiryDate === "string" ? input.expiryDate : null,
          quantityToPutaway: positiveInt(input.quantityToPutaway, "quantityToPutaway"),
          currentLocationId: positiveInt(input.currentLocationId, "currentLocationId"),
          priority: typeof input.priority === "number" ? input.priority : 0,
          createdBy: typeof input.createdBy === "string" ? input.createdBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_RECOMMEND_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertPutawayPermission("putaway.recommend", { role: roleOf(input) });
      // Ignore any client-submitted scores / capacity — Main recomputes.
      return ipcSuccess(
        recommend().recommendPreview({
          taskId: positiveInt(input.taskId, "taskId"),
          quantity: typeof input.quantity === "number" ? input.quantity : null,
          policyId: typeof input.policyId === "number" ? input.policyId : null,
          actor: typeof input.actor === "string" ? input.actor : null,
          topN: typeof input.topN === "number" ? input.topN : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_BATCH_RECOMMEND_PREVIEW, (e, raw: unknown) => {
    try {
      const input = object(raw);
      assertPutawayPermission("putaway.batch-recommend", { role: roleOf(input) });
      const taskIds = Array.isArray(input.taskIds)
        ? input.taskIds.filter((x): x is number => typeof x === "number")
        : [];
      const payload = {
        warehouseId: positiveInt(input.warehouseId, "warehouseId"),
        taskIds,
        policyId: typeof input.policyId === "number" ? input.policyId : null,
        actor: typeof input.actor === "string" ? input.actor : null,
      };
      const total = taskIds.length;
      e.sender.send(IpcChannels.PUTAWAY_BATCH_RECOMMEND_PROGRESS, { done: 0, total });
      setTimeout(() => {
        void (async () => {
          try {
            const result = await recommend().batchRecommendPreview({
              ...payload,
              onProgress: (done, nextTotal) => {
                e.sender.send(IpcChannels.PUTAWAY_BATCH_RECOMMEND_PROGRESS, {
                  done,
                  total: nextTotal,
                });
              },
            });
            e.sender.send(IpcChannels.PUTAWAY_BATCH_RECOMMEND_DONE, ipcSuccess(result));
          } catch (error) {
            e.sender.send(IpcChannels.PUTAWAY_BATCH_RECOMMEND_DONE, ipcFailure(error));
          }
        })();
      }, 0);
      return ipcSuccess({ accepted: true, total });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_RECOMMENDATION_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.view", { role: roleOf(input) });
      return ipcSuccess(recommend().getRun(positiveInt(input.runId, "runId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_CANDIDATES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.view", { role: roleOf(input) });
      const run = recommend().getRun(positiveInt(input.runId, "runId"));
      return ipcSuccess(run.candidates ?? []);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  const scanHandler =
    (eventType: "task_start" | "scan_source" | "scan_product" | "scan_batch" | "scan_target") =>
    (_e: Electron.IpcMainInvokeEvent, raw: unknown) => {
      try {
        const input = object(raw);
        assertPutawayPermission("putaway.execute", { role: roleOf(input) });
        return ipcSuccess(
          execute().recordScanEvent({
            taskId: positiveInt(input.taskId, "taskId"),
            eventType,
            deviceId: String(input.deviceId ?? ""),
            clientEventId: String(input.clientEventId ?? ""),
            operatorId: typeof input.operatorId === "string" ? input.operatorId : null,
            payload: (input.payload as Record<string, unknown>) ?? {
              locationId: input.locationId,
              productId: input.productId,
              batchNo: input.batchNo,
            },
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    };

  ipcMain.handle(IpcChannels.PUTAWAY_TASK_START, scanHandler("task_start"));
  ipcMain.handle(IpcChannels.PUTAWAY_SCAN_SOURCE, scanHandler("scan_source"));
  ipcMain.handle(IpcChannels.PUTAWAY_SCAN_PRODUCT, scanHandler("scan_product"));
  ipcMain.handle(IpcChannels.PUTAWAY_SCAN_BATCH, scanHandler("scan_batch"));
  ipcMain.handle(IpcChannels.PUTAWAY_SCAN_TARGET, scanHandler("scan_target"));

  ipcMain.handle(IpcChannels.PUTAWAY_EXECUTE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertPutawayPermission("putaway.execute", { role: roleOf(input) });
      return ipcSuccess(
        execute().execute({
          taskId: positiveInt(input.taskId, "taskId"),
          targetLocationId: positiveInt(input.targetLocationId, "targetLocationId"),
          quantity: positiveInt(input.quantity, "quantity"),
          recommendationRunId:
            typeof input.recommendationRunId === "number" ? input.recommendationRunId : null,
          candidateId: typeof input.candidateId === "number" ? input.candidateId : null,
          overrideReasonCode:
            typeof input.overrideReasonCode === "string"
              ? (input.overrideReasonCode as PutawayOverrideReason)
              : null,
          overrideReasonNote:
            typeof input.overrideReasonNote === "string" ? input.overrideReasonNote : null,
          scannedSourceLocationId:
            typeof input.scannedSourceLocationId === "number"
              ? input.scannedSourceLocationId
              : null,
          scannedProductId:
            typeof input.scannedProductId === "number" ? input.scannedProductId : null,
          scannedBatchNo: typeof input.scannedBatchNo === "string" ? input.scannedBatchNo : null,
          deviceId: String(input.deviceId ?? ""),
          clientEventId: String(input.clientEventId ?? ""),
          operatorId: typeof input.operatorId === "string" ? input.operatorId : null,
          operatorName: typeof input.operatorName === "string" ? input.operatorName : null,
          role: roleOf(input),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_OVERRIDE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertPutawayPermission("putaway.override", { role: roleOf(input) });
      return ipcSuccess(
        execute().execute({
          taskId: positiveInt(input.taskId, "taskId"),
          targetLocationId: positiveInt(input.targetLocationId, "targetLocationId"),
          quantity: positiveInt(input.quantity, "quantity"),
          recommendationRunId:
            typeof input.recommendationRunId === "number" ? input.recommendationRunId : null,
          overrideReasonCode:
            typeof input.overrideReasonCode === "string"
              ? (input.overrideReasonCode as PutawayOverrideReason)
              : null,
          overrideReasonNote:
            typeof input.overrideReasonNote === "string" ? input.overrideReasonNote : null,
          deviceId: String(input.deviceId ?? ""),
          clientEventId: String(input.clientEventId ?? ""),
          operatorId: typeof input.operatorId === "string" ? input.operatorId : null,
          role: roleOf(input),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_TASK_COMPLETE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertPutawayPermission("putaway.supervise", { role: roleOf(input) });
      const task = tasks().getTask(positiveInt(input.taskId, "taskId"));
      if (task.remainingQuantity > 0) {
        throw new ValidationError("putaway_quantity_exceeded");
      }
      tasks().updateStatus(task.id, "completed");
      return ipcSuccess(tasks().getTask(task.id));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_POLICIES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.policy-view", { role: roleOf(input) });
      return ipcSuccess(tasks().listPolicies(positiveInt(input.warehouseId, "warehouseId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_POLICY_SAVE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertPutawayPermission("putaway.policy-manage", { role: roleOf(input) });
      return ipcSuccess(
        tasks().savePolicy({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ...(typeof input.policyCode === "string" ? { policyCode: input.policyCode } : {}),
          ...(typeof input.topN === "number" ? { topN: input.topN } : {}),
          ...(typeof input.capacitySafetyMarginPercent === "number"
            ? { capacitySafetyMarginPercent: input.capacitySafetyMarginPercent }
            : {}),
          ...(typeof input.weightSameProduct === "number"
            ? { weightSameProduct: input.weightSameProduct }
            : {}),
          ...(typeof input.weightSameBatch === "number"
            ? { weightSameBatch: input.weightSameBatch }
            : {}),
          ...(typeof input.weightAbcProximity === "number"
            ? { weightAbcProximity: input.weightAbcProximity }
            : {}),
          ...(typeof input.weightPickingDistance === "number"
            ? { weightPickingDistance: input.weightPickingDistance }
            : {}),
          ...(typeof input.weightCapacityFit === "number"
            ? { weightCapacityFit: input.weightCapacityFit }
            : {}),
          ...(typeof input.unknownDimensionStrategy === "string"
            ? {
                unknownDimensionStrategy:
                  input.unknownDimensionStrategy as UnknownDataStrategy,
              }
            : {}),
          ...(typeof input.unknownWeightStrategy === "string"
            ? {
                unknownWeightStrategy: input.unknownWeightStrategy as UnknownDataStrategy,
              }
            : {}),
          ...(typeof input.allowMixedSku === "boolean"
            ? { allowMixedSku: input.allowMixedSku }
            : {}),
          ...(typeof input.allowMixedBatch === "boolean"
            ? { allowMixedBatch: input.allowMixedBatch }
            : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_EVENTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.view", { role: roleOf(input) });
      const wh = positiveInt(input.warehouseId, "warehouseId");
      const svc = tasks();
      return ipcSuccess({
        events: svc.listEvents(wh),
        overrides: svc.listOverrides(wh),
        exceptions: svc.listExceptions(wh),
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_PDA_PUBLISH, async (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      const actor = typeof input.actor === "string" ? input.actor : "desktop";
      const rawItems = Array.isArray(input.items) ? input.items : [];
      const items = rawItems.map((row) => {
        const o = object(row);
        const quantity = typeof o.quantity === "number" ? { quantity: o.quantity } : {};
        return {
          taskId: positiveInt(o.taskId, "taskId"),
          locationId: positiveInt(o.locationId, "locationId"),
          ...quantity,
          runId: typeof o.runId === "number" ? o.runId : null,
        };
      });
      const published =
        items.length > 0
          ? pda().publish({ warehouseId, items, actor })
          : pda().publishFromOpenRecommendations(warehouseId, actor);

      const db = getAppDatabase();
      const settingsSvc = new MobileSettingsService(db);
      let settings = settingsSvc.load();
      if (!settings.enabled || settings.listenHost !== "0.0.0.0") {
        await getMobileHttpServer(db).applySettings({
          ...settings,
          enabled: true,
          listenHost: "0.0.0.0",
        });
        settings = settingsSvc.load();
      } else {
        await getMobileHttpServer(db).startIfEnabled();
      }
      const status = getMobileHttpServer(db).getStatus();
      const base =
        status.serverUrls.find((u) => !u.includes("127.0.0.1")) ??
        status.serverUrls[0] ??
        `http://127.0.0.1:${status.port}`;
      const pdaUrl = new URL("/pda/putaway", `${base}/`);
      pdaUrl.searchParams.set("warehouseId", String(warehouseId));
      if (settings.requireToken && settings.apiToken.trim()) {
        pdaUrl.searchParams.set("token", settings.apiToken.trim());
      }
      const url = pdaUrl.toString();
      const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 240 });
      return ipcSuccess({
        count: published.count,
        pdaUrl: url,
        qrDataUrl,
        running: status.running,
        listenHost: status.listenHost,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_PDA_LOOKUP, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertPutawayPermission("putaway.view", { role: roleOf(input) });
      const q = String(input.q ?? input.scan ?? "");
      const warehouseId =
        typeof input.warehouseId === "number" ? input.warehouseId : null;
      return ipcSuccess(pda().lookup(q, warehouseId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PUTAWAY_LEGACY_GUARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      execute().rejectLegacyBypass({
        source: String(input.source ?? "legacy_putaway"),
        actor: typeof input.actor === "string" ? input.actor : null,
        warehouseId: typeof input.warehouseId === "number" ? input.warehouseId : null,
        productId: typeof input.productId === "number" ? input.productId : null,
        locationId: typeof input.locationId === "number" ? input.locationId : null,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
