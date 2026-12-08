import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError, validatePositiveInt } from "../../db/validation.js";
import { scanValueCandidates } from "../mobile/scanValue.js";
import { DynamicReallocationService } from "../reallocation/DynamicReallocationService.js";
import { PickingTaskService } from "./PickingTaskService.js";
import type {
  ConfirmQuantityInput,
  ReportShortInput,
  ScanLocationInput,
  ScanProductInput,
} from "./pickingTypes.js";

type LocationScanRow = {
  id: number;
  location_code: string;
  status: string;
  warehouse_id: number;
};

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeBatch(value: string | null | undefined): string | null {
  if (value == null) return null;
  const t = value.trim();
  return t.length === 0 ? null : t;
}

/**
 * Stage 19.4 scan execution. Idempotent via (device_id, client_event_id).
 * Never writes inventory transactions or changes on_hand / shipped_quantity.
 */
export class PickingExecutionService {
  private readonly tasks: PickingTaskService;

  constructor(private readonly db: SqliteDatabase) {
    this.tasks = new PickingTaskService(db);
  }

  private findDuplicate(deviceId: string, clientEventId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(
        `SELECT * FROM picking_scan_events WHERE device_id = ? AND client_event_id = ?`,
      )
      .get(deviceId, clientEventId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  private parseDuplicateResponse(row: Record<string, unknown>): Record<string, unknown> {
    if (row.response_json && typeof row.response_json === "string") {
      try {
        return JSON.parse(row.response_json) as Record<string, unknown>;
      } catch {
        /* fall through */
      }
    }
    return {
      duplicate: true,
      resultStatus: row.result_status,
      errorCode: row.error_code,
      scanEventId: row.id,
    };
  }

  private insertScanEvent(input: {
    taskId: number;
    stopId: number | null;
    itemId: number | null;
    eventType: string;
    clientEventId: string;
    deviceId: string;
    operatorId: string | null;
    operatorName: string | null;
    inputMethod: string;
    scannedValue: string | null;
    quantity: number | null;
    confirmationMethod: string | null;
    resultStatus: "accepted" | "rejected" | "duplicate";
    errorCode: string | null;
    response: Record<string, unknown>;
    occurredAt: string;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO picking_scan_events (
           picking_task_id, picking_task_stop_id, picking_task_item_id, event_type,
           client_event_id, device_id, operator_id, operator_name, input_method,
           scanned_value, quantity, confirmation_method, result_status, error_code,
           response_json, occurred_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.taskId,
        input.stopId,
        input.itemId,
        input.eventType,
        input.clientEventId,
        input.deviceId,
        input.operatorId,
        input.operatorName,
        input.inputMethod,
        input.scannedValue,
        input.quantity,
        input.confirmationMethod,
        input.resultStatus,
        input.errorCode,
        JSON.stringify(input.response),
        input.occurredAt,
        nowIso(),
      );
    return Number(res.lastInsertRowid);
  }

  private insertException(input: {
    taskId: number;
    stopId: number | null;
    itemId: number | null;
    exceptionCode: string;
    reasonCode?: string | null;
    shortQuantity?: number | null;
    remark?: string | null;
    operatorId?: string | null;
    deviceId?: string | null;
    metadata?: Record<string, unknown>;
  }): void {
    this.db
      .prepare(
        `INSERT INTO picking_exceptions (
           picking_task_id, picking_task_stop_id, picking_task_item_id, exception_code,
           reason_code, short_quantity, remark, operator_id, device_id, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.taskId,
        input.stopId,
        input.itemId,
        input.exceptionCode,
        input.reasonCode ?? null,
        input.shortQuantity ?? null,
        input.remark ?? null,
        input.operatorId ?? null,
        input.deviceId ?? null,
        input.metadata ? JSON.stringify(input.metadata) : null,
        nowIso(),
      );
    if (input.stopId != null) {
      this.db
        .prepare(
          `UPDATE picking_task_stops SET exception_count = exception_count + 1, updated_at = ? WHERE id = ?`,
        )
        .run(nowIso(), input.stopId);
    }
  }

  private recomputeLinePicked(lineId: number): void {
    const agg = this.db
      .prepare(
        `SELECT COALESCE(SUM(picked_quantity), 0) AS picked, COALESCE(SUM(short_quantity), 0) AS short
         FROM picking_task_items WHERE outbound_order_line_id = ?`,
      )
      .get(lineId) as { picked: number; short: number };
    this.db
      .prepare(
        `UPDATE outbound_order_items
         SET picked_quantity = ?, short_quantity = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(agg.picked, agg.short, nowIso(), lineId);
  }

  private refreshItemStatus(itemId: number): void {
    const item = this.db.prepare(`SELECT * FROM picking_task_items WHERE id = ?`).get(itemId) as Record<
      string,
      unknown
    >;
    const req = Number(item.required_quantity);
    const picked = Number(item.picked_quantity);
    const short = Number(item.short_quantity);
    let status = "pending";
    if (picked + short >= req && short > 0) status = "short";
    else if (picked >= req) status = "picked";
    else if (picked > 0 || short > 0) status = "in_progress";
    this.db
      .prepare(`UPDATE picking_task_items SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, nowIso(), itemId);
  }

  private refreshStopStatus(stopId: number): void {
    const items = this.db
      .prepare(`SELECT status, required_quantity, picked_quantity, short_quantity FROM picking_task_items WHERE picking_task_stop_id = ?`)
      .all(stopId) as Array<Record<string, unknown>>;
    if (items.length === 0) return;
    const allDone = items.every(
      (i) => Number(i.picked_quantity) + Number(i.short_quantity) === Number(i.required_quantity),
    );
    const anyShort = items.some((i) => Number(i.short_quantity) > 0);
    const anyProgress = items.some((i) => Number(i.picked_quantity) > 0 || Number(i.short_quantity) > 0);
    const ts = nowIso();
    if (allDone) {
      this.db
        .prepare(
          `UPDATE picking_task_stops
           SET status = ?, completed_at = COALESCE(completed_at, ?), updated_at = ?
           WHERE id = ?`,
        )
        .run(anyShort ? "partially_completed" : "completed", ts, ts, stopId);
    } else if (anyProgress) {
      this.db
        .prepare(`UPDATE picking_task_stops SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'`)
        .run(ts, stopId);
    }
  }

  private currentStop(taskId: number): Record<string, unknown> {
    const stop = this.tasks.ensureActiveStop(taskId);
    if (stop) return stop;
    const task = this.tasks.requireTask(taskId);
    const fallback = this.db
      .prepare(
        `SELECT * FROM picking_task_stops WHERE picking_task_id = ? AND sequence_no = ?`,
      )
      .get(taskId, Number(task.current_stop_sequence)) as Record<string, unknown> | undefined;
    if (!fallback) throw new ValidationError("NO_ACTIVE_STOP");
    return fallback;
  }

  private compactLocationCode(code: string): string {
    return code.replace(/[-\s_]/g, "");
  }

  private findLocationByScan(scanned: string, warehouseId: number): LocationScanRow | undefined {
    const exact = this.db.prepare(
      `SELECT id, location_code, status, warehouse_id FROM locations
       WHERE warehouse_id = ? AND location_code = ? COLLATE NOCASE`,
    );
    for (const key of scanValueCandidates(scanned)) {
      const loc = exact.get(warehouseId, key) as LocationScanRow | undefined;
      if (loc) return loc;
    }
    const compact = this.compactLocationCode(scanned);
    if (!compact) return undefined;
    const rows = this.db
      .prepare(
        `SELECT id, location_code, status, warehouse_id FROM locations
         WHERE warehouse_id = ?
           AND REPLACE(REPLACE(REPLACE(location_code, '-', ''), ' ', ''), '_', '') = ? COLLATE NOCASE`,
      )
      .all(warehouseId, compact) as LocationScanRow[];
    return rows.length === 1 ? rows[0] : undefined;
  }

  private stopLocation(stop: Record<string, unknown>): LocationScanRow | undefined {
    if (stop.location_id != null) {
      return this.db
        .prepare(`SELECT id, location_code, status, warehouse_id FROM locations WHERE id = ?`)
        .get(Number(stop.location_id)) as LocationScanRow | undefined;
    }
    const snapshot = String(stop.location_code_snapshot ?? "").trim();
    if (!snapshot) return undefined;
    const warehouseId = Number(stop.warehouse_id);
    if (Number.isInteger(warehouseId) && warehouseId > 0) {
      return this.findLocationByScan(snapshot, warehouseId);
    }
    return this.db
      .prepare(
        `SELECT id, location_code, status, warehouse_id FROM locations WHERE location_code = ? COLLATE NOCASE`,
      )
      .get(snapshot) as LocationScanRow | undefined;
  }

  private resolveScannedProduct(
    scanned: string,
    allowReference: boolean,
  ): { productId: number | null; errorCode: string | null } {
    const ids = new Set<number>();
    const byBarcode = this.db.prepare(
      `SELECT id FROM products WHERE barcode = ? COLLATE NOCASE`,
    );
    const byAlt = this.db.prepare(
      `SELECT p.id FROM product_barcodes pb JOIN products p ON p.id = pb.product_id
       WHERE pb.barcode = ? COLLATE NOCASE`,
    );
    for (const key of scanValueCandidates(scanned)) {
      for (const row of byBarcode.all(key) as Array<{ id: number }>) ids.add(row.id);
      for (const row of byAlt.all(key) as Array<{ id: number }>) ids.add(row.id);
    }
    if (ids.size > 1) return { productId: null, errorCode: "BARCODE_AMBIGUOUS" };
    if (ids.size === 1) return { productId: [...ids][0]!, errorCode: null };
    if (allowReference) {
      const refs = new Set<number>();
      const byRef = this.db.prepare(`SELECT id FROM products WHERE reference = ? COLLATE NOCASE`);
      for (const key of scanValueCandidates(scanned)) {
        for (const row of byRef.all(key) as Array<{ id: number }>) refs.add(row.id);
      }
      if (refs.size > 1) return { productId: null, errorCode: "BARCODE_AMBIGUOUS" };
      if (refs.size === 1) return { productId: [...refs][0]!, errorCode: null };
    }
    return { productId: null, errorCode: "PRODUCT_UNKNOWN" };
  }

  private openItemAtStopForProduct(
    stopId: number,
    productId: number,
  ): Record<string, unknown> | null {
    const candidates = this.db
      .prepare(
        `SELECT * FROM picking_task_items
         WHERE picking_task_stop_id = ? AND product_id = ?
         ORDER BY id`,
      )
      .all(stopId, productId) as Array<Record<string, unknown>>;
    return (
      candidates.find(
        (item) =>
          Number(item.picked_quantity) + Number(item.short_quantity) < Number(item.required_quantity),
      ) ?? null
    );
  }

  private confirmLocationAtStop(stopId: number, occurredAt: string): void {
    this.db
      .prepare(
        `UPDATE picking_task_stops SET location_confirmed = 1, status = 'active', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
      )
      .run(occurredAt, nowIso(), stopId);
  }

  private productIdOnCurrentStop(scanned: string, stopId: number): number | null {
    const { productId } = this.resolveScannedProduct(scanned, true);
    if (productId == null) return null;
    const row = this.db
      .prepare(
        `SELECT product_id FROM picking_task_items
         WHERE picking_task_stop_id = ? AND product_id = ? LIMIT 1`,
      )
      .get(stopId, productId) as { product_id: number } | undefined;
    return row ? Number(row.product_id) : null;
  }

  scanLocation(input: ScanLocationInput): Record<string, unknown> {
    const taskId = validatePositiveInt("taskId", input.taskId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const scanned = input.scannedValue?.trim() ?? "";
    if (!scanned || scanned.length > 200) throw new ValidationError("LOCATION_UNKNOWN");

    const dup = this.findDuplicate(input.deviceId, input.clientEventId);
    if (dup) {
      return { ...this.parseDuplicateResponse(dup), duplicate: true };
    }

    const run = this.db.transaction(() => {
      const task = this.tasks.requireTask(taskId);
      if (task.status !== "in_progress") throw new ValidationError("TASK_NOT_IN_PROGRESS");
      this.tasks.assertTaskSnapshotsFresh(task);
      if (String(task.assigned_device_id) !== input.deviceId) {
        throw new ValidationError("device_unauthorized");
      }

      const stop = this.currentStop(taskId);
      const occurredAt = input.occurredAt ?? nowIso();
      let errorCode: string | null = null;
      let accepted = false;

      // Unified scan: product/EAN/SKU at this stop wins over ambiguous location-code hits.
      let matchedProductId: number | null = this.productIdOnCurrentStop(scanned, Number(stop.id));
      let loc: LocationScanRow | undefined;
      let matchedBy: "location_code" | "product" | null = null;

      if (matchedProductId != null) {
        loc = this.stopLocation(stop);
        matchedBy = loc ? "product" : null;
      } else {
        loc = this.findLocationByScan(scanned, Number(task.warehouse_id));
        matchedBy = loc ? "location_code" : null;
        if (!loc && this.resolveScannedProduct(scanned, true).productId != null) {
          errorCode = "SCAN_PRODUCT_NOT_AT_STOP";
        }
      }

      if (!errorCode && !loc) errorCode = "LOCATION_UNKNOWN";
      else if (!errorCode && loc && loc.status !== "active") errorCode = "LOCATION_INACTIVE";
      else if (!errorCode && loc && loc.warehouse_id !== Number(task.warehouse_id)) {
        errorCode = "LOCATION_WAREHOUSE_MISMATCH";
      } else if (
        !errorCode &&
        matchedBy !== "product" &&
        loc &&
        stop.location_id != null &&
        loc.id !== Number(stop.location_id)
      ) {
        errorCode = "LOCATION_WRONG";
      } else if (
        !errorCode &&
        matchedBy !== "product" &&
        loc &&
        stop.location_code_snapshot &&
        loc.location_code.toLowerCase() !== String(stop.location_code_snapshot).toLowerCase()
      ) {
        errorCode = "LOCATION_ROUTE_MISMATCH";
      } else if (!errorCode) {
        accepted = true;
      }

      const matchedItem =
        accepted && matchedProductId != null
          ? this.openItemAtStopForProduct(Number(stop.id), matchedProductId)
          : null;

      const response: Record<string, unknown> = {
        accepted,
        errorCode,
        stopId: stop.id,
        locationId: loc?.id ?? null,
        locationCode: loc?.location_code ?? null,
        matchedBy,
        productId: matchedProductId,
        itemId: matchedItem ? Number(matchedItem.id) : null,
        remaining:
          matchedItem != null
            ? Number(matchedItem.required_quantity) -
              Number(matchedItem.picked_quantity) -
              Number(matchedItem.short_quantity)
            : null,
      };

      if (accepted) {
        this.confirmLocationAtStop(Number(stop.id), occurredAt);
      } else {
        this.insertException({
          taskId,
          stopId: Number(stop.id),
          itemId: null,
          exceptionCode: errorCode ?? "wrong_location",
          operatorId: input.operatorId ?? null,
          deviceId: input.deviceId,
          metadata: { scanned },
        });
      }

      const scanId = this.insertScanEvent({
        taskId,
        stopId: Number(stop.id),
        itemId: matchedItem ? Number(matchedItem.id) : null,
        eventType: accepted ? "location_scanned" : "location_rejected",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "scan",
        scannedValue: scanned,
        quantity: null,
        confirmationMethod: null,
        resultStatus: accepted ? "accepted" : "rejected",
        errorCode,
        response,
        occurredAt,
      });

      this.db
        .prepare(
          `INSERT INTO picking_task_events (
             picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          taskId,
          Number(task.outbound_order_id),
          accepted ? "location_scanned" : "location_rejected",
          input.operatorId ?? null,
          errorCode,
          JSON.stringify(response),
          nowIso(),
        );

      return { ...response, scanEventId: scanId, duplicate: false };
    });

    try {
      return run.immediate();
    } catch (err) {
      const again = this.findDuplicate(input.deviceId, input.clientEventId);
      if (again) return { ...this.parseDuplicateResponse(again), duplicate: true };
      throw err;
    }
  }

  scanProduct(input: ScanProductInput): Record<string, unknown> {
    const taskId = validatePositiveInt("taskId", input.taskId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const scanned = input.scannedValue?.trim() ?? "";
    if (!scanned || scanned.length > 200) throw new ValidationError("PRODUCT_UNKNOWN");

    const dup = this.findDuplicate(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDuplicateResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const task = this.tasks.requireTask(taskId);
      if (task.status !== "in_progress") throw new ValidationError("TASK_NOT_IN_PROGRESS");
      this.tasks.assertTaskSnapshotsFresh(task);
      const stop = this.currentStop(taskId);
      const occurredAt = input.occurredAt ?? nowIso();
      let errorCode: string | null = null;
      let item: Record<string, unknown> | null = null;

      const resolved = this.resolveScannedProduct(scanned, Boolean(input.allowReferenceMatch));
      let productId = resolved.productId;
      if (resolved.errorCode) errorCode = resolved.errorCode;

      if (Number(stop.location_confirmed) !== 1) {
        if (productId != null && errorCode == null) {
          const onStop = this.db
            .prepare(
              `SELECT 1 AS ok FROM picking_task_items
               WHERE picking_task_stop_id = ? AND product_id = ? LIMIT 1`,
            )
            .get(Number(stop.id), productId) as { ok: number } | undefined;
          if (!onStop) errorCode = "LOCATION_NOT_CONFIRMED";
          else this.confirmLocationAtStop(Number(stop.id), occurredAt);
        } else if (errorCode == null) {
          errorCode = "LOCATION_NOT_CONFIRMED";
        }
      }

      if (!errorCode && productId != null) {
        const product = this.db
          .prepare(`SELECT id, is_active FROM products WHERE id = ?`)
          .get(productId) as { id: number; is_active: number };
        if (product.is_active !== 1) errorCode = "PRODUCT_ARCHIVED";
        else {
          const candidates = this.db
            .prepare(
              `SELECT * FROM picking_task_items
               WHERE picking_task_stop_id = ? AND product_id = ?
               ORDER BY id`,
            )
            .all(Number(stop.id), productId) as Array<Record<string, unknown>>;
          if (candidates.length === 0) errorCode = "PRODUCT_NOT_IN_STOP";
          else {
            const open = candidates.find(
              (c) => Number(c.picked_quantity) + Number(c.short_quantity) < Number(c.required_quantity),
            );
            if (!open) errorCode = "ITEM_ALREADY_COMPLETE";
            else item = open;
          }
        }
      } else if (!errorCode) {
        errorCode = "PRODUCT_WRONG";
      }

      const accepted = errorCode == null && item != null;
      const response: Record<string, unknown> = {
        accepted,
        errorCode,
        stopId: stop.id,
        itemId: item ? Number(item.id) : null,
        productId,
        batchNo: item ? item.batch_no : null,
        remaining:
          item != null
            ? Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity)
            : null,
        requiresBatchConfirm: item != null && normalizeBatch(item.batch_no as string | null) != null,
      };

      if (!accepted) {
        this.insertException({
          taskId,
          stopId: Number(stop.id),
          itemId: item ? Number(item.id) : null,
          exceptionCode: errorCode ?? "wrong_product",
          operatorId: input.operatorId ?? null,
          deviceId: input.deviceId,
          metadata: { scanned },
        });
      }

      const scanId = this.insertScanEvent({
        taskId,
        stopId: Number(stop.id),
        itemId: item ? Number(item.id) : null,
        eventType: accepted ? "product_scanned" : "product_rejected",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "scan",
        scannedValue: scanned,
        quantity: null,
        confirmationMethod: null,
        resultStatus: accepted ? "accepted" : "rejected",
        errorCode,
        response,
        occurredAt,
      });

      return { ...response, scanEventId: scanId, duplicate: false };
    });

    try {
      return run.immediate();
    } catch (err) {
      const again = this.findDuplicate(input.deviceId, input.clientEventId);
      if (again) return { ...this.parseDuplicateResponse(again), duplicate: true };
      throw err;
    }
  }

  confirmQuantity(input: ConfirmQuantityInput): Record<string, unknown> {
    const taskId = validatePositiveInt("taskId", input.taskId);
    const itemId = validatePositiveInt("itemId", input.itemId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const qty = input.quantity;
    if (!Number.isInteger(qty) || qty <= 0) throw new ValidationError("INVALID_QUANTITY");

    const dup = this.findDuplicate(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDuplicateResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const task = this.tasks.requireTask(taskId);
      if (task.status !== "in_progress") throw new ValidationError("TASK_NOT_IN_PROGRESS");
      this.tasks.assertTaskSnapshotsFresh(task);
      const stop = this.currentStop(taskId);
      if (Number(stop.location_confirmed) !== 1) throw new ValidationError("LOCATION_NOT_CONFIRMED");

      const item = this.db.prepare(`SELECT * FROM picking_task_items WHERE id = ? AND picking_task_id = ?`).get(
        itemId,
        taskId,
      ) as Record<string, unknown> | undefined;
      if (!item) throw new ValidationError("ITEM_NOT_FOUND");
      if (Number(item.picking_task_stop_id) !== Number(stop.id)) {
        throw new ValidationError("ITEM_NOT_IN_CURRENT_STOP");
      }

      const remaining =
        Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity);
      if (qty > remaining) {
        this.insertException({
          taskId,
          stopId: Number(stop.id),
          itemId,
          exceptionCode: "quantity_overpick",
          operatorId: input.operatorId ?? null,
          deviceId: input.deviceId,
          metadata: { qty, remaining },
        });
        const response = { accepted: false, errorCode: "QUANTITY_OVERPICK", remaining };
        const scanId = this.insertScanEvent({
          taskId,
          stopId: Number(stop.id),
          itemId,
          eventType: "quantity_confirmed",
          clientEventId: input.clientEventId,
          deviceId: input.deviceId,
          operatorId: input.operatorId ?? null,
          operatorName: input.operatorName ?? null,
          inputMethod: input.inputMethod ?? "scan",
          scannedValue: null,
          quantity: qty,
          confirmationMethod: input.confirmationMethod ?? "manual",
          resultStatus: "rejected",
          errorCode: "QUANTITY_OVERPICK",
          response,
          occurredAt: input.occurredAt ?? nowIso(),
        });
        return { ...response, scanEventId: scanId, duplicate: false };
      }

      const ts = nowIso();
      // Conditional update prevents concurrent overpick.
      const updated = this.db
        .prepare(
          `UPDATE picking_task_items
           SET picked_quantity = picked_quantity + ?, updated_at = ?
           WHERE id = ?
             AND picked_quantity + short_quantity + ? <= required_quantity`,
        )
        .run(qty, ts, itemId, qty);
      if (updated.changes !== 1) throw new ValidationError("QUANTITY_OVERPICK");

      this.refreshItemStatus(itemId);
      this.recomputeLinePicked(Number(item.outbound_order_line_id));
      this.refreshStopStatus(Number(stop.id));

      const after = this.db.prepare(`SELECT * FROM picking_task_items WHERE id = ?`).get(itemId) as Record<
        string,
        unknown
      >;
      const response = {
        accepted: true,
        errorCode: null,
        itemId,
        pickedQuantity: Number(after.picked_quantity),
        shortQuantity: Number(after.short_quantity),
        requiredQuantity: Number(after.required_quantity),
        remaining:
          Number(after.required_quantity) - Number(after.picked_quantity) - Number(after.short_quantity),
        itemStatus: after.status,
      };

      const scanId = this.insertScanEvent({
        taskId,
        stopId: Number(stop.id),
        itemId,
        eventType: "quantity_confirmed",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "scan",
        scannedValue: null,
        quantity: qty,
        confirmationMethod: input.confirmationMethod ?? "manual",
        resultStatus: "accepted",
        errorCode: null,
        response,
        occurredAt: input.occurredAt ?? nowIso(),
      });

      this.db
        .prepare(
          `INSERT INTO picking_task_events (
             picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
           ) VALUES (?, ?, 'quantity_confirmed', ?, ?, ?, ?)`,
        )
        .run(taskId, Number(task.outbound_order_id), input.operatorId ?? null, `+${qty}`, JSON.stringify(response), ts);

      const advance = this.advanceStopIfComplete(taskId, input.operatorId ?? null);
      return { ...response, scanEventId: scanId, duplicate: false, ...advance };
    });

    try {
      return run.immediate();
    } catch (err) {
      const again = this.findDuplicate(input.deviceId, input.clientEventId);
      if (again) return { ...this.parseDuplicateResponse(again), duplicate: true };
      throw err;
    }
  }

  reportShort(input: ReportShortInput): Record<string, unknown> {
    const taskId = validatePositiveInt("taskId", input.taskId);
    const itemId = validatePositiveInt("itemId", input.itemId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const shortQty = input.shortQuantity;
    if (!Number.isInteger(shortQty) || shortQty <= 0) throw new ValidationError("INVALID_SHORT_QUANTITY");
    if (input.reasonCode === "other" && !input.remark?.trim()) {
      throw new ValidationError("REMARK_REQUIRED");
    }

    const dup = this.findDuplicate(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDuplicateResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const task = this.tasks.requireTask(taskId);
      if (task.status !== "in_progress") throw new ValidationError("TASK_NOT_IN_PROGRESS");
      this.tasks.assertTaskSnapshotsFresh(task);
      const stop = this.currentStop(taskId);
      const item = this.db.prepare(`SELECT * FROM picking_task_items WHERE id = ? AND picking_task_id = ?`).get(
        itemId,
        taskId,
      ) as Record<string, unknown> | undefined;
      if (!item) throw new ValidationError("ITEM_NOT_FOUND");

      const remaining =
        Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity);
      if (shortQty > remaining) throw new ValidationError("SHORT_EXCEEDS_REMAINING");

      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_task_items SET short_quantity = short_quantity + ?, updated_at = ? WHERE id = ?`,
        )
        .run(shortQty, ts, itemId);
      this.refreshItemStatus(itemId);
      this.recomputeLinePicked(Number(item.outbound_order_line_id));
      this.refreshStopStatus(Number(stop.id));

      this.insertException({
        taskId,
        stopId: Number(stop.id),
        itemId,
        exceptionCode: "short_pick",
        reasonCode: input.reasonCode,
        shortQuantity: shortQty,
        remark: input.remark ?? null,
        operatorId: input.operatorId ?? null,
        deviceId: input.deviceId,
      });

      const after = this.db.prepare(`SELECT * FROM picking_task_items WHERE id = ?`).get(itemId) as Record<
        string,
        unknown
      >;
      const response = {
        accepted: true,
        itemId,
        shortQuantity: Number(after.short_quantity),
        pickedQuantity: Number(after.picked_quantity),
        remaining:
          Number(after.required_quantity) - Number(after.picked_quantity) - Number(after.short_quantity),
        itemStatus: after.status,
      };

      const scanId = this.insertScanEvent({
        taskId,
        stopId: Number(stop.id),
        itemId,
        eventType: "short_pick_reported",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "manual",
        scannedValue: null,
        quantity: shortQty,
        confirmationMethod: "manual",
        resultStatus: "accepted",
        errorCode: null,
        response,
        occurredAt: input.occurredAt ?? nowIso(),
      });

      this.db
        .prepare(
          `INSERT INTO picking_task_events (
             picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
           ) VALUES (?, ?, 'short_pick_reported', ?, ?, ?, ?)`,
        )
        .run(
          taskId,
          Number(task.outbound_order_id),
          input.operatorId ?? null,
          input.reasonCode,
          JSON.stringify(response),
          ts,
        );

      let reallocationRequestId: number | null = null;
      try {
        const sourceType =
          input.reasonCode === "location_empty"
            ? "location_empty"
            : input.reasonCode === "damaged"
              ? "stock_damaged"
              : input.reasonCode === "batch_mismatch"
                ? "batch_mismatch"
                : "short_pick";
        const created = new DynamicReallocationService(this.db).createRequest({
          sourceType,
          outboundOrderId: Number(task.outbound_order_id),
          outboundOrderLineId: Number(item.outbound_order_line_id),
          pickingTaskId: taskId,
          pickingTaskItemId: itemId,
          originalAllocationId: Number(item.allocation_id),
          reasonCode: input.reasonCode,
          actor: input.operatorId ?? null,
          source: "short_pick_auto",
        });
        reallocationRequestId = created.requestId;
      } catch {
        // Request may be skipped if recovery_quantity is already covered.
      }

      const advance = this.advanceStopIfComplete(taskId, input.operatorId ?? null);
      return { ...response, scanEventId: scanId, duplicate: false, reallocationRequestId, ...advance };
    });

    try {
      return run.immediate();
    } catch (err) {
      const again = this.findDuplicate(input.deviceId, input.clientEventId);
      if (again) return { ...this.parseDuplicateResponse(again), duplicate: true };
      throw err;
    }
  }

  private stopItemsComplete(stopId: number): boolean {
    const items = this.db
      .prepare(`SELECT * FROM picking_task_items WHERE picking_task_stop_id = ?`)
      .all(stopId) as Array<Record<string, unknown>>;
    if (items.length === 0) return false;
    return items.every(
      (item) =>
        Number(item.picked_quantity) + Number(item.short_quantity) === Number(item.required_quantity),
    );
  }

  /** Advance to the next route stop when every item at the current stop is fully picked or shorted. */
  private advanceStopIfComplete(taskId: number, actor?: string | null): Record<string, unknown> {
    const id = validatePositiveInt("taskId", taskId);
    const task = this.tasks.requireTask(id);
    if (task.status !== "in_progress") return { stopAdvanced: false };
    const stop = this.currentStop(id);
    this.refreshStopStatus(Number(stop.id));
    if (!this.stopItemsComplete(Number(stop.id))) return { stopAdvanced: false };

    const next = this.db
      .prepare(
        `SELECT * FROM picking_task_stops
         WHERE picking_task_id = ? AND sequence_no > ? AND status IN ('pending','blocked')
         ORDER BY sequence_no LIMIT 1`,
      )
      .get(id, Number(stop.sequence_no)) as Record<string, unknown> | undefined;
    const ts = nowIso();
    if (next) {
      this.db
        .prepare(
          `UPDATE picking_task_stops SET status = 'active', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
        )
        .run(ts, ts, Number(next.id));
      this.db
        .prepare(`UPDATE picking_tasks SET current_stop_sequence = ?, updated_at = ? WHERE id = ?`)
        .run(Number(next.sequence_no), ts, id);
    }
    this.db
      .prepare(
        `INSERT INTO picking_task_events (
           picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
         ) VALUES (?, ?, 'stop_completed', ?, ?, ?, ?)`,
      )
      .run(
        id,
        Number(task.outbound_order_id),
        actor ?? null,
        `stop ${String(stop.sequence_no)}`,
        JSON.stringify({ stopId: stop.id, nextStopId: next?.id ?? null, auto: true }),
        ts,
      );
    return {
      stopAdvanced: true,
      completedStopId: stop.id,
      nextStopId: next?.id ?? null,
      done: !next,
    };
  }

