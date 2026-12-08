import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError, validatePositiveInt } from "../../db/validation.js";
import { DynamicReallocationService } from "../reallocation/DynamicReallocationService.js";
import { WaveTaskService } from "./WaveTaskService.js";

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeBatch(value: string | null | undefined): string | null {
  if (value == null) return null;
  const t = value.trim();
  return t.length === 0 ? null : t;
}

/**
 * Stage 19.5 wave scan execution.
 * Batch: pick → pool; sortation → order picked_quantity.
 * Cluster: pick into order container → order picked_quantity.
 * Idempotent via (device_id, client_event_id).
 */
export class WavePickingExecutionService {
  private readonly tasks: WaveTaskService;

  constructor(private readonly db: SqliteDatabase) {
    this.tasks = new WaveTaskService(db);
  }

  private findScanDup(deviceId: string, clientEventId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT * FROM picking_wave_scan_events WHERE device_id = ? AND client_event_id = ?`)
      .get(deviceId, clientEventId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  private findSortDup(deviceId: string, clientEventId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT * FROM picking_sortation_events WHERE device_id = ? AND client_event_id = ?`)
      .get(deviceId, clientEventId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  private parseDupResponse(row: Record<string, unknown>): Record<string, unknown> {
    if (row.response_json && typeof row.response_json === "string") {
      try {
        return JSON.parse(row.response_json) as Record<string, unknown>;
      } catch {
        /* fall through */
      }
    }
    return { duplicate: true, resultStatus: row.result_status, errorCode: row.error_code, scanEventId: row.id };
  }

  private insertScanEvent(input: {
    waveId: number;
    stopId: number | null;
    itemId: number | null;
    containerId: number | null;
    eventType: string;
    clientEventId: string;
    deviceId: string;
    operatorId: string | null;
    operatorName: string | null;
    inputMethod: string;
    scannedValue: string | null;
    quantity: number | null;
    resultStatus: "accepted" | "rejected" | "duplicate";
    errorCode: string | null;
    response: Record<string, unknown>;
    occurredAt: string;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO picking_wave_scan_events (
           wave_id, wave_stop_id, wave_item_id, container_id, event_type,
           client_event_id, device_id, operator_id, operator_name, input_method,
           scanned_value, quantity, result_status, error_code, response_json, occurred_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.waveId,
        input.stopId,
        input.itemId,
        input.containerId,
        input.eventType,
        input.clientEventId,
        input.deviceId,
        input.operatorId,
        input.operatorName,
        input.inputMethod,
        input.scannedValue,
        input.quantity,
        input.resultStatus,
        input.errorCode,
        JSON.stringify(input.response),
        input.occurredAt,
        nowIso(),
      );
    return Number(res.lastInsertRowid);
  }

  private writeEvent(
    waveId: number,
    eventType: string,
    actor: string | null,
    message: string | null,
    metadata?: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO picking_wave_events (wave_id, event_type, actor, message, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(waveId, eventType, actor, message, metadata ? JSON.stringify(metadata) : null, nowIso());
  }

  private insertException(waveId: number, code: string, opts?: {
    stopId?: number | null;
    itemId?: number | null;
    remark?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO picking_wave_exceptions (
           wave_id, wave_stop_id, wave_item_id, exception_code, reason_code, remark, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, NULL, ?, NULL, ?)`,
      )
      .run(waveId, opts?.stopId ?? null, opts?.itemId ?? null, code, opts?.remark ?? null, nowIso());
  }

  private assertDevice(wave: Record<string, unknown>, deviceId: string): void {
    if (String(wave.assigned_device_id) !== deviceId) {
      throw new ValidationError("device_unauthorized");
    }
  }

  private currentStop(waveId: number): Record<string, unknown> {
    const stop =
      (this.db
        .prepare(
          `SELECT * FROM picking_wave_stops WHERE wave_id = ? AND status = 'active' ORDER BY sequence_no LIMIT 1`,
        )
        .get(waveId) as Record<string, unknown> | undefined) ??
      (this.db
        .prepare(
          `SELECT * FROM picking_wave_stops WHERE wave_id = ? AND status = 'pending' ORDER BY sequence_no LIMIT 1`,
        )
        .get(waveId) as Record<string, unknown> | undefined);
    if (!stop) throw new ValidationError("NO_ACTIVE_STOP");
    return stop;
  }

  private recomputeOrderLinePicked(lineId: number, waveId: number): void {
    // Sum across wave items for this line (wave is the source of truth for wave picks).
    // Also include single-order picking_task_items if any — for isolation we only sum wave items here
    // plus any existing non-wave picks already on the line.
    const waveAgg = this.db
      .prepare(
        `SELECT COALESCE(SUM(picked_quantity),0) AS picked, COALESCE(SUM(short_quantity),0) AS short
         FROM picking_wave_task_items WHERE outbound_order_line_id = ? AND wave_id = ?`,
      )
      .get(lineId, waveId) as { picked: number; short: number };
    const taskAgg = this.db
      .prepare(
        `SELECT COALESCE(SUM(picked_quantity),0) AS picked, COALESCE(SUM(short_quantity),0) AS short
         FROM picking_task_items WHERE outbound_order_line_id = ?`,
      )
      .get(lineId) as { picked: number; short: number };
    this.db
      .prepare(
        `UPDATE outbound_order_items
         SET picked_quantity = ?, short_quantity = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(waveAgg.picked + taskAgg.picked, waveAgg.short + taskAgg.short, nowIso(), lineId);
  }

  private refreshItemStatus(itemId: number): void {
    const item = this.db.prepare(`SELECT * FROM picking_wave_task_items WHERE id = ?`).get(itemId) as Record<
      string,
      unknown
    >;
    const req = Number(item.required_quantity);
    const picked = Number(item.picked_quantity);
    const short = Number(item.short_quantity);
    let status = "pending";
    if (picked + short >= req && short > 0) status = "short";
    else if (picked >= req) status = String(item.status) === "sorted" ? "sorted" : "picked";
    else if (picked > 0 || short > 0) status = "in_progress";
    this.db
      .prepare(`UPDATE picking_wave_task_items SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, nowIso(), itemId);
  }

  private refreshStopStatus(stopId: number): void {
    const stop = this.db.prepare(`SELECT * FROM picking_wave_stops WHERE id = ?`).get(stopId) as Record<
      string,
      unknown
    >;
    const items = this.db
      .prepare(
        `SELECT required_quantity, picked_quantity, short_quantity FROM picking_wave_task_items WHERE wave_stop_id = ?`,
      )
      .all(stopId) as Array<Record<string, unknown>>;
    if (items.length === 0) return;
    const allDone = items.every(
      (i) => Number(i.picked_quantity) + Number(i.short_quantity) === Number(i.required_quantity),
    );
    const anyShort = items.some((i) => Number(i.short_quantity) > 0);
    const anyProgress = items.some((i) => Number(i.picked_quantity) > 0 || Number(i.short_quantity) > 0);
    const ts = nowIso();
    if (allDone) {
      // Batch: only auto-complete when pools for this stop are fully sorted (or no pool).
      const unsorted = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM picking_wave_picked_pools
           WHERE wave_stop_id = ? AND sorted_total < picked_total`,
        )
        .get(stopId) as { c: number };
      if (unsorted.c > 0) {
        if (anyProgress) {
          this.db
            .prepare(
              `UPDATE picking_wave_stops SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'`,
            )
            .run(ts, stopId);
        }
        return;
      }
      this.db
        .prepare(
          `UPDATE picking_wave_stops
           SET status = ?, completed_at = COALESCE(completed_at, ?), updated_at = ?
           WHERE id = ?`,
        )
        .run(anyShort ? "partially_completed" : "completed", ts, ts, stopId);
      const next = this.db
        .prepare(
          `SELECT id FROM picking_wave_stops WHERE wave_id = ? AND status = 'pending' ORDER BY sequence_no LIMIT 1`,
        )
        .get(Number(stop.wave_id)) as { id: number } | undefined;
      if (next) {
        this.db
          .prepare(
            `UPDATE picking_wave_stops SET status = 'active', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
          )
          .run(ts, ts, next.id);
      }
    } else if (anyProgress) {
      this.db
        .prepare(
          `UPDATE picking_wave_stops SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'`,
        )
        .run(ts, stopId);
    }
  }

  scanLocation(input: {
    waveId: number;
    scannedValue: string;
    clientEventId: string;
    deviceId: string;
    operatorId?: string | null;
    operatorName?: string | null;
    occurredAt?: string | null;
    inputMethod?: string;
  }): Record<string, unknown> {
    const waveId = validatePositiveInt("waveId", input.waveId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const scanned = input.scannedValue?.trim() ?? "";
    if (!scanned) throw new ValidationError("LOCATION_UNKNOWN");

    const dup = this.findScanDup(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDupResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const wave = this.tasks.requireWave(waveId);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      this.tasks.assertSnapshotsFresh(waveId);
      this.assertDevice(wave, input.deviceId);

      const stop = this.currentStop(waveId);
      const occurredAt = input.occurredAt ?? nowIso();
      let errorCode: string | null = null;
      let accepted = false;

      const loc = this.db
        .prepare(
          `SELECT id, location_code, status, warehouse_id FROM locations WHERE location_code = ? COLLATE NOCASE`,
        )
        .get(scanned) as
        | { id: number; location_code: string; status: string; warehouse_id: number }
        | undefined;

      if (!loc || loc.status !== "active") {
        errorCode = "wrong_location";
      } else if (
        stop.location_id != null &&
        Number(stop.location_id) !== loc.id &&
        String(stop.location_code_snapshot ?? "").toLowerCase() !== loc.location_code.toLowerCase()
      ) {
        errorCode = "wrong_location";
      } else if (
        stop.location_id == null &&
        String(stop.location_code_snapshot ?? "").toLowerCase() !== loc.location_code.toLowerCase()
      ) {
        errorCode = "wrong_location";
      } else {
        accepted = true;
        this.db
          .prepare(
            `UPDATE picking_wave_stops
             SET location_confirmed = 1, status = 'active', started_at = COALESCE(started_at, ?), updated_at = ?
             WHERE id = ?`,
          )
          .run(occurredAt, nowIso(), Number(stop.id));
      }

      const response = {
        accepted,
        errorCode,
        stopId: Number(stop.id),
        locationId: loc?.id ?? null,
        waveType: wave.wave_type,
      };
      this.insertScanEvent({
        waveId,
        stopId: Number(stop.id),
        itemId: null,
        containerId: null,
        eventType: "location_scan",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "scan",
        scannedValue: scanned,
        quantity: null,
        resultStatus: accepted ? "accepted" : "rejected",
        errorCode,
        response,
        occurredAt,
      });
      if (!accepted) {
        this.insertException(waveId, errorCode ?? "wrong_location", { stopId: Number(stop.id) });
      }
      return response;
    });
    return run();
  }

  scanProduct(input: {
    waveId: number;
    scannedValue: string;
    clientEventId: string;
    deviceId: string;
    operatorId?: string | null;
    operatorName?: string | null;
    occurredAt?: string | null;
    inputMethod?: string;
  }): Record<string, unknown> {
    const waveId = validatePositiveInt("waveId", input.waveId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const scanned = input.scannedValue?.trim() ?? "";
    if (!scanned) throw new ValidationError("PRODUCT_UNKNOWN");

    const dup = this.findScanDup(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDupResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const wave = this.tasks.requireWave(waveId);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      this.tasks.assertSnapshotsFresh(waveId);
      this.assertDevice(wave, input.deviceId);

      const stop = this.currentStop(waveId);
      if (Number(stop.location_confirmed) !== 1) throw new ValidationError("LOCATION_NOT_CONFIRMED");

      const occurredAt = input.occurredAt ?? nowIso();
      const items = this.db
        .prepare(
          `SELECT * FROM picking_wave_task_items
           WHERE wave_stop_id = ? AND picked_quantity + short_quantity < required_quantity
           ORDER BY id`,
        )
        .all(Number(stop.id)) as Array<Record<string, unknown>>;

      const match = items.filter((it) => {
        const barcode = it.barcode_snapshot != null ? String(it.barcode_snapshot) : "";
        const ref = it.product_reference_snapshot != null ? String(it.product_reference_snapshot) : "";
        return (
          barcode.toLowerCase() === scanned.toLowerCase() ||
          ref.toLowerCase() === scanned.toLowerCase()
        );
      });

      let errorCode: string | null = null;
      let accepted = false;
      let matchedItems: Array<Record<string, unknown>> = [];

      if (match.length === 0) {
        errorCode = "wrong_product";
      } else {
        accepted = true;
        matchedItems = match;
      }

      const totalRequired = match.reduce(
        (s, it) => s + (Number(it.required_quantity) - Number(it.picked_quantity) - Number(it.short_quantity)),
        0,
      );

      const response = {
        accepted,
        errorCode,
        stopId: Number(stop.id),
        matchedItemIds: matchedItems.map((m) => Number(m.id)),
        orderBreakdown: matchedItems.map((m) => ({
          itemId: Number(m.id),
          orderId: Number(m.outbound_order_id),
          remaining:
            Number(m.required_quantity) - Number(m.picked_quantity) - Number(m.short_quantity),
          batchNo: m.batch_no,
        })),
        waveDemandTotal: totalRequired,
        waveType: wave.wave_type,
      };

      this.insertScanEvent({
        waveId,
        stopId: Number(stop.id),
        itemId: matchedItems[0] ? Number(matchedItems[0].id) : null,
        containerId: null,
        eventType: "product_scan",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "scan",
        scannedValue: scanned,
        quantity: null,
        resultStatus: accepted ? "accepted" : "rejected",
        errorCode,
        response,
        occurredAt,
      });
      if (!accepted) {
        this.insertException(waveId, errorCode ?? "wrong_product", { stopId: Number(stop.id) });
      }
      return response;
    });
    return run();
  }

  scanContainer(input: {
    waveId: number;
    scannedValue: string;
    outboundOrderId?: number | null;
    clientEventId: string;
    deviceId: string;
    operatorId?: string | null;
    operatorName?: string | null;
    occurredAt?: string | null;
    inputMethod?: string;
  }): Record<string, unknown> {
    const waveId = validatePositiveInt("waveId", input.waveId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const scanned = input.scannedValue?.trim() ?? "";
    if (!scanned) throw new ValidationError("CONTAINER_UNKNOWN");

    const dup = this.findScanDup(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDupResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const wave = this.tasks.requireWave(waveId);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      this.assertDevice(wave, input.deviceId);

      const occurredAt = input.occurredAt ?? nowIso();
      const container = this.db
        .prepare(
          `SELECT * FROM picking_wave_containers WHERE wave_id = ? AND container_code = ? COLLATE NOCASE`,
        )
        .get(waveId, scanned) as Record<string, unknown> | undefined;

      let errorCode: string | null = null;
      let accepted = false;

      if (!container) {
        errorCode = "wrong_container";
      } else if (["closed", "blocked"].includes(String(container.status))) {
        errorCode = "container_already_assigned";
      } else if (
        input.outboundOrderId != null &&
        Number(container.outbound_order_id) !== input.outboundOrderId
      ) {
        errorCode = "wrong_container";
      } else {
        accepted = true;
        if (String(container.status) === "assigned") {
          this.db
            .prepare(`UPDATE picking_wave_containers SET status = 'in_use', updated_at = ? WHERE id = ?`)
            .run(nowIso(), Number(container.id));
        }
      }

      const response = {
        accepted,
        errorCode,
        containerId: container ? Number(container.id) : null,
        outboundOrderId: container ? Number(container.outbound_order_id) : null,
        waveType: wave.wave_type,
      };
      this.insertScanEvent({
        waveId,
        stopId: null,
        itemId: null,
        containerId: container ? Number(container.id) : null,
        eventType: "container_scan",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "scan",
        scannedValue: scanned,
        quantity: null,
        resultStatus: accepted ? "accepted" : "rejected",
        errorCode,
        response,
        occurredAt,
      });
      if (accepted) {
        this.writeEvent(waveId, "container_scanned", input.operatorId ?? null, scanned, response);
      } else {
        this.insertException(waveId, errorCode ?? "wrong_container");
      }
      return response;
    });
    return run();
  }

  /**
   * Batch: adds to picked pool only (does NOT bump order picked_quantity).
   * Cluster: requires containerId; bumps that order's item picked_quantity.
   */
  confirmPick(input: {
    waveId: number;
    quantity: number;
    productId?: number | null;
    batchNo?: string | null;
    containerId?: number | null;
    itemIds?: number[] | null;
    clientEventId: string;
    deviceId: string;
    operatorId?: string | null;
    operatorName?: string | null;
    occurredAt?: string | null;
    inputMethod?: string;
  }): Record<string, unknown> {
    const waveId = validatePositiveInt("waveId", input.waveId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }
    const qty = validatePositiveInt("quantity", input.quantity);

    const dup = this.findScanDup(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDupResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const wave = this.tasks.requireWave(waveId);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      this.tasks.assertSnapshotsFresh(waveId);
      this.assertDevice(wave, input.deviceId);

      const stop = this.currentStop(waveId);
      if (Number(stop.location_confirmed) !== 1) throw new ValidationError("LOCATION_NOT_CONFIRMED");

      const waveType = String(wave.wave_type);
      const occurredAt = input.occurredAt ?? nowIso();
      const batchNo = normalizeBatch(input.batchNo);

      let items = this.db
        .prepare(
          `SELECT * FROM picking_wave_task_items
           WHERE wave_stop_id = ? AND picked_quantity + short_quantity < required_quantity
           ORDER BY id`,
        )
        .all(Number(stop.id)) as Array<Record<string, unknown>>;

      if (input.productId != null) {
        items = items.filter((i) => Number(i.product_id) === input.productId);
      }
      if (batchNo != null) {
        items = items.filter((i) => normalizeBatch(i.batch_no as string | null) === batchNo);
      }
      if (input.itemIds?.length) {
        const set = new Set(input.itemIds);
        items = items.filter((i) => set.has(Number(i.id)));
      }
      if (items.length === 0) throw new ValidationError("NO_MATCHING_ITEMS");

      const headItem = items[0]!;
      const productId = Number(headItem.product_id);
      if (items.some((i) => Number(i.product_id) !== productId)) {
        throw new ValidationError("PRODUCT_MIXED");
      }

      const demand = items.reduce(
        (s, i) => s + (Number(i.required_quantity) - Number(i.picked_quantity) - Number(i.short_quantity)),
        0,
      );

      if (waveType === "batch" || waveType === "manual") {
        // Treat manual like batch for pool/sortation unless containers exist
        if (qty > demand) {
          this.insertException(waveId, "quantity_overpick", { stopId: Number(stop.id) });
          const response = { accepted: false, errorCode: "quantity_overpick", demand };
          this.insertScanEvent({
            waveId,
            stopId: Number(stop.id),
            itemId: Number(headItem.id),
            containerId: null,
            eventType: "quantity_confirm",
            clientEventId: input.clientEventId,
            deviceId: input.deviceId,
            operatorId: input.operatorId ?? null,
            operatorName: input.operatorName ?? null,
            inputMethod: input.inputMethod ?? "scan",
            scannedValue: null,
            quantity: qty,
            resultStatus: "rejected",
            errorCode: "quantity_overpick",
            response,
            occurredAt,
          });
          return response;
        }

        const existing = this.db
          .prepare(
            `SELECT * FROM picking_wave_picked_pools
             WHERE wave_id = ? AND wave_stop_id = ? AND product_id = ? AND ifnull(batch_no,'') = ifnull(?, '')`,
          )
          .get(waveId, Number(stop.id), productId, batchNo) as Record<string, unknown> | undefined;

        let poolId: number;
        if (existing) {
          this.db
            .prepare(
              `UPDATE picking_wave_picked_pools
               SET picked_total = picked_total + ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(qty, nowIso(), Number(existing.id));
          poolId = Number(existing.id);
        } else {
          const res = this.db
            .prepare(
              `INSERT INTO picking_wave_picked_pools (
                 wave_id, wave_stop_id, location_id, product_id, batch_no,
                 picked_total, sorted_total, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
            )
            .run(
              waveId,
              Number(stop.id),
              stop.location_id != null ? Number(stop.location_id) : null,
              productId,
              batchNo,
              qty,
              nowIso(),
              nowIso(),
            );
          poolId = Number(res.lastInsertRowid);
        }

        // Do NOT increase order picked_quantity here.
        const response = {
          accepted: true,
          errorCode: null,
          poolId,
          pickedToPool: qty,
          orderPickedIncreased: false,
          remainingToSort: null as number | null,
          waveType,
        };
        const pool = this.db.prepare(`SELECT * FROM picking_wave_picked_pools WHERE id = ?`).get(poolId) as Record<
          string,
          unknown
        >;
        response.remainingToSort = Number(pool.picked_total) - Number(pool.sorted_total);

        this.insertScanEvent({
          waveId,
          stopId: Number(stop.id),
          itemId: Number(headItem.id),
          containerId: null,
          eventType: "quantity_confirm",
          clientEventId: input.clientEventId,
          deviceId: input.deviceId,
          operatorId: input.operatorId ?? null,
          operatorName: input.operatorName ?? null,
          inputMethod: input.inputMethod ?? "scan",
          scannedValue: null,
          quantity: qty,
          resultStatus: "accepted",
          errorCode: null,
          response,
          occurredAt,
        });
        this.writeEvent(waveId, "wave_pick_confirmed", input.operatorId ?? null, "Batch pick to pool", response);
        return response;
      }

      // Cluster: must put into correct order container
      if (input.containerId == null) throw new ValidationError("CONTAINER_REQUIRED");
      const containerId = validatePositiveInt("containerId", input.containerId);
      const container = this.db
        .prepare(`SELECT * FROM picking_wave_containers WHERE id = ? AND wave_id = ?`)
        .get(containerId, waveId) as Record<string, unknown> | undefined;
      if (!container) throw new ValidationError("wrong_container");
      if (["closed", "blocked"].includes(String(container.status))) {
        throw new ValidationError("container_already_assigned");
      }

      const orderId = Number(container.outbound_order_id);
      const orderItems = items.filter((i) => Number(i.outbound_order_id) === orderId);
      if (orderItems.length === 0) throw new ValidationError("wrong_container");
      const orderHead = orderItems[0]!;

      const remaining = orderItems.reduce(
        (s, i) => s + (Number(i.required_quantity) - Number(i.picked_quantity) - Number(i.short_quantity)),
        0,
      );
      if (qty > remaining) {
        this.insertException(waveId, "quantity_overpick", { stopId: Number(stop.id) });
        const response = { accepted: false, errorCode: "quantity_overpick", remaining };
        this.insertScanEvent({
          waveId,
          stopId: Number(stop.id),
          itemId: Number(orderHead.id),
          containerId,
          eventType: "quantity_confirm",
          clientEventId: input.clientEventId,
          deviceId: input.deviceId,
          operatorId: input.operatorId ?? null,
          operatorName: input.operatorName ?? null,
          inputMethod: input.inputMethod ?? "scan",
          scannedValue: null,
          quantity: qty,
          resultStatus: "rejected",
          errorCode: "quantity_overpick",
          response,
          occurredAt,
        });
        return response;
      }

      let left = qty;
      for (const it of orderItems) {
        if (left <= 0) break;
        const room =
          Number(it.required_quantity) - Number(it.picked_quantity) - Number(it.short_quantity);
        const take = Math.min(room, left);
        this.db
          .prepare(
            `UPDATE picking_wave_task_items
             SET picked_quantity = picked_quantity + ?, container_id = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(take, containerId, nowIso(), Number(it.id));
        this.refreshItemStatus(Number(it.id));
        this.recomputeOrderLinePicked(Number(it.outbound_order_line_id), waveId);
        left -= take;
      }

      if (String(container.status) === "assigned") {
        this.db
          .prepare(`UPDATE picking_wave_containers SET status = 'in_use', updated_at = ? WHERE id = ?`)
          .run(nowIso(), containerId);
      }

      this.refreshStopStatus(Number(stop.id));
      const response = {
        accepted: true,
        errorCode: null,
        orderId,
        containerId,
        pickedQuantity: qty,
        orderPickedIncreased: true,
        waveType,
      };
      this.insertScanEvent({
        waveId,
        stopId: Number(stop.id),
        itemId: Number(orderHead.id),
        containerId,
        eventType: "quantity_confirm",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: input.inputMethod ?? "scan",
        scannedValue: null,
        quantity: qty,
        resultStatus: "accepted",
        errorCode: null,
        response,
        occurredAt,
      });
      this.writeEvent(waveId, "wave_pick_confirmed", input.operatorId ?? null, "Cluster pick", response);
      return response;
    });
    return run();
  }

  confirmSort(input: {
    waveId: number;
    poolId: number;
    waveItemId: number;
    quantity: number;
    containerId?: number | null;
    clientEventId: string;
    deviceId: string;
    operatorId?: string | null;
    occurredAt?: string | null;
  }): Record<string, unknown> {
    const waveId = validatePositiveInt("waveId", input.waveId);
    const poolId = validatePositiveInt("poolId", input.poolId);
    const waveItemId = validatePositiveInt("waveItemId", input.waveItemId);
    const qty = validatePositiveInt("quantity", input.quantity);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }

    const dup = this.findSortDup(input.deviceId, input.clientEventId);
    if (dup) {
      return {
        duplicate: true,
        sortationEventId: dup.id,
        accepted: true,
      };
    }

    const run = this.db.transaction(() => {
      const wave = this.tasks.requireWave(waveId);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      this.tasks.assertSnapshotsFresh(waveId);
      this.assertDevice(wave, input.deviceId);
      if (String(wave.wave_type) === "cluster") {
        throw new ValidationError("SORTATION_NOT_FOR_CLUSTER");
      }

      const pool = this.db.prepare(`SELECT * FROM picking_wave_picked_pools WHERE id = ? AND wave_id = ?`).get(
        poolId,
        waveId,
      ) as Record<string, unknown> | undefined;
      if (!pool) throw new ValidationError("POOL_NOT_FOUND");

      const remaining = Number(pool.picked_total) - Number(pool.sorted_total);
      if (qty > remaining) {
        this.insertException(waveId, "quantity_oversort");
        throw new ValidationError("quantity_oversort");
      }

      const item = this.db
        .prepare(`SELECT * FROM picking_wave_task_items WHERE id = ? AND wave_id = ?`)
        .get(waveItemId, waveId) as Record<string, unknown> | undefined;
      if (!item) throw new ValidationError("ITEM_NOT_FOUND");
      if (Number(item.product_id) !== Number(pool.product_id)) {
        throw new ValidationError("wrong_product");
      }

      const itemRoom =
        Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity);
      if (qty > itemRoom) throw new ValidationError("quantity_oversort");

      let containerId = input.containerId ?? null;
      if (containerId != null) {
        const c = this.db
          .prepare(`SELECT * FROM picking_wave_containers WHERE id = ? AND wave_id = ?`)
          .get(containerId, waveId) as Record<string, unknown> | undefined;
        if (!c || Number(c.outbound_order_id) !== Number(item.outbound_order_id)) {
          throw new ValidationError("wrong_container");
        }
      } else {
        // Auto-bind or create sortation tote for order if missing
        const existing = this.db
          .prepare(
            `SELECT * FROM picking_wave_containers
             WHERE wave_id = ? AND outbound_order_id = ? AND status IN ('assigned','in_use','ready_for_sortation')
             LIMIT 1`,
          )
          .get(waveId, Number(item.outbound_order_id)) as Record<string, unknown> | undefined;
        if (existing) {
          containerId = Number(existing.id);
        } else {
          const ts = nowIso();
          const res = this.db
            .prepare(
              `INSERT INTO picking_wave_containers (
                 container_code, container_type, wave_id, outbound_order_id, status,
                 assigned_at, created_at, updated_at
               ) VALUES (?, 'tote', ?, ?, 'in_use', ?, ?, ?)`,
            )
            .run(
              `SORT-W${waveId}-O${item.outbound_order_id}-${Date.now()}`,
              waveId,
              Number(item.outbound_order_id),
              ts,
              ts,
              ts,
            );
          containerId = Number(res.lastInsertRowid);
        }
      }

      this.db
        .prepare(
          `UPDATE picking_wave_picked_pools SET sorted_total = sorted_total + ?, updated_at = ? WHERE id = ?`,
        )
        .run(qty, nowIso(), poolId);

      this.db
        .prepare(
          `UPDATE picking_wave_task_items
           SET picked_quantity = picked_quantity + ?, container_id = ?, status = 'sorted', updated_at = ?
           WHERE id = ?`,
        )
        .run(qty, containerId, nowIso(), waveItemId);

      this.recomputeOrderLinePicked(Number(item.outbound_order_line_id), waveId);
      this.refreshItemStatus(waveItemId);
      this.refreshStopStatus(Number(item.wave_stop_id));

      const sortRes = this.db
        .prepare(
          `INSERT INTO picking_sortation_events (
             wave_id, pool_id, outbound_order_id, wave_item_id, container_id,
             product_id, batch_no, quantity, client_event_id, device_id, operator_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          waveId,
          poolId,
          Number(item.outbound_order_id),
          waveItemId,
          containerId,
          Number(item.product_id),
          item.batch_no != null ? String(item.batch_no) : null,
          qty,
          input.clientEventId,
          input.deviceId,
          input.operatorId ?? null,
          nowIso(),
        );

      const response = {
        accepted: true,
        sortationEventId: Number(sortRes.lastInsertRowid),
        orderId: Number(item.outbound_order_id),
        quantity: qty,
        poolRemaining:
          Number(pool.picked_total) - Number(pool.sorted_total) - qty,
      };
      this.writeEvent(waveId, "sortation_confirmed", input.operatorId ?? null, "Sortation", response);
      return response;
    });
    return run();
  }

  /**
   * Short must be assigned at order/item level. Default MANUAL requires assignments[].
   */
  reportShort(input: {
    waveId: number;
    strategy?: "MANUAL" | "PRIORITY_FIRST" | "EARLIEST_SHIP_FIRST";
    assignments?: Array<{ waveItemId: number; shortQuantity: number }>;
    reasonCode?: string | null;
    remark?: string | null;
    clientEventId: string;
    deviceId: string;
    operatorId?: string | null;
    operatorName?: string | null;
    occurredAt?: string | null;
  }): Record<string, unknown> {
    const waveId = validatePositiveInt("waveId", input.waveId);
    if (!input.clientEventId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("CLIENT_EVENT_REQUIRED");
    }

    const dup = this.findScanDup(input.deviceId, input.clientEventId);
    if (dup) return { ...this.parseDupResponse(dup), duplicate: true };

    const run = this.db.transaction(() => {
      const wave = this.tasks.requireWave(waveId);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      this.assertDevice(wave, input.deviceId);

      const strategy =
        input.strategy ??
        (String(wave.short_assignment_strategy) as "MANUAL" | "PRIORITY_FIRST" | "EARLIEST_SHIP_FIRST");

      let assignments = input.assignments ?? [];

      if (strategy === "MANUAL") {
        if (!assignments.length) {
          this.insertException(waveId, "short_assignment_required");
          throw new ValidationError("short_assignment_required");
        }
      } else if (strategy === "PRIORITY_FIRST" || strategy === "EARLIEST_SHIP_FIRST") {
        if (!assignments.length) {
          // Auto-build from open items on current stop — highest priority / earliest ship keeps qty first
          const stop = this.currentStop(waveId);
          const open = this.db
            .prepare(
              `SELECT i.*, o.priority, o.required_ship_date
               FROM picking_wave_task_items i
               JOIN outbound_orders o ON o.id = i.outbound_order_id
               WHERE i.wave_stop_id = ? AND i.picked_quantity + i.short_quantity < i.required_quantity`,
            )
            .all(Number(stop.id)) as Array<Record<string, unknown>>;

          const priorityRank: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
          open.sort((a, b) => {
            if (strategy === "PRIORITY_FIRST") {
              return (priorityRank[String(a.priority)] ?? 9) - (priorityRank[String(b.priority)] ?? 9);
            }
            const da = a.required_ship_date ? Date.parse(String(a.required_ship_date)) : Number.MAX_SAFE_INTEGER;
            const db = b.required_ship_date ? Date.parse(String(b.required_ship_date)) : Number.MAX_SAFE_INTEGER;
            return da - db;
          });
          // Short the lowest-priority / latest-ship items first (protect high priority)
          const ranked = [...open].reverse();
          // Without an explicit shortage total, short all remaining on lowest items — caller should pass assignments for MANUAL.
          // For PRIORITY_FIRST with empty assignments: short remaining on lowest-priority item only as a demo path.
          if (ranked.length === 0) throw new ValidationError("NO_OPEN_ITEMS");
          const target = ranked[0]!;
          const rem =
            Number(target.required_quantity) -
            Number(target.picked_quantity) -
            Number(target.short_quantity);
          assignments = [{ waveItemId: Number(target.id), shortQuantity: rem }];
        }
      }

      const occurredAt = input.occurredAt ?? nowIso();
      const applied: Array<{ waveItemId: number; shortQuantity: number }> = [];

      for (const a of assignments) {
        const itemId = validatePositiveInt("waveItemId", a.waveItemId);
        const shortQty = validatePositiveInt("shortQuantity", a.shortQuantity);
        const item = this.db
          .prepare(`SELECT * FROM picking_wave_task_items WHERE id = ? AND wave_id = ?`)
          .get(itemId, waveId) as Record<string, unknown> | undefined;
        if (!item) throw new ValidationError("ITEM_NOT_FOUND");
        const room =
          Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity);
        if (shortQty > room) throw new ValidationError("quantity_overpick");
        this.db
          .prepare(
            `UPDATE picking_wave_task_items SET short_quantity = short_quantity + ?, updated_at = ? WHERE id = ?`,
          )
          .run(shortQty, nowIso(), itemId);
        this.refreshItemStatus(itemId);
        this.recomputeOrderLinePicked(Number(item.outbound_order_line_id), waveId);
        this.refreshStopStatus(Number(item.wave_stop_id));
        applied.push({ waveItemId: itemId, shortQuantity: shortQty });
      }

      // Stage 19.6: auto-create idempotent reallocation requests per shorted wave item.
      // Recovery quantity is recomputed in Main (createRequest); Renderer short qty is not trusted as recovery.
      const reallocationRequests: Array<{ waveItemId: number; requestId: number; requestNo: string }> = [];
      for (const a of applied) {
        const item = this.db
          .prepare(`SELECT * FROM picking_wave_task_items WHERE id = ?`)
          .get(a.waveItemId) as Record<string, unknown>;
        try {
          const created = new DynamicReallocationService(this.db).createRequest({
            sourceType: "wave_shortage",
            outboundOrderId: Number(item.outbound_order_id),
            outboundOrderLineId: Number(item.outbound_order_line_id),
            waveId,
            waveItemId: a.waveItemId,
            originalAllocationId: Number(item.allocation_id),
            reasonCode: input.reasonCode ?? "wave_shortage",
            actor: input.operatorId ?? null,
            source: "wave_short_auto",
          });
          reallocationRequests.push({
            waveItemId: a.waveItemId,
            requestId: created.requestId,
            requestNo: created.requestNo,
          });
        } catch {
          // Skip when recovery already covered or request cannot be opened.
        }
      }

      const response = {
        accepted: true,
        strategy,
        assignments: applied,
        reallocationRequests,
        reallocationRequestIds: reallocationRequests.map((r) => r.requestId),
      };
      this.insertScanEvent({
        waveId,
        stopId: null,
        itemId: applied[0]?.waveItemId ?? null,
        containerId: null,
        eventType: "short_report",
        clientEventId: input.clientEventId,
        deviceId: input.deviceId,
        operatorId: input.operatorId ?? null,
        operatorName: input.operatorName ?? null,
        inputMethod: "manual",
        scannedValue: null,
        quantity: applied.reduce((s, a) => s + a.shortQuantity, 0),
        resultStatus: "accepted",
        errorCode: null,
        response,
        occurredAt,
      });
      this.writeEvent(waveId, "short_reported", input.operatorId ?? null, input.remark ?? "Short", response);
      this.insertException(waveId, "short_reported", { remark: input.reasonCode ?? null });
      return response;
    });
    return run();
  }

  completeStop(waveId: number, actor?: string | null): Record<string, unknown> {
    const id = validatePositiveInt("waveId", waveId);
    const run = this.db.transaction(() => {
      const wave = this.tasks.requireWave(id);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      this.tasks.assertSnapshotsFresh(id);

      let stop =
        (this.db
          .prepare(
            `SELECT * FROM picking_wave_stops WHERE wave_id = ? AND status = 'active' ORDER BY sequence_no LIMIT 1`,
          )
          .get(id) as Record<string, unknown> | undefined) ?? null;

      // Idempotent: stop may already be auto-completed by refreshStopStatus after full sort/pick.
      if (!stop) {
        const pending = this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_wave_stops
             WHERE wave_id = ? AND status NOT IN ('completed','partially_completed','skipped')`,
          )
          .get(id) as { c: number };
        if (pending.c === 0) {
          this.writeEvent(id, "wave_stop_completed", actor ?? null, "All stops already complete");
          return { stopId: null, nextStopId: null, alreadyComplete: true };
        }
        stop = this.currentStop(id);
      }

      const items = this.db
        .prepare(`SELECT * FROM picking_wave_task_items WHERE wave_stop_id = ?`)
        .all(Number(stop.id)) as Array<Record<string, unknown>>;

      const incomplete = items.filter(
        (i) => Number(i.picked_quantity) + Number(i.short_quantity) < Number(i.required_quantity),
      );

      if (String(wave.wave_type) === "batch" || String(wave.wave_type) === "manual") {
        const pools = this.db
          .prepare(`SELECT * FROM picking_wave_picked_pools WHERE wave_stop_id = ?`)
          .all(Number(stop.id)) as Array<Record<string, unknown>>;
        for (const p of pools) {
          if (Number(p.sorted_total) < Number(p.picked_total)) {
            throw new ValidationError("unsorted_quantity_remaining");
          }
        }
        if (incomplete.length > 0) {
          throw new ValidationError("ITEMS_INCOMPLETE");
        }
      } else if (incomplete.length > 0) {
        throw new ValidationError("ITEMS_INCOMPLETE");
      }

      const anyShort = items.some((i) => Number(i.short_quantity) > 0);
      const ts = nowIso();
      if (!["completed", "partially_completed"].includes(String(stop.status))) {
        this.db
          .prepare(
            `UPDATE picking_wave_stops
             SET status = ?, completed_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(anyShort ? "partially_completed" : "completed", ts, ts, Number(stop.id));
      }

      const next = this.db
        .prepare(
          `SELECT id FROM picking_wave_stops WHERE wave_id = ? AND status = 'pending' ORDER BY sequence_no LIMIT 1`,
        )
        .get(id) as { id: number } | undefined;
      if (next) {
        this.db
          .prepare(
            `UPDATE picking_wave_stops SET status = 'active', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
          )
          .run(ts, ts, next.id);
        this.writeEvent(id, "wave_stop_started", actor ?? null, "Next stop", { stopId: next.id });
      }
      this.writeEvent(id, "wave_stop_completed", actor ?? null, "Stop completed", {
        stopId: Number(stop.id),
      });
      return { stopId: Number(stop.id), nextStopId: next?.id ?? null };
    });
    return run();
  }
}
