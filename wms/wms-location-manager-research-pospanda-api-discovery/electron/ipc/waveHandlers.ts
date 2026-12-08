/**
 * Stage 19.5 wave picking IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  WavePlanningService,
  WaveTaskService,
  WavePickingExecutionService,
  assertNotLegacyBatchPickingBypass,
  assertWavePermission,
} from "../../src/services/wave/index.js";
import type { WaveStrategyCode, WaveType } from "../../src/services/wave/waveTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";

function planning(): WavePlanningService {
  return new WavePlanningService(getAppDatabase());
}
function tasks(): WaveTaskService {
  return new WaveTaskService(getAppDatabase());
}
function exec(): WavePickingExecutionService {
  return new WavePickingExecutionService(getAppDatabase());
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

function reqString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ValidationError(`${name} required`);
  return value.trim();
}

function roleOf(raw: Record<string, unknown>): string | null {
  return typeof raw.role === "string" ? raw.role : null;
}

function clientMeta(raw: Record<string, unknown>) {
  return {
    clientEventId: reqString(raw.clientEventId, "clientEventId"),
    deviceId: reqString(raw.deviceId, "deviceId"),
    operatorId: typeof raw.operatorId === "string" ? raw.operatorId : null,
    operatorName: typeof raw.operatorName === "string" ? raw.operatorName : null,
    occurredAt: typeof raw.occurredAt === "string" ? raw.occurredAt : null,
    inputMethod: (raw.inputMethod === "manual" || raw.inputMethod === "scan" || raw.inputMethod === "system"
      ? raw.inputMethod
      : "scan") as "scan" | "manual" | "system",
  };
}

export function registerWaveIpcHandlers(): void {
  ipcMain.handle(IpcChannels.WAVE_CANDIDATES, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.view", { role: roleOf(input) });
      return ipcSuccess(
        planning().candidates({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          strategyCode: (typeof input.strategyCode === "string"
            ? input.strategyCode
            : "MANUAL") as WaveStrategyCode,
          seedOrderId: input.seedOrderId == null ? null : positiveInt(input.seedOrderId, "seedOrderId"),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.preview", { role: roleOf(input) });
      const orderIds = Array.isArray(input.orderIds)
        ? input.orderIds.map((id, i) => positiveInt(id, `orderIds[${i}]`))
        : [];
      return ipcSuccess(
        planning().preview({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          orderIds,
          waveType: reqString(input.waveType, "waveType") as WaveType,
          strategyCode: (typeof input.strategyCode === "string"
            ? input.strategyCode
            : "MANUAL") as WaveStrategyCode,
          maxOrders: input.maxOrders == null ? null : positiveInt(input.maxOrders, "maxOrders"),
          maxLines: input.maxLines == null ? null : positiveInt(input.maxLines, "maxLines"),
          maxQuantity: input.maxQuantity == null ? null : positiveInt(input.maxQuantity, "maxQuantity"),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_CREATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.create", { role: roleOf(input) });
      assertNotLegacyBatchPickingBypass(typeof input.source === "string" ? input.source : "wave_create");
      const orderIds = Array.isArray(input.orderIds)
        ? input.orderIds.map((id, i) => positiveInt(id, `orderIds[${i}]`))
        : [];
      return ipcSuccess(
        planning().create({
          warehouseId: positiveInt(input.warehouseId, "warehouseId"),
          orderIds,
          waveType: reqString(input.waveType, "waveType") as WaveType,
          strategyCode: (typeof input.strategyCode === "string"
            ? input.strategyCode
            : "MANUAL") as WaveStrategyCode,
          shortAssignmentStrategy:
            input.shortAssignmentStrategy === "PRIORITY_FIRST" ||
            input.shortAssignmentStrategy === "EARLIEST_SHIP_FIRST"
              ? input.shortAssignmentStrategy
              : "MANUAL",
          actor: typeof input.actor === "string" ? input.actor : null,
          source: typeof input.source === "string" ? input.source : "wave_create",
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_DETAIL, (_e, waveId: unknown) => {
    try {
      assertWavePermission("wave.view");
      return ipcSuccess(tasks().getDetail(positiveInt(waveId, "waveId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.view", { role: roleOf(input) });
      return ipcSuccess(
        tasks().page({
          warehouseId: input.warehouseId == null ? null : positiveInt(input.warehouseId, "warehouseId"),
          status: typeof input.status === "string" ? input.status : null,
          limit: typeof input.limit === "number" ? input.limit : 50,
          cursor: input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_RELEASE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.release", { role: roleOf(input) });
      tasks().release(positiveInt(input.waveId, "waveId"), typeof input.actor === "string" ? input.actor : null);
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_ASSIGN, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.assign", { role: roleOf(input) });
      tasks().assign({
        waveId: positiveInt(input.waveId, "waveId"),
        operatorId: reqString(input.operatorId, "operatorId"),
        operatorName: reqString(input.operatorName, "operatorName"),
        deviceId: reqString(input.deviceId, "deviceId"),
        actor: typeof input.actor === "string" ? input.actor : null,
      });
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_START, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.execute", { role: roleOf(input) });
      tasks().start(positiveInt(input.waveId, "waveId"), typeof input.actor === "string" ? input.actor : null);
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_PAUSE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.pause", { role: roleOf(input) });
      tasks().pause(positiveInt(input.waveId, "waveId"), typeof input.actor === "string" ? input.actor : null);
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_RESUME, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.execute", { role: roleOf(input) });
      tasks().resume(positiveInt(input.waveId, "waveId"), typeof input.actor === "string" ? input.actor : null);
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_CANCEL, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.cancel", { role: roleOf(input) });
      tasks().cancel(
        positiveInt(input.waveId, "waveId"),
        typeof input.actor === "string" ? input.actor : null,
        typeof input.reason === "string" ? input.reason : null,
      );
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_SCAN_LOCATION, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.execute", { role: roleOf(input) });
      const meta = clientMeta(input);
      return ipcSuccess(
        exec().scanLocation({
          waveId: positiveInt(input.waveId, "waveId"),
          scannedValue: reqString(input.scannedValue, "scannedValue"),
          ...meta,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_SCAN_PRODUCT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.execute", { role: roleOf(input) });
      const meta = clientMeta(input);
      return ipcSuccess(
        exec().scanProduct({
          waveId: positiveInt(input.waveId, "waveId"),
          scannedValue: reqString(input.scannedValue, "scannedValue"),
          ...meta,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_SCAN_CONTAINER, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.execute", { role: roleOf(input) });
      const meta = clientMeta(input);
      return ipcSuccess(
        exec().scanContainer({
          waveId: positiveInt(input.waveId, "waveId"),
          scannedValue: reqString(input.scannedValue, "scannedValue"),
          outboundOrderId:
            input.outboundOrderId == null ? null : positiveInt(input.outboundOrderId, "outboundOrderId"),
          ...meta,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_CONFIRM_PICK, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.execute", { role: roleOf(input) });
      const meta = clientMeta(input);
      return ipcSuccess(
        exec().confirmPick({
          waveId: positiveInt(input.waveId, "waveId"),
          quantity: positiveInt(input.quantity, "quantity"),
          productId: input.productId == null ? null : positiveInt(input.productId, "productId"),
          batchNo: typeof input.batchNo === "string" ? input.batchNo : null,
          containerId: input.containerId == null ? null : positiveInt(input.containerId, "containerId"),
          itemIds: Array.isArray(input.itemIds)
            ? input.itemIds.map((id, i) => positiveInt(id, `itemIds[${i}]`))
            : null,
          ...meta,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_CONFIRM_SORT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.sort", { role: roleOf(input) });
      return ipcSuccess(
        exec().confirmSort({
          waveId: positiveInt(input.waveId, "waveId"),
          poolId: positiveInt(input.poolId, "poolId"),
          waveItemId: positiveInt(input.waveItemId, "waveItemId"),
          quantity: positiveInt(input.quantity, "quantity"),
          containerId: input.containerId == null ? null : positiveInt(input.containerId, "containerId"),
          clientEventId: reqString(input.clientEventId, "clientEventId"),
          deviceId: reqString(input.deviceId, "deviceId"),
          operatorId: typeof input.operatorId === "string" ? input.operatorId : null,
          occurredAt: typeof input.occurredAt === "string" ? input.occurredAt : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_REPORT_SHORT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.supervise", { role: roleOf(input) });
      const meta = clientMeta(input);
      const assignments = Array.isArray(input.assignments)
        ? input.assignments.map((a, i) => {
            const row = object(a);
            return {
              waveItemId: positiveInt(row.waveItemId, `assignments[${i}].waveItemId`),
              shortQuantity: positiveInt(row.shortQuantity, `assignments[${i}].shortQuantity`),
            };
          })
        : [];
      return ipcSuccess(
        exec().reportShort({
          waveId: positiveInt(input.waveId, "waveId"),
          strategy:
            input.strategy === "PRIORITY_FIRST" || input.strategy === "EARLIEST_SHIP_FIRST"
              ? input.strategy
              : "MANUAL",
          assignments,
          reasonCode: typeof input.reasonCode === "string" ? input.reasonCode : null,
          remark: typeof input.remark === "string" ? input.remark : null,
          ...meta,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_COMPLETE_STOP, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.execute", { role: roleOf(input) });
      return ipcSuccess(
        exec().completeStop(
          positiveInt(input.waveId, "waveId"),
          typeof input.actor === "string" ? input.actor : null,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_COMPLETE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.supervise", { role: roleOf(input) });
      return ipcSuccess(
        tasks().complete(
          positiveInt(input.waveId, "waveId"),
          typeof input.actor === "string" ? input.actor : null,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.WAVE_EVENTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertWavePermission("wave.view", { role: roleOf(input) });
      return ipcSuccess(
        tasks().eventsPage(
          positiveInt(input.waveId, "waveId"),
          input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
          typeof input.limit === "number" ? input.limit : 50,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });
}