  completeStop(taskId: number, actor?: string | null): Record<string, unknown> {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => {
      const task = this.tasks.requireTask(id);
      if (task.status !== "in_progress") throw new ValidationError("TASK_NOT_IN_PROGRESS");
      const stop = this.currentStop(id);
      const items = this.db
        .prepare(`SELECT * FROM picking_task_items WHERE picking_task_stop_id = ?`)
        .all(Number(stop.id)) as Array<Record<string, unknown>>;
      for (const item of items) {
        if (Number(item.picked_quantity) + Number(item.short_quantity) !== Number(item.required_quantity)) {
          throw new ValidationError("STOP_ITEMS_INCOMPLETE");
        }
      }
      const advanced = this.advanceStopIfComplete(id, actor);
      if (!advanced.stopAdvanced) throw new ValidationError("STOP_ITEMS_INCOMPLETE");
      return advanced;
    });
    return run.immediate();
  }

  skipStop(taskId: number, reason: string, actor?: string | null): Record<string, unknown> {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => {
      const task = this.tasks.requireTask(id);
      if (Number(task.allow_skip_stop) !== 1) throw new ValidationError("SKIP_NOT_ALLOWED");
      if (task.status !== "in_progress") throw new ValidationError("TASK_NOT_IN_PROGRESS");
      const stop = this.currentStop(id);
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_task_stops
           SET status = 'skipped', skipped_at = ?, skip_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(ts, reason, ts, Number(stop.id));
      const next = this.db
        .prepare(
          `SELECT * FROM picking_task_stops
           WHERE picking_task_id = ? AND sequence_no > ?
           ORDER BY sequence_no LIMIT 1`,
        )
        .get(id, Number(stop.sequence_no)) as Record<string, unknown> | undefined;
      if (next) {
        this.db
          .prepare(
            `UPDATE picking_task_stops SET status = 'active', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
          )
          .run(ts, ts, Number(next.id));
        this.db
          .prepare(`UPDATE picking_tasks SET current_stop_sequence = ?, updated_at = ? WHERE id = ?`)
          .run(Number(next.sequence_no), ts, id);
      }
      this.db
        .prepare(
          `INSERT INTO picking_task_events (
             picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
           ) VALUES (?, ?, 'stop_skipped', ?, ?, ?, ?)`,
        )
        .run(id, Number(task.outbound_order_id), actor ?? null, reason, JSON.stringify({ stopId: stop.id }), ts);
      return { skippedStopId: stop.id, nextStopId: next?.id ?? null };
    });
    return run.immediate();
  }

  /**
   * Finish a picking task. Remaining unpicked qty is recorded as insufficient_stock
   * short-picks (no on_hand change) so the order can move to partially_picked / picked.
   */
  closeTask(input: {
    taskId: number;
    actor?: string | null;
    deviceId?: string | null;
    recordRemainingAsShortage?: boolean;
  }): { status: string; shortageItems: Array<{ itemId: number; shortQuantity: number; productId: number }> } {
    const taskId = validatePositiveInt("taskId", input.taskId);
    const recordShortage = input.recordRemainingAsShortage !== false;
    const run = this.db.transaction(() => {
      const task = this.tasks.requireTask(taskId);
      if (["stale", "conflict"].includes(String(task.status))) {
        throw new ValidationError("TASK_STALE");
      }
      if (["completed", "completed_with_shortage"].includes(String(task.status))) {
        throw new ValidationError("TASK_ALREADY_COMPLETED");
      }
      if (task.status === "assigned" || task.status === "created") {
        throw new ValidationError("TASK_NOT_STARTED");
      }
      if (task.status !== "in_progress" && task.status !== "paused") {
        throw new ValidationError("TASK_NOT_COMPLETABLE");
      }
      const deviceId =
        (input.deviceId && input.deviceId.trim()) ||
        (task.assigned_device_id != null ? String(task.assigned_device_id) : "desktop");
      const shortageItems: Array<{ itemId: number; shortQuantity: number; productId: number }> = [];
      if (recordShortage) {
        const items = this.db
          .prepare(`SELECT * FROM picking_task_items WHERE picking_task_id = ?`)
          .all(taskId) as Array<Record<string, unknown>>;
        const ts = nowIso();
        for (const item of items) {
          const remaining =
            Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity);
          if (remaining <= 0) continue;
          const itemId = Number(item.id);
          this.db
            .prepare(
              `UPDATE picking_task_items SET short_quantity = short_quantity + ?, updated_at = ? WHERE id = ?`,
            )
            .run(remaining, ts, itemId);
          this.refreshItemStatus(itemId);
          this.recomputeLinePicked(Number(item.outbound_order_line_id));
          this.refreshStopStatus(Number(item.picking_task_stop_id));
          this.insertException({
            taskId,
            stopId: Number(item.picking_task_stop_id),
            itemId,
            exceptionCode: "short_pick",
            reasonCode: "insufficient_stock",
            shortQuantity: remaining,
            remark: "complete_task_insufficient_stock",
            operatorId: input.actor ?? null,
            deviceId,
            metadata: { source: "complete_task" },
          });
          shortageItems.push({
            itemId,
            shortQuantity: remaining,
            productId: Number(item.product_id),
          });
        }
        if (shortageItems.length > 0) {
          this.db
            .prepare(
              `INSERT INTO picking_task_events (
                 picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
               ) VALUES (?, ?, 'shortage_recorded_on_complete', ?, ?, ?, ?)`,
            )
            .run(
              taskId,
              Number(task.outbound_order_id),
              input.actor ?? null,
              `insufficient_stock x${shortageItems.length}`,
              JSON.stringify({ shortageItems }),
              ts,
            );
        }
      }
      const result = this.tasks.finalizeCompletion(taskId, input.actor ?? null);
      return { status: result.status, shortageItems };
    });
    return run.immediate();
  }
}
