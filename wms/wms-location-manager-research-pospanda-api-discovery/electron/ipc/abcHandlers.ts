/**
 * Stage 20.1 ABC / turnover IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  AbcAnalysisService,
  assertAbcPermission,
  type AbcClassificationMethod,
  type AbcClass,
  type DataQuality,
  type LifecycleFlag,
  type XyzClass,
} from "../../src/services/abc/index.js";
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

export function registerAbcIpcHandlers(): void {
  const channels = [
    IpcChannels.ABC_DASHBOARD,
    IpcChannels.ABC_PRODUCTS_PAGE,
    IpcChannels.ABC_RUNS_PAGE,
    IpcChannels.ABC_RUN_PREVIEW,
    IpcChannels.ABC_RUN_COMMIT,
    IpcChannels.ABC_RUN_DETAIL,
    IpcChannels.ABC_POLICIES,
    IpcChannels.ABC_POLICY_SAVE,
    IpcChannels.ABC_ALERTS_PAGE,
    IpcChannels.ABC_EXPORT,
    IpcChannels.ABC_XYZ_MATRIX,
  ] as const;
  for (const c of channels) ipcMain.removeHandler(c);

  const svc = () => new AbcAnalysisService(getAppDatabase());

  ipcMain.handle(IpcChannels.ABC_DASHBOARD, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAbcPermission("abc.view", { role: roleOf(input) });
      const warehouseId = positiveInt(input.warehouseId, "warehouseId");
      const runId = typeof input.runId === "number" ? input.runId : null;
      return ipcSuccess(svc().dashboard(warehouseId, runId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_PRODUCTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAbcPermission("abc.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().listProductMetrics({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          runId: typeof input.runId === "number" ? input.runId : null,
          abcClass: typeof input.abcClass === "string" ? (input.abcClass as AbcClass) : null,
          xyzClass: typeof input.xyzClass === "string" ? (input.xyzClass as XyzClass) : null,
          lifecycle:
            typeof input.lifecycle === "string" ? (input.lifecycle as LifecycleFlag) : null,
          dataQuality:
            typeof input.dataQuality === "string" ? (input.dataQuality as DataQuality) : null,
          noMovement: input.noMovement === true,
          page: typeof input.page === "number" ? input.page : 1,
          pageSize: typeof input.pageSize === "number" ? input.pageSize : 50,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_RUNS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAbcPermission("abc.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().listRuns(positiveInt(input.warehouseId, "warehouseId"), 100),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_RUN_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAbcPermission("abc.preview", { role: roleOf(input) });
      return ipcSuccess(
        svc().run({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          policyId: typeof input.policyId === "number" ? input.policyId : null,
          mode: input.mode === "dry-run" ? "dry-run" : "preview",
          periodDays: typeof input.periodDays === "number" ? input.periodDays : null,
          periodEnd: typeof input.periodEnd === "string" ? input.periodEnd : null,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_RUN_COMMIT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAbcPermission("abc.commit", { role: roleOf(input) });
      return ipcSuccess(
        svc().run({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          policyId: typeof input.policyId === "number" ? input.policyId : null,
          mode: "commit",
          periodDays: typeof input.periodDays === "number" ? input.periodDays : null,
          periodEnd: typeof input.periodEnd === "string" ? input.periodEnd : null,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_RUN_DETAIL, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAbcPermission("abc.view", { role: roleOf(input) });
      const run = svc().getRun(positiveInt(input.runId, "runId"));
      if (!run) throw new ValidationError("abc_run_not_found");
      return ipcSuccess(run);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_POLICIES, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAbcPermission("abc.policy-view", { role: roleOf(input) });
      const warehouseId =
        typeof input.warehouseId === "number" ? input.warehouseId : null;
      return ipcSuccess(svc().listPolicies(warehouseId));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_POLICY_SAVE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAbcPermission("abc.policy-manage", { role: roleOf(input) });
      const payload: Parameters<AbcAnalysisService["savePolicy"]>[0] = {
        warehouseId: positiveInt(input.warehouseId, "warehouseId"),
        policyCode: typeof input.policyCode === "string" ? input.policyCode : "DEFAULT",
        analysisPeriodDays:
          typeof input.analysisPeriodDays === "number" ? input.analysisPeriodDays : 365,
        classificationMethod:
          typeof input.classificationMethod === "string"
            ? (input.classificationMethod as AbcClassificationMethod)
            : "OUTBOUND_QUANTITY",
      };
      if (typeof input.metricWeightQuantity === "number") {
        payload.metricWeightQuantity = input.metricWeightQuantity;
      }
      if (typeof input.metricWeightFrequency === "number") {
        payload.metricWeightFrequency = input.metricWeightFrequency;
      }
      if (typeof input.metricWeightValue === "number") {
        payload.metricWeightValue = input.metricWeightValue;
      }
      if (typeof input.aThresholdPercent === "number") {
        payload.aThresholdPercent = input.aThresholdPercent;
      }
      if (typeof input.bThresholdPercent === "number") {
        payload.bThresholdPercent = input.bThresholdPercent;
      }
      return ipcSuccess(svc().savePolicy(payload));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_ALERTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAbcPermission("abc.alert-view", { role: roleOf(input) });
      return ipcSuccess(svc().listAlerts(positiveInt(input.runId, "runId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_EXPORT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertAbcPermission("abc.export", { role: roleOf(input) });
      const format = input.format === "xlsx" ? "xlsx" : "csv";
      const csv = svc().exportCsv({
        warehouseId: positiveInt(input.warehouseId, "warehouseId"),
        runId: typeof input.runId === "number" ? input.runId : null,
        abcClass: typeof input.abcClass === "string" ? (input.abcClass as AbcClass) : null,
      });
      // XLSX: return CSV-compatible content flagged; dedicated binary XLSX optional.
      // For Stage 20.1 we ship CSV always and mark format; Excel opens CSV. True XLSX
      // can wrap same rows — return csv with contentType hint.
      return ipcSuccess({ format, content: csv, contentType: "text/csv;charset=utf-8" });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.ABC_XYZ_MATRIX, (_e, raw: unknown) => {
    try {
      const input = object(raw ?? {});
      assertAbcPermission("abc.view", { role: roleOf(input) });
      const dash = svc().dashboard(
        positiveInt(input.warehouseId, "warehouseId"),
        typeof input.runId === "number" ? input.runId : null,
      );
      return ipcSuccess({ matrix: dash.xyzMatrix, distribution: dash.distribution });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
