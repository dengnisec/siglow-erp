/**
 * Stage 20.7 Operations Dashboard IPC.
 * Renderer must not submit trusted severity / metric / threshold / KPI / recommendation results.
 */
import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  OperationsDashboardService,
  assertOperationsPermission,
} from "../../src/services/operationsDashboard/index.js";
import type { OpsSeverity } from "../../src/services/operationsDashboard/operationsTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { filterCsv, filterExcel, nativeT } from "../nativeUiText.js";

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

function svc(): OperationsDashboardService {
  return new OperationsDashboardService(getAppDatabase());
}

export function registerOperationsDashboardIpcHandlers(): void {
  const channels = [
    IpcChannels.OPERATIONS_DASHBOARD,
    IpcChannels.OPERATIONS_KPIS,
    IpcChannels.OPERATIONS_TRENDS,
    IpcChannels.OPERATIONS_ALERTS_PAGE,
    IpcChannels.OPERATIONS_ALERT_DETAIL,
    IpcChannels.OPERATIONS_ALERT_ACKNOWLEDGE,
    IpcChannels.OPERATIONS_ALERT_ASSIGN,
    IpcChannels.OPERATIONS_ALERT_SNOOZE,
    IpcChannels.OPERATIONS_ALERT_RESOLVE,
    IpcChannels.OPERATIONS_ALERT_REOPEN,
    IpcChannels.OPERATIONS_RUN_PREVIEW,
    IpcChannels.OPERATIONS_RUN_COMMIT,
    IpcChannels.OPERATIONS_RUNS_PAGE,
    IpcChannels.OPERATIONS_POLICIES,
    IpcChannels.OPERATIONS_POLICY_SAVE,
    IpcChannels.OPERATIONS_RECOMMENDATIONS,
    IpcChannels.OPERATIONS_MAP_ALERTS,
    IpcChannels.OPERATIONS_METRICS_REFRESH,
    IpcChannels.OPERATIONS_EXPORT,
  ];
  for (const ch of channels) ipcMain.removeHandler(ch);

  ipcMain.handle(IpcChannels.OPERATIONS_DASHBOARD, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-dashboard.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      return ipcSuccess(svc().metrics.dashboard(warehouseId));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_KPIS, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-metrics.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      return ipcSuccess(svc().metrics.computeKpis(warehouseId));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_TRENDS, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-metrics.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      return ipcSuccess(
        svc().metrics.trends({
          warehouseId,
          ...(typeof input.preset === "string"
            ? { preset: input.preset as import("../../src/services/operationsDashboard/operationsTypes.js").TimeRangePreset }
            : {}),
          ...(typeof input.from === "string" ? { from: input.from } : {}),
          ...(typeof input.to === "string" ? { to: input.to } : {}),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_ALERTS_PAGE, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      return ipcSuccess(
        svc().alerts.listAlertsPage({
          warehouseId,
          status: typeof input.status === "string" ? input.status : null,
          severity: typeof input.severity === "string" ? input.severity : null,
          ruleCode: typeof input.ruleCode === "string" ? input.ruleCode : null,
          module: typeof input.module === "string" ? input.module : null,
          ownerId: typeof input.ownerId === "string" ? input.ownerId : null,
          overdueOnly: input.overdueOnly === true,
          text: typeof input.text === "string" ? input.text : null,
          limit: typeof input.limit === "number" ? input.limit : 50,
          cursorCreatedAt: typeof input.cursorCreatedAt === "string" ? input.cursorCreatedAt : null,
          cursorId: typeof input.cursorId === "number" ? input.cursorId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_ALERT_DETAIL, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.view", { role: roleOf(input) });
      return ipcSuccess(svc().alerts.alertDetail(positiveInt(input.alertId, "alertId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_ALERT_ACKNOWLEDGE, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.acknowledge", { role: roleOf(input) });
      return ipcSuccess(
        svc().alerts.acknowledge({
          alertId: positiveInt(input.alertId, "alertId"),
          actorId: typeof input.actorId === "string" ? input.actorId : null,
          note: typeof input.note === "string" ? input.note : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_ALERT_ASSIGN, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.assign", { role: roleOf(input) });
      if (typeof input.assigneeId !== "string" || !input.assigneeId.trim()) {
        throw new ValidationError("assigneeId required");
      }
      return ipcSuccess(
        svc().alerts.assign({
          alertId: positiveInt(input.alertId, "alertId"),
          assigneeId: input.assigneeId,
          dueAt: typeof input.dueAt === "string" ? input.dueAt : null,
          priority: typeof input.priority === "number" ? input.priority : null,
          note: typeof input.note === "string" ? input.note : null,
          actorId: typeof input.actorId === "string" ? input.actorId : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_ALERT_SNOOZE, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.snooze", { role: roleOf(input) });
      if (typeof input.snoozeUntil !== "string") {
        throw new ValidationError("snoozeUntil required");
      }
      return ipcSuccess(
        svc().alerts.snooze({
          alertId: positiveInt(input.alertId, "alertId"),
          snoozeUntil: input.snoozeUntil,
          reason: typeof input.reason === "string" ? input.reason : null,
          actorId: typeof input.actorId === "string" ? input.actorId : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_ALERT_RESOLVE, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.resolve", { role: roleOf(input) });
      if (typeof input.reason !== "string" || !input.reason.trim()) {
        throw new ValidationError("operations_close_reason_required");
      }
      return ipcSuccess(
        svc().alerts.resolve({
          alertId: positiveInt(input.alertId, "alertId"),
          reason: input.reason,
          close: input.close === true,
          actorId: typeof input.actorId === "string" ? input.actorId : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_ALERT_REOPEN, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.reopen", { role: roleOf(input) });
      return ipcSuccess(
        svc().alerts.reopen({
          alertId: positiveInt(input.alertId, "alertId"),
          reason: typeof input.reason === "string" ? input.reason : null,
          actorId: typeof input.actorId === "string" ? input.actorId : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_RUN_PREVIEW, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.run-preview", { role: roleOf(input) });
      // Ignore any renderer-supplied candidates / severity / metrics
      return ipcSuccess(
        svc().runs.preview({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          createdBy: typeof input.createdBy === "string" ? input.createdBy : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_RUN_COMMIT, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.run-commit", { role: roleOf(input) });
      return ipcSuccess(
        svc().runs.commit({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          createdBy: typeof input.createdBy === "string" ? input.createdBy : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_RUNS_PAGE, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().runs.listRuns(
          positiveInt(input.warehouseId, "warehouseId"),
          typeof input.limit === "number" ? input.limit : 50,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_POLICIES, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-policy.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      svc().policies.ensureDefaultPolicies(warehouseId);
      return ipcSuccess(svc().policies.listPolicies(warehouseId));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_POLICY_SAVE, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-policy.manage", { role: roleOf(input) });
      if (typeof input.ruleCode !== "string") throw new ValidationError("ruleCode required");
      if (typeof input.severity !== "string") throw new ValidationError("severity required");
      return ipcSuccess(
        svc().policies.savePolicy({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          ruleCode: input.ruleCode,
          severity: input.severity as OpsSeverity,
          enabled: input.enabled !== false,
          ...(input.thresholdJson && typeof input.thresholdJson === "object"
            ? { thresholdJson: input.thresholdJson as Record<string, unknown> }
            : {}),
          ...(typeof input.cooldownPeriodSeconds === "number"
            ? { cooldownPeriodSeconds: input.cooldownPeriodSeconds }
            : {}),
          autoClose: input.autoClose !== false,
          ...(typeof input.snoozeMaxHours === "number"
            ? { snoozeMaxHours: input.snoozeMaxHours }
            : {}),
          ...(typeof input.assignmentRule === "string"
            ? { assignmentRule: input.assignmentRule }
            : {}),
          ...(typeof input.createdBy === "string" ? { createdBy: input.createdBy } : {}),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_RECOMMENDATIONS, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      const rows = getAppDatabase()
        .prepare(
          `SELECT * FROM operations_recommendations WHERE warehouse_id = ?
           ORDER BY generated_at DESC LIMIT 200`,
        )
        .all(warehouseId);
      return ipcSuccess(rows);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_MAP_ALERTS, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-alert.view", { role: roleOf(input) });
      return ipcSuccess(svc().metrics.mapAlerts(positiveInt(input.warehouseId, "warehouseId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_METRICS_REFRESH, (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-metrics.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().metrics.refreshSnapshot({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          periodType:
            input.periodType === "hourly" ||
            input.periodType === "weekly" ||
            input.periodType === "monthly"
              ? input.periodType
              : "daily",
          generatedBy: typeof input.generatedBy === "string" ? input.generatedBy : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.OPERATIONS_EXPORT, async (_e, raw) => {
    try {
      const input = object(raw);
      assertOperationsPermission("operations-export", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      const format = input.format === "csv" ? "csv" : "xlsx";
      const kind =
        input.kind === "alerts" ||
        input.kind === "trends" ||
        input.kind === "recommendations" ||
        input.kind === "events"
          ? input.kind
          : "dashboard";
      const result = await svc().exporter.export({ warehouseId, format, kind });

      if (typeof input.outputPath === "string" && input.outputPath.trim()) {
        fs.writeFileSync(input.outputPath, result.buffer);
        return ipcSuccess({
          canceled: false,
          path: input.outputPath,
          rowCount: result.rowCount,
          format: result.fileExtension,
        });
      }

      const dlg = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.exportOperations"),
        defaultPath: `operations-${kind}-${warehouseId}.${result.fileExtension}`,
        filters: [format === "csv" ? filterCsv() : filterExcel()],
      });
      if (dlg.canceled || !dlg.filePath) {
        return ipcSuccess({ canceled: true });
      }
      fs.writeFileSync(dlg.filePath, result.buffer);
      return ipcSuccess({
        canceled: false,
        path: dlg.filePath,
        rowCount: result.rowCount,
        format: result.fileExtension,
      });
    } catch (err) {
      return ipcFailure(err);
    }
  });
}
