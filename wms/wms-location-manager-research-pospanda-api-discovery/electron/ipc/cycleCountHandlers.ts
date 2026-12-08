/**
 * Stage 20.5 Cycle Counting IPC handlers.
 */
import { dialog, ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  CycleCountExportService,
  CycleCountService,
  assertCycleCountPermission,
} from "../../src/services/cycleCount/index.js";
import { WarehouseHeatmapService } from "../../src/services/warehouseMapOps/WarehouseHeatmapService.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { sanitizeFileName } from "../printing/labelPrintIo.js";
import {
  filterCsv,
  filterExcelWorkbook,
  nativeT,
} from "../nativeUiText.js";
import * as fs from "node:fs";
import * as path from "node:path";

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

function svc(): CycleCountService {
  return new CycleCountService(getAppDatabase());
}

export function registerCycleCountIpcHandlers(): void {
  const channels = [
    IpcChannels.CYCLE_COUNT_DASHBOARD,
    IpcChannels.CYCLE_COUNT_PLANS_PAGE,
    IpcChannels.CYCLE_COUNT_PLAN_PREVIEW,
    IpcChannels.CYCLE_COUNT_PLAN_PUBLISH,
    IpcChannels.CYCLE_COUNT_PLAN_DETAIL,
    IpcChannels.CYCLE_COUNT_TASKS_PAGE,
    IpcChannels.CYCLE_COUNT_TASK_DETAIL,
    IpcChannels.CYCLE_COUNT_TASK_ASSIGN,
    IpcChannels.CYCLE_COUNT_TASK_START,
    IpcChannels.CYCLE_COUNT_SCAN_LOCATION,
    IpcChannels.CYCLE_COUNT_SCAN_PRODUCT,
    IpcChannels.CYCLE_COUNT_SCAN_BATCH,
    IpcChannels.CYCLE_COUNT_COUNT_SUBMIT,
    IpcChannels.CYCLE_COUNT_TASK_COMPLETE,
    IpcChannels.CYCLE_COUNT_RECOUNT_CREATE,
    IpcChannels.CYCLE_COUNT_REVIEW,
    IpcChannels.CYCLE_COUNT_APPROVE,
    IpcChannels.CYCLE_COUNT_REJECT,
    IpcChannels.CYCLE_COUNT_ADJUST,
    IpcChannels.CYCLE_COUNT_METRICS,
    IpcChannels.CYCLE_COUNT_HEATMAP,
    IpcChannels.CYCLE_COUNT_POLICIES,
    IpcChannels.CYCLE_COUNT_POLICY_SAVE,
    IpcChannels.CYCLE_COUNT_EXPORT,
  ] as const;
  for (const c of channels) ipcMain.removeHandler(c);

  ipcMain.handle(IpcChannels.CYCLE_COUNT_DASHBOARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().metrics.dashboard(positiveInt(input.warehouseId, "warehouseId")),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_PLANS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().plans.listPlans(
          positiveInt(input.warehouseId, "warehouseId"),
          typeof input.page === "number" ? input.page : 1,
          typeof input.pageSize === "number" ? input.pageSize : 50,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_PLAN_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.plan-preview", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().plans.preview({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ...(typeof input.policyId === "number" ? { policyId: input.policyId } : {}),
          ...(typeof input.riskThreshold === "number"
            ? { riskThreshold: input.riskThreshold }
            : {}),
          ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
          createdBy:
            typeof input.createdBy === "string" ? input.createdBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_PLAN_PUBLISH, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.plan-publish", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().plans.publish({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ...(typeof input.policyId === "number" ? { policyId: input.policyId } : {}),
          ...(typeof input.riskThreshold === "number"
            ? { riskThreshold: input.riskThreshold }
            : {}),
          ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
          splitBy:
            input.splitBy === "zone" ||
            input.splitBy === "sku_count" ||
            input.splitBy === "location_count" ||
            input.splitBy === "aisle"
              ? input.splitBy
              : "aisle",
          createdBy:
            typeof input.createdBy === "string" ? input.createdBy : null,
          clientEventId:
            typeof input.clientEventId === "string"
              ? input.clientEventId
              : null,
          ...(typeof input.isBlind === "boolean" ? { isBlind: input.isBlind } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_PLAN_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.view", { role: roleOf(input) });
      const planId = positiveInt(input.planId, "planId");
      const plan = svc().plans.getPlan(planId);
      if (!plan) throw new ValidationError("PLAN_NOT_FOUND");
      return ipcSuccess({
        plan,
        tasks: svc().plans.listTasks(planId),
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_TASKS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().tasks.listTasksPage({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ...(typeof input.status === "string" ? { status: input.status } : {}),
          page: typeof input.page === "number" ? input.page : 1,
          pageSize: typeof input.pageSize === "number" ? input.pageSize : 50,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_TASK_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().tasks.taskDetail(
          positiveInt(input.taskId, "taskId"),
          roleOf(input),
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_TASK_ASSIGN, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.supervise", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().tasks.assign({
          taskId: positiveInt(input.taskId, "taskId"),
          operatorId: String(input.operatorId ?? ""),
          deviceId: typeof input.deviceId === "string" ? input.deviceId : null,
          assignedBy:
            typeof input.assignedBy === "string" ? input.assignedBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_TASK_START, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.execute", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().tasks.start({
          taskId: positiveInt(input.taskId, "taskId"),
          operatorId:
            typeof input.operatorId === "string" ? input.operatorId : null,
          deviceId: typeof input.deviceId === "string" ? input.deviceId : null,
          clientEventId:
            typeof input.clientEventId === "string"
              ? input.clientEventId
              : null,
          role: roleOf(input),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_SCAN_LOCATION, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.execute", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().tasks.scanLocation({
          taskId: positiveInt(input.taskId, "taskId"),
          locationCode: String(input.locationCode ?? ""),
          role: roleOf(input),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_SCAN_PRODUCT, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.execute", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().tasks.scanProduct({
          taskId: positiveInt(input.taskId, "taskId"),
          barcodeOrRef: String(input.barcodeOrRef ?? ""),
          ...(typeof input.locationId === "number"
            ? { locationId: input.locationId }
            : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_SCAN_BATCH, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.execute", {
        role: roleOf(input),
      });
      // Batch validation happens on count-submit against task item
      return ipcSuccess({
        batchNo: typeof input.batchNo === "string" ? input.batchNo : null,
        ok: true,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_COUNT_SUBMIT, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.execute", {
        role: roleOf(input),
      });
      // Renderer must NOT submit trusted difference / snapshot — Main ignores them
      return ipcSuccess(
        svc().tasks.countSubmit({
          taskId: positiveInt(input.taskId, "taskId"),
          taskItemId: positiveInt(input.taskItemId, "taskItemId"),
          countedQuantity: nonNegInt(input.countedQuantity, "countedQuantity"),
          batchNo: typeof input.batchNo === "string" ? input.batchNo : null,
          operatorId:
            typeof input.operatorId === "string" ? input.operatorId : null,
          deviceId: typeof input.deviceId === "string" ? input.deviceId : null,
          clientEventId:
            typeof input.clientEventId === "string"
              ? input.clientEventId
              : null,
          role: roleOf(input),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_TASK_COMPLETE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.execute", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().tasks.completeTask({
          taskId: positiveInt(input.taskId, "taskId"),
          operatorId:
            typeof input.operatorId === "string" ? input.operatorId : null,
          clientEventId:
            typeof input.clientEventId === "string"
              ? input.clientEventId
              : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_RECOUNT_CREATE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.recount", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().tasks.createRecount({
          taskId: positiveInt(input.taskId, "taskId"),
          ...(Array.isArray(input.taskItemIds)
            ? { taskItemIds: input.taskItemIds as number[] }
            : {}),
          assignedOperatorId:
            typeof input.assignedOperatorId === "string"
              ? input.assignedOperatorId
              : null,
          createdBy:
            typeof input.createdBy === "string" ? input.createdBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_REVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.review", { role: roleOf(input) });
      return ipcSuccess(
        svc().approvals.review({
          taskId: positiveInt(input.taskId, "taskId"),
          taskItemId: positiveInt(input.taskItemId, "taskItemId"),
          action:
            input.action === "recount_required" || input.action === "reject"
              ? input.action
              : "ok",
          reviewedBy: String(input.reviewedBy ?? "supervisor"),
          remark: typeof input.remark === "string" ? input.remark : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_APPROVE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.approve", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().approvals.approve({
          taskId: positiveInt(input.taskId, "taskId"),
          taskItemId: positiveInt(input.taskItemId, "taskItemId"),
          useRecount: input.useRecount === true,
          approverId: String(input.approverId ?? "supervisor"),
          reason: typeof input.reason === "string" ? input.reason : null,
          clientEventId:
            typeof input.clientEventId === "string"
              ? input.clientEventId
              : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_REJECT, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.approve", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().approvals.reject({
          taskId: positiveInt(input.taskId, "taskId"),
          taskItemId: positiveInt(input.taskItemId, "taskItemId"),
          approverId: String(input.approverId ?? "supervisor"),
          reason: typeof input.reason === "string" ? input.reason : null,
          clientEventId:
            typeof input.clientEventId === "string"
              ? input.clientEventId
              : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_ADJUST, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.adjust", { role: roleOf(input) });
      return ipcSuccess(
        svc().approvals.adjust({
          taskId: positiveInt(input.taskId, "taskId"),
          ...(Array.isArray(input.taskItemIds)
            ? { taskItemIds: input.taskItemIds as number[] }
            : {}),
          operatorId: String(input.operatorId ?? "supervisor"),
          clientEventId:
            typeof input.clientEventId === "string"
              ? input.clientEventId
              : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_METRICS, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().metrics.compute({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          planId: typeof input.planId === "number" ? input.planId : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_HEATMAP, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.view", { role: roleOf(input) });
      const heatmaps = new WarehouseHeatmapService(getAppDatabase());
      const periodCode =
        input.periodCode === "7d" ||
        input.periodCode === "30d" ||
        input.periodCode === "90d" ||
        input.periodCode === "365d" ||
        input.periodCode === "custom"
          ? input.periodCode
          : "30d";
      return ipcSuccess(
        heatmaps.runHeatmap({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          metricType: "count_variance",
          periodCode,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_POLICIES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.policy-view", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().policies.list(
          typeof input.warehouseId === "number" ? input.warehouseId : null,
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_POLICY_SAVE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.policy-manage", {
        role: roleOf(input),
      });
      return ipcSuccess(
        svc().policies.save({
          ...(typeof input.id === "number" ? { id: input.id } : {}),
          warehouseId:
            typeof input.warehouseId === "number" ? input.warehouseId : null,
          name: String(input.name ?? "Cycle Policy"),
          ...(typeof input.abcPeriodADays === "number"
            ? { abcPeriodADays: input.abcPeriodADays }
            : {}),
          ...(typeof input.abcPeriodBDays === "number"
            ? { abcPeriodBDays: input.abcPeriodBDays }
            : {}),
          ...(typeof input.abcPeriodCDays === "number"
            ? { abcPeriodCDays: input.abcPeriodCDays }
            : {}),
          ...(typeof input.highValueThreshold === "number"
            ? { highValueThreshold: input.highValueThreshold }
            : {}),
          ...(input.riskWeights && typeof input.riskWeights === "object"
            ? { riskWeights: input.riskWeights as Record<string, number> }
            : {}),
          ...(input.recountRules && typeof input.recountRules === "object"
            ? { recountRules: input.recountRules as Record<string, unknown> }
            : {}),
          ...(input.approvalRules && typeof input.approvalRules === "object"
            ? { approvalRules: input.approvalRules as Record<string, unknown> }
            : {}),
          ...(typeof input.blindDefault === "boolean"
            ? { blindDefault: input.blindDefault }
            : {}),
          ...(typeof input.conflictStrategy === "string"
            ? {
                conflictStrategy: input.conflictStrategy as
                  | "SNAPSHOT_ONLY"
                  | "CONFLICT_ON_CHANGE"
                  | "SOFT_FREEZE"
                  | "HARD_FREEZE",
              }
            : {}),
          createdBy:
            typeof input.createdBy === "string" ? input.createdBy : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.CYCLE_COUNT_EXPORT, async (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertCycleCountPermission("cycle-count.export", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      const format = input.format === "xlsx" ? "xlsx" : "csv";
      const exporter = new CycleCountExportService(getAppDatabase());
      const built =
        format === "xlsx"
          ? await exporter.buildXlsx({
              warehouseId,
              planId: typeof input.planId === "number" ? input.planId : null,
              operatorId:
                typeof input.operatorId === "string" ? input.operatorId : null,
              locale:
                input.locale === "it-IT" || input.locale === "zh-CN"
                  ? input.locale
                  : "zh-CN",
            })
          : exporter.buildCsv({
              warehouseId,
              planId: typeof input.planId === "number" ? input.planId : null,
              operatorId:
                typeof input.operatorId === "string" ? input.operatorId : null,
            });

      // Tests / automation may pass absolute outputPath (Main still writes).
      let filePath: string | null =
        typeof input.outputPath === "string" && input.outputPath.length > 0
          ? path.resolve(input.outputPath)
          : null;

      if (!filePath) {
        const save = await dialog.showSaveDialog({
          title:
            format === "xlsx"
              ? nativeT("electron.dialog.exportCycleCountXlsx")
              : nativeT("electron.dialog.exportCycleCountCsv"),
          defaultPath: sanitizeFileName(
            `cycle-count-wh${warehouseId}.${built.fileExtension}`,
          ),
          filters:
            format === "xlsx" ? [filterExcelWorkbook()] : [filterCsv()],
        });
        if (save.canceled || !save.filePath) {
          return ipcSuccess({ cancelled: true as const });
        }
        filePath = save.filePath;
      }

      // Ensure extension matches content
      const ext = `.${built.fileExtension}`;
      if (!filePath.toLowerCase().endsWith(ext)) {
        filePath = `${filePath}${ext}`;
      }

      const resolved = path.resolve(filePath);
      if (!path.isAbsolute(resolved) || resolved.includes("\0")) {
        throw new ValidationError("invalid_export_path");
      }
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, built.buffer);

      return ipcSuccess({
        cancelled: false as const,
        path: resolved,
        format: built.format,
        mimeType: built.mimeType,
        sheetNames: built.sheetNames ?? null,
        rowCounts: built.rowCounts,
        meta: built.meta,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
