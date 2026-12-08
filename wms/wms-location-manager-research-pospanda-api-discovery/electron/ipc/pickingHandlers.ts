/**
 * Stage 19.4 PDA picking IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  PickingExecutionService,
  PickingTaskService,
  assertNotLegacyPickingBypass,
} from "../../src/services/picking/index.js";
import type { PauseReasonCode, ShortReasonCode } from "../../src/services/picking/pickingTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";

function taskService(): PickingTaskService {
  return new PickingTaskService(getAppDatabase());
}
function execService(): PickingExecutionService {
  return new PickingExecutionService(getAppDatabase());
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

export function registerPickingIpcHandlers(): void {
  ipcMain.handle(IpcChannels.PICKING_TASK_CREATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertNotLegacyPickingBypass(typeof input.source === "string" ? input.source : "picking_create");
      return ipcSuccess(
        taskService().create({
          outboundOrderId: positiveInt(input.outboundOrderId, "outboundOrderId"),
          routeId: input.routeId == null ? null : positiveInt(input.routeId, "routeId"),
          allowSkipStop: input.allowSkipStop === true,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_DETAIL, (_e, taskId: unknown) => {
    try {
      return ipcSuccess(taskService().getDetail(positiveInt(taskId, "taskId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_FOR_ORDER, (_e, orderId: unknown) => {
    try {
      return ipcSuccess(taskService().getActiveTaskForOrder(positiveInt(orderId, "orderId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_ASSIGN, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      taskService().assign({
        taskId: positiveInt(input.taskId, "taskId"),
        operatorId: reqString(input.operatorId, "operatorId"),
        operatorName: reqString(input.operatorName, "operatorName"),
        deviceId: reqString(input.deviceId, "deviceId"),
        containerCode: typeof input.containerCode === "string" ? input.containerCode : null,
        actor: typeof input.actor === "string" ? input.actor : null,
      });
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_START, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      taskService().start(positiveInt(input.taskId, "taskId"), typeof input.actor === "string" ? input.actor : null);
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_PAUSE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      taskService().pause(
        positiveInt(input.taskId, "taskId"),
        reqString(input.reason, "reason") as PauseReasonCode,
        typeof input.actor === "string" ? input.actor : null,
      );
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_RESUME, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      taskService().resume(positiveInt(input.taskId, "taskId"), typeof input.actor === "string" ? input.actor : null);
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_CANCEL, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      taskService().cancel(
        positiveInt(input.taskId, "taskId"),
        typeof input.actor === "string" ? input.actor : null,
        typeof input.reason === "string" ? input.reason : null,
      );
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_COMPLETE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      return ipcSuccess(
        execService().closeTask({
          taskId: positiveInt(input.taskId, "taskId"),
          actor: typeof input.actor === "string" ? input.actor : null,
          deviceId: typeof input.deviceId === "string" ? input.deviceId : null,
          recordRemainingAsShortage: input.recordRemainingAsShortage !== false,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_TASK_REOPEN, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      taskService().reopenForVerification(
        positiveInt(input.taskId, "taskId"),
        typeof input.actor === "string" ? input.actor : null,
        typeof input.reason === "string" ? input.reason : null,
      );
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_SCAN_LOCATION, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      return ipcSuccess(
        execService().scanLocation({
          taskId: positiveInt(input.taskId, "taskId"),
          scannedValue: reqString(input.scannedValue, "scannedValue"),
          ...clientMeta(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_SCAN_PRODUCT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      return ipcSuccess(
        execService().scanProduct({
          taskId: positiveInt(input.taskId, "taskId"),
          scannedValue: reqString(input.scannedValue, "scannedValue"),
          allowReferenceMatch: input.allowReferenceMatch === true,
          ...clientMeta(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_CONFIRM_QUANTITY, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      const quantity = input.quantity;
      if (typeof quantity !== "number" || !Number.isInteger(quantity)) {
        throw new ValidationError("quantity must be an integer");
      }
      return ipcSuccess(
        execService().confirmQuantity({
          taskId: positiveInt(input.taskId, "taskId"),
          itemId: positiveInt(input.itemId, "itemId"),
          quantity,
          confirmationMethod: input.confirmationMethod === "scan" ? "scan" : "manual",
          ...clientMeta(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_REPORT_SHORT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      const shortQuantity = input.shortQuantity;
      if (typeof shortQuantity !== "number" || !Number.isInteger(shortQuantity)) {
        throw new ValidationError("shortQuantity must be an integer");
      }
      return ipcSuccess(
        execService().reportShort({
          taskId: positiveInt(input.taskId, "taskId"),
          itemId: positiveInt(input.itemId, "itemId"),
          shortQuantity,
          reasonCode: reqString(input.reasonCode, "reasonCode") as ShortReasonCode,
          remark: typeof input.remark === "string" ? input.remark : null,
          ...clientMeta(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_COMPLETE_STOP, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      return ipcSuccess(
        execService().completeStop(
          positiveInt(input.taskId, "taskId"),
          typeof input.actor === "string" ? input.actor : null,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.PICKING_SKIP_STOP, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      return ipcSuccess(
        execService().skipStop(
          positiveInt(input.taskId, "taskId"),
          reqString(input.reason, "reason"),
          typeof input.actor === "string" ? input.actor : null,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });
}
