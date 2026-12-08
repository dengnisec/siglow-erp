import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError } from "../../db/validation.js";
import { PickingExecutionService } from "../picking/PickingExecutionService.js";
import { PickingTaskService } from "../picking/PickingTaskService.js";
import type {
  ConfirmQuantityInput,
  PickingTaskDetail,
  ReportShortInput,
  ScanLocationInput,
  ScanProductInput,
  ShortReasonCode,
} from "../picking/pickingTypes.js";
import { MobileApiError } from "./mobileTypes.js";

function mapDomainError(err: unknown): never {
  if (err instanceof MobileApiError) throw err;
  if (err instanceof ValidationError) {
    throw new MobileApiError("VALIDATION_ERROR", err.message, 400);
  }
  if (err instanceof NotFoundError) {
    throw new MobileApiError("NOT_FOUND", err.message, 404);
  }
  throw err;
}

function asObject(body: unknown): Record<string, unknown> {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON 对象", 400);
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new MobileApiError("VALIDATION_ERROR", `缺少 ${key}`, 400, [
      { field: key, message: "必填" },
    ]);
  }
  return v.trim();
}

function optionalString(obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key];
  if (v == null) return null;
  if (typeof v !== "string") {
    throw new MobileApiError("VALIDATION_ERROR", `${key} 必须是字符串`, 400);
  }
  const t = v.trim();
  return t || null;
}

function requirePositiveInt(obj: Record<string, unknown>, key: string): number {
  const raw = obj[key];
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new MobileApiError("VALIDATION_ERROR", `${key} 无效`, 400, [
      { field: key, message: "须为正整数" },
    ]);
  }
  return n;
}

function clientMeta(obj: Record<string, unknown>, deviceHeader?: string | null) {
  const deviceId =
    optionalString(obj, "deviceId") ??
    (deviceHeader && deviceHeader.trim() ? deviceHeader.trim() : null);
  if (!deviceId) {
    throw new MobileApiError("VALIDATION_ERROR", "缺少 deviceId", 400, [
      { field: "deviceId", message: "必填" },
    ]);
  }
  return {
    clientEventId: requireString(obj, "clientEventId"),
    deviceId,
    operatorId: optionalString(obj, "operatorId"),
    operatorName: optionalString(obj, "operatorName"),
    occurredAt: optionalString(obj, "occurredAt"),
    inputMethod: (optionalString(obj, "inputMethod") as "scan" | "manual" | "system" | null) ?? "scan",
  };
}

export type MobilePickingTaskListItem = {
  taskId: number;
  taskNo: string;
  status: string;
  outboundOrderId: number;
  warehouseId: number | null;
  assignedDeviceId: string | null;
  assignedOperatorId: string | null;
  assignedOperatorName: string | null;
  currentStopSequence: number | null;
  createdAt: string | null;
  updatedAt: string | null;
};

/**
 * Thin mobile HTTP facade over Stage 19.4 picking services.
 * Stock mutations stay inside PickingExecutionService → InventoryService.
 */
export class MobilePickingService {
  private readonly tasks: PickingTaskService;
  private readonly exec: PickingExecutionService;

  constructor(private readonly db: SqliteDatabase) {
    this.tasks = new PickingTaskService(db);
    this.exec = new PickingExecutionService(db);
  }

  listTasksForDevice(deviceId: string): { ok: true; items: MobilePickingTaskListItem[] } {
    const id = deviceId.trim();
    if (!id) {
      throw new MobileApiError("VALIDATION_ERROR", "缺少 deviceId", 400);
    }
    try {
      const rows = this.db
        .prepare(
          `SELECT id, task_no, status, outbound_order_id, warehouse_id,
                  assigned_device_id, assigned_operator_id, assigned_operator_name,
                  current_stop_sequence, created_at, updated_at
           FROM picking_tasks
           WHERE status IN ('created', 'assigned', 'in_progress', 'paused')
             AND (
               assigned_device_id IS NULL
               OR TRIM(assigned_device_id) = ''
               OR assigned_device_id = ?
             )
           ORDER BY
             CASE status
               WHEN 'in_progress' THEN 0
               WHEN 'assigned' THEN 1
               WHEN 'paused' THEN 2
               ELSE 3
             END,
             id DESC
           LIMIT 50`,
        )
        .all(id) as Array<Record<string, unknown>>;

      return {
        ok: true,
        items: rows.map((r) => ({
          taskId: Number(r.id),
          taskNo: String(r.task_no ?? ""),
          status: String(r.status ?? ""),
          outboundOrderId: Number(r.outbound_order_id),
          warehouseId: r.warehouse_id == null ? null : Number(r.warehouse_id),
          assignedDeviceId: r.assigned_device_id == null ? null : String(r.assigned_device_id),
          assignedOperatorId:
            r.assigned_operator_id == null ? null : String(r.assigned_operator_id),
          assignedOperatorName:
            r.assigned_operator_name == null ? null : String(r.assigned_operator_name),
          currentStopSequence:
            r.current_stop_sequence == null ? null : Number(r.current_stop_sequence),
          createdAt: r.created_at == null ? null : String(r.created_at),
          updatedAt: r.updated_at == null ? null : String(r.updated_at),
        })),
      };
    } catch (err) {
      mapDomainError(err);
    }
  }

  getDetail(taskId: number): PickingTaskDetail {
    try {
      return this.tasks.getDetail(taskId);
    } catch (err) {
      mapDomainError(err);
    }
  }

  assign(
    taskId: number,
    body: unknown,
    deviceHeader?: string | null,
  ): { ok: true } {
    try {
      const obj = { ...asObject(body), taskId };
      const deviceId =
        optionalString(obj, "deviceId") ??
        (deviceHeader && deviceHeader.trim() ? deviceHeader.trim() : null);
      if (!deviceId) {
        throw new MobileApiError("VALIDATION_ERROR", "缺少 deviceId", 400);
      }
      this.tasks.assign({
        taskId: requirePositiveInt(obj, "taskId"),
        operatorId: requireString(obj, "operatorId"),
        operatorName: requireString(obj, "operatorName"),
        deviceId,
        containerCode: optionalString(obj, "containerCode"),
        actor: optionalString(obj, "actor") ?? optionalString(obj, "operatorId"),
      });
      return { ok: true };
    } catch (err) {
      mapDomainError(err);
    }
  }

  start(taskId: number, body: unknown): { ok: true } {
    try {
      const obj = asObject(body);
      this.tasks.start(
        taskId,
        optionalString(obj, "actor") ?? optionalString(obj, "operatorId"),
      );
      return { ok: true };
    } catch (err) {
      mapDomainError(err);
    }
  }

  scanLocation(body: unknown, deviceHeader?: string | null): Record<string, unknown> {
    try {
      const obj = asObject(body);
      const meta = clientMeta(obj, deviceHeader);
      const input: ScanLocationInput = {
        taskId: requirePositiveInt(obj, "taskId"),
        scannedValue: requireString(obj, "scannedValue"),
        ...meta,
      };
      return this.exec.scanLocation(input);
    } catch (err) {
      mapDomainError(err);
    }
  }

  scanProduct(body: unknown, deviceHeader?: string | null): Record<string, unknown> {
    try {
      const obj = asObject(body);
      const meta = clientMeta(obj, deviceHeader);
      const input: ScanProductInput = {
        taskId: requirePositiveInt(obj, "taskId"),
        scannedValue: requireString(obj, "scannedValue"),
        allowReferenceMatch: obj.allowReferenceMatch !== false,
        ...meta,
      };
      return this.exec.scanProduct(input);
    } catch (err) {
      mapDomainError(err);
    }
  }

  confirmQuantity(body: unknown, deviceHeader?: string | null): Record<string, unknown> {
    try {
      const obj = asObject(body);
      const meta = clientMeta(obj, deviceHeader);
      const method = optionalString(obj, "confirmationMethod");
      const input: ConfirmQuantityInput = {
        taskId: requirePositiveInt(obj, "taskId"),
        itemId: requirePositiveInt(obj, "itemId"),
        quantity: requirePositiveInt(obj, "quantity"),
        confirmationMethod: method === "scan" || method === "manual" ? method : "manual",
        ...meta,
        inputMethod: method === "scan" ? "scan" : "manual",
      };
      return this.exec.confirmQuantity(input);
    } catch (err) {
      mapDomainError(err);
    }
  }

  reportShort(body: unknown, deviceHeader?: string | null): Record<string, unknown> {
    try {
      const obj = asObject(body);
      const meta = clientMeta(obj, deviceHeader);
      const reason = requireString(obj, "reasonCode") as ShortReasonCode;
      const input: ReportShortInput = {
        taskId: requirePositiveInt(obj, "taskId"),
        itemId: requirePositiveInt(obj, "itemId"),
        shortQuantity: requirePositiveInt(obj, "shortQuantity"),
        reasonCode: reason,
        remark: optionalString(obj, "remark"),
        ...meta,
        inputMethod: "manual",
      };
      return this.exec.reportShort(input);
    } catch (err) {
      mapDomainError(err);
    }
  }

  completeStop(body: unknown): Record<string, unknown> {
    try {
      const obj = asObject(body);
      return this.exec.completeStop(
        requirePositiveInt(obj, "taskId"),
        optionalString(obj, "actor") ?? optionalString(obj, "operatorId"),
      );
    } catch (err) {
      mapDomainError(err);
    }
  }

  completeTask(
    taskId: number,
    body: unknown,
    deviceHeader?: string | null,
  ): { ok: true; status: string; shortageItems: Array<{ itemId: number; shortQuantity: number; productId: number }> } {
    try {
      const obj = asObject(body);
      const result = this.exec.closeTask({
        taskId,
        actor: optionalString(obj, "actor") ?? optionalString(obj, "operatorId"),
        deviceId:
          optionalString(obj, "deviceId") ??
          (deviceHeader && deviceHeader.trim() ? deviceHeader.trim() : null),
        recordRemainingAsShortage: obj.recordRemainingAsShortage !== false,
      });
      return { ok: true, ...result };
    } catch (err) {
      mapDomainError(err);
    }
  }
}
