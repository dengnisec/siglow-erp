import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { OutboundOrderCoreService } from "../outbound/OutboundOrderCoreService.js";
import { RoutingService } from "../routing/RoutingService.js";
import type {
  AssignPickingTaskInput,
  CreatePickingTaskInput,
  PauseReasonCode,
  PickingTaskDetail,
} from "./pickingTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

/**
 * Stage 19.4 picking task lifecycle. Never mutates on_hand / revision / inventory_transactions /
 * shipped_quantity. Reservations stay active.
 */
export class PickingTaskService {
  private readonly routing: RoutingService;
  private readonly outboundCore: OutboundOrderCoreService;

  constructor(private readonly db: SqliteDatabase) {
    this.routing = new RoutingService(db);
    this.outboundCore = new OutboundOrderCoreService(db);
  }

  private nextTaskNo(): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO picking_task_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (this.db.prepare(`SELECT last_seq AS s FROM picking_task_sequences WHERE day = ?`).get(day) as { s: number })
      .s;
    return `PICK-${day}-${String(seq).padStart(6, "0")}`;
  }

  private writeEvent(
    taskId: number,
    orderId: number,
    eventType: string,
    actor: string | null,
    message: string | null,
    metadata?: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO picking_task_events (
           picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(taskId, orderId, eventType, actor, message, metadata ? JSON.stringify(metadata) : null, nowIso());
  }

  hasActiveTask(orderId: number): boolean {
    const row = this.db
      .prepare(
        `SELECT id FROM picking_tasks
         WHERE outbound_order_id = ? AND status IN ('created','assigned','in_progress','paused')
         LIMIT 1`,
      )
      .get(orderId) as { id: number } | undefined;
    return row != null;
  }

  markTasksStaleForOrder(orderId: number, reason: string, actor?: string | null): number {
    const ts = nowIso();
    const tasks = this.db
      .prepare(
        `SELECT id FROM picking_tasks
         WHERE outbound_order_id = ? AND status IN ('created','assigned','in_progress','paused')`,
      )
      .all(orderId) as Array<{ id: number }>;
    for (const t of tasks) {
      this.db
        .prepare(`UPDATE picking_tasks SET status = 'stale', updated_at = ? WHERE id = ?`)
        .run(ts, t.id);
      this.writeEvent(t.id, orderId, "task_stale", actor ?? null, reason, { reason });
    }
    return tasks.length;
  }

  create(input: CreatePickingTaskInput): { taskId: number; taskNo: string } {
    const orderId = validatePositiveInt("outboundOrderId", input.outboundOrderId);
    const run = this.db.transaction(() => {
      const order = this.db
        .prepare(`SELECT id, status, warehouse_id FROM outbound_orders WHERE id = ?`)
        .get(orderId) as { id: number; status: string; warehouse_id: number | null } | undefined;
      if (!order) throw new NotFoundError("OUTBOUND_ORDER_NOT_FOUND");
      if (order.status !== "allocated" && order.status !== "picking") {
        throw new ValidationError("ORDER_NOT_READY_FOR_PICKING");
      }
      if (order.warehouse_id == null) throw new ValidationError("ORDER_MISSING_WAREHOUSE");
      if (this.hasActiveTask(orderId)) throw new ValidationError("ACTIVE_PICKING_TASK_EXISTS");

      const waveTable = this.db
        .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'picking_wave_orders'`)
        .get() as { ok: number } | undefined;
      if (waveTable) {
        const inWave = this.db
          .prepare(
            `SELECT id FROM picking_wave_orders
             WHERE outbound_order_id = ? AND status IN ('included','picking') LIMIT 1`,
          )
          .get(orderId) as { id: number } | undefined;
        if (inWave) throw new ValidationError("order_already_in_active_wave");
      }

      const routeDetail = this.routing.getOrderRouteDetail(orderId);
      const route = routeDetail.active_route;
      if (!route || route.status !== "ready") throw new ValidationError("ROUTE_NOT_READY");
      if (input.routeId != null && Number(route.id) !== input.routeId) {
        throw new ValidationError("ROUTE_MISMATCH");
      }

      const activeRes = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
        )
        .get(orderId) as { c: number };
      if (activeRes.c === 0) throw new ValidationError("NO_ACTIVE_RESERVATIONS");

      const snapshot = this.routing.loadAllocationSnapshot(orderId);
      const allocationSnapshotHash = this.routing.computeAllocationSnapshotHash(snapshot);
      if (String(route.allocation_snapshot_hash) !== allocationSnapshotHash) {
        throw new ValidationError("allocation_snapshot_changed");
      }

      const pickStops = this.db
        .prepare(
          `SELECT * FROM outbound_route_stops
           WHERE route_id = ? AND stop_type = 'pick'
           ORDER BY sequence_no`,
        )
        .all(Number(route.id)) as Array<Record<string, unknown>>;
      if (pickStops.length === 0) throw new ValidationError("ROUTE_HAS_NO_PICK_STOPS");

      const routeSnapshotHash = String(route.allocation_snapshot_hash) + ":" + String(route.map_version ?? "");
      const ts = nowIso();
      const taskNo = this.nextTaskNo();
      const taskRes = this.db
        .prepare(
          `INSERT INTO picking_tasks (
             task_no, outbound_order_id, route_id, route_run_id, warehouse_id, status, priority,
             allow_skip_stop, current_stop_sequence, route_snapshot_hash, allocation_snapshot_hash,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'created', 0, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .run(
          taskNo,
          orderId,
          Number(route.id),
          route.route_run_id != null ? Number(route.route_run_id) : null,
          order.warehouse_id,
          input.allowSkipStop ? 1 : 0,
          routeSnapshotHash,
          allocationSnapshotHash,
          input.actor ?? null,
          ts,
          ts,
        );
      const taskId = Number(taskRes.lastInsertRowid);

      const insertStop = this.db.prepare(
        `INSERT INTO picking_task_stops (
           picking_task_id, route_stop_id, sequence_no, location_id, location_code_snapshot,
           status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
      );
      const insertItem = this.db.prepare(
        `INSERT INTO picking_task_items (
           picking_task_stop_id, picking_task_id, allocation_id, reservation_id,
           outbound_order_line_id, product_id, product_reference_snapshot, barcode_snapshot,
           batch_no, required_quantity, picked_quantity, short_quantity, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'pending', ?, ?)`,
      );

      let seq = 1;
      for (const stop of pickStops) {
        const stopRes = insertStop.run(
          taskId,
          Number(stop.id),
          seq++,
          stop.location_id != null ? Number(stop.location_id) : null,
          stop.location_code_snapshot != null ? String(stop.location_code_snapshot) : null,
          ts,
          ts,
        );
        const taskStopId = Number(stopRes.lastInsertRowid);
        const links = this.db
          .prepare(
            `SELECT sa.*, p.reference AS product_reference, p.barcode AS product_barcode,
                    p.is_active AS product_is_active
             FROM outbound_route_stop_allocations sa
             JOIN products p ON p.id = sa.product_id
             WHERE sa.route_stop_id = ?
             ORDER BY sa.sequence_within_stop, sa.id`,
          )
          .all(Number(stop.id)) as Array<Record<string, unknown>>;
        for (const link of links) {
          if (Number(link.product_is_active) === 0) {
            throw new ValidationError("PRODUCT_ARCHIVED");
          }
          insertItem.run(
            taskStopId,
            taskId,
            Number(link.allocation_id),
            link.reservation_id != null ? Number(link.reservation_id) : null,
            Number(link.outbound_order_line_id),
            Number(link.product_id),
            String(link.product_reference ?? ""),
            link.product_barcode != null ? String(link.product_barcode) : null,
            link.batch_no != null ? String(link.batch_no) : null,
            Number(link.quantity),
            ts,
            ts,
          );
        }
      }

      // Activate first stop
      this.db
        .prepare(
          `UPDATE picking_task_stops SET status = 'active', started_at = ?, updated_at = ?
           WHERE picking_task_id = ? AND sequence_no = 1`,
        )
        .run(ts, ts, taskId);

      this.writeEvent(taskId, orderId, "task_created", input.actor ?? null, `Task ${taskNo} created`, {
        routeId: Number(route.id),
      });

      return { taskId, taskNo };
    });
    return run.immediate();
  }

  assign(input: AssignPickingTaskInput): void {
    const taskId = validatePositiveInt("taskId", input.taskId);
    if (!input.operatorId?.trim() || !input.operatorName?.trim()) {
      throw new ValidationError("OPERATOR_REQUIRED");
    }
    if (!input.deviceId?.trim()) throw new ValidationError("DEVICE_REQUIRED");

    const run = this.db.transaction(() => {
      const task = this.requireTask(taskId);
      const status = String(task.status);
      const deviceId = input.deviceId.trim();
      const currentDevice = String(task.assigned_device_id ?? "").trim();
      // PDA re-opens an already started task: same device is a no-op, not an error.
      if (status === "in_progress" && currentDevice === deviceId) {
        this.assertDeviceAllowed(deviceId);
        return;
      }
      if (status !== "created" && status !== "assigned" && status !== "paused") {
        throw new ValidationError("TASK_NOT_ASSIGNABLE");
      }
      this.assertDeviceAllowed(deviceId);

      let containerId: number | null = null;
      if (input.containerCode?.trim()) {
        containerId = this.bindContainer(Number(task.warehouse_id), taskId, input.containerCode.trim());
      }

      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_tasks
           SET status = CASE
                 WHEN status IN ('created', 'paused') THEN 'assigned'
                 ELSE status
               END,
               assigned_operator_id = ?, assigned_operator_name = ?, assigned_device_id = ?,
               container_id = COALESCE(?, container_id),
               paused_at = NULL,
               pause_reason = NULL,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.operatorId.trim(),
          input.operatorName.trim(),
          input.deviceId.trim(),
          containerId,
          ts,
          taskId,
        );
      this.writeEvent(taskId, Number(task.outbound_order_id), "task_assigned", input.actor ?? null, "Task assigned", {
        operatorId: input.operatorId.trim(),
        deviceId: input.deviceId.trim(),
      });
    });
    run.immediate();
  }

  start(taskId: number, actor?: string | null): void {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => {
      const task = this.requireTask(id);
      if (task.status !== "assigned" && task.status !== "created" && task.status !== "paused") {
        throw new ValidationError("TASK_NOT_STARTABLE");
      }
      this.assertTaskSnapshotsFresh(task);
      if (!task.assigned_device_id) throw new ValidationError("DEVICE_REQUIRED");
      this.assertDeviceAllowed(String(task.assigned_device_id));

      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_tasks
           SET status = 'in_progress', started_at = COALESCE(started_at, ?), paused_at = NULL,
               pause_reason = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(ts, ts, id);

      const orderId = Number(task.outbound_order_id);
      const order = this.db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId) as {
        status: string;
      };
      if (order.status === "allocated") {
        this.db
          .prepare(`UPDATE outbound_orders SET status = 'picking', updated_at = ? WHERE id = ?`)
          .run(ts, orderId);
        this.outboundCore.appendEvent(orderId, {
          eventType: "picking_started",
          fromStatus: "allocated",
          toStatus: "picking",
          actor: actor ?? null,
          message: `Task ${String(task.task_no)}`,
        });
      }

      this.writeEvent(id, orderId, "task_started", actor ?? null, "Task started");
    });
    run.immediate();
  }

  pause(taskId: number, reason: PauseReasonCode, actor?: string | null): void {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => {
      const task = this.requireTask(id);
      if (task.status !== "in_progress") throw new ValidationError("TASK_NOT_IN_PROGRESS");
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_tasks SET status = 'paused', paused_at = ?, pause_reason = ?, updated_at = ? WHERE id = ?`,
        )
        .run(ts, reason, ts, id);
      this.writeEvent(id, Number(task.outbound_order_id), "task_paused", actor ?? null, reason, { reason });
    });
    run.immediate();
  }

  resume(taskId: number, actor?: string | null): void {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => {
      const task = this.requireTask(id);
      if (task.status !== "paused") throw new ValidationError("TASK_NOT_PAUSED");
      this.assertTaskSnapshotsFresh(task);
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_tasks SET status = 'in_progress', paused_at = NULL, pause_reason = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(ts, id);
      this.writeEvent(id, Number(task.outbound_order_id), "task_resumed", actor ?? null, "Task resumed");
    });
    run.immediate();
  }

  /**
   * Host supervisor returns a finished task to paused for re-verification or reassignment.
   * Pick quantities are retained; order moves back to picking when applicable.
   */
  reopenForVerification(taskId: number, actor?: string | null, reason?: string | null): void {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => {
      const task = this.requireTask(id);
      const status = String(task.status);
      if (status !== "completed" && status !== "completed_with_shortage") {
        throw new ValidationError("TASK_NOT_REOPENABLE");
      }
      const orderId = Number(task.outbound_order_id);
      const order = this.db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId) as {
        status: string;
      };
      if (!["picked", "partially_picked"].includes(order.status)) {
        throw new ValidationError("ORDER_NOT_REOPENABLE");
      }

      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_tasks
           SET status = 'paused', completed_at = NULL, paused_at = ?, pause_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(ts, reason ?? "host_verification", ts, id);

      this.db
        .prepare(`UPDATE outbound_orders SET status = 'picking', updated_at = ? WHERE id = ?`)
        .run(ts, orderId);
      this.outboundCore.appendEvent(orderId, {
        eventType: "picking_reopened_for_verification",
        fromStatus: order.status,
        toStatus: "picking",
        actor: actor ?? null,
        message: String(task.task_no),
      });
      this.writeEvent(
        id,
        orderId,
        "task_reopened_for_verification",
        actor ?? null,
        reason ?? "host_verification",
        { reason: reason ?? "host_verification" },
      );
    });
    run.immediate();
  }

  cancel(taskId: number, actor?: string | null, reason?: string | null): void {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => {
      const task = this.requireTask(id);
      if (["completed", "completed_with_shortage", "cancelled"].includes(String(task.status))) {
        throw new ValidationError("TASK_NOT_CANCELLABLE");
      }
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_tasks SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(ts, ts, id);
      this.writeEvent(id, Number(task.outbound_order_id), "task_cancelled", actor ?? null, reason ?? "cancelled", {
        reason,
      });
      // Do not reset picked quantities — history retained.
      this.db
        .prepare(
          `UPDATE outbound_orders SET status = 'on_hold', on_hold_reason = ?, on_hold_at = ?, updated_at = ?
           WHERE id = ? AND status IN ('picking', 'allocated', 'partially_picked')`,
        )
        .run(reason ?? "picking_task_cancelled", ts, ts, Number(task.outbound_order_id));
    });
    run.immediate();
  }

  completeTask(taskId: number, actor?: string | null): { status: string } {
    const id = validatePositiveInt("taskId", taskId);
    const run = this.db.transaction(() => this.finalizeCompletion(id, actor));
    return run.immediate();
  }

  /** Assumes caller already holds an IMMEDIATE transaction when used from execution close. */
  finalizeCompletion(taskId: number, actor?: string | null): { status: string } {
    const id = validatePositiveInt("taskId", taskId);
    const task = this.requireTask(id);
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
    this.assertTaskSnapshotsFresh(task);

    const items = this.db
      .prepare(`SELECT * FROM picking_task_items WHERE picking_task_id = ?`)
      .all(id) as Array<Record<string, unknown>>;
    if (items.length === 0) throw new ValidationError("TASK_HAS_NO_ITEMS");

    let hasShort = false;
    for (const item of items) {
      const req = Number(item.required_quantity);
      const picked = Number(item.picked_quantity);
      const short = Number(item.short_quantity);
      if (picked + short !== req) {
        throw new ValidationError("TASK_ITEMS_INCOMPLETE");
      }
      if (short > 0) hasShort = true;
    }

    const ts = nowIso();
    const status = hasShort ? "completed_with_shortage" : "completed";
    this.db
      .prepare(
        `UPDATE picking_tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(status, ts, ts, id);

    const orderId = Number(task.outbound_order_id);
    const orderStatus = hasShort ? "partially_picked" : "picked";
    this.db
      .prepare(`UPDATE outbound_orders SET status = ?, updated_at = ? WHERE id = ?`)
      .run(orderStatus, ts, orderId);
    this.outboundCore.appendEvent(orderId, {
      eventType: hasShort ? "picking_completed_with_shortage" : "picking_completed",
      fromStatus: "picking",
      toStatus: orderStatus,
      actor: actor ?? null,
      message: String(task.task_no),
    });
    this.writeEvent(
      id,
      orderId,
      hasShort ? "task_completed_with_shortage" : "task_completed",
      actor ?? null,
      status,
      { hasShort },
    );
    return { status };
  }

  getDetail(taskId: number): PickingTaskDetail {
    const id = validatePositiveInt("taskId", taskId);
    const task = this.requireTask(id);
    const stops = this.db
      .prepare(`SELECT * FROM picking_task_stops WHERE picking_task_id = ? ORDER BY sequence_no`)
      .all(id) as Array<Record<string, unknown>>;
    const items = (
      this.db
        .prepare(
          `SELECT i.*,
                  pl.aging_layer_id AS plan_aging_layer_id,
                  pl.received_at AS plan_received_at,
                  pl.expiry_date AS plan_expiry_date,
                  pl.full_case_quantity AS plan_full_case_quantity,
                  pl.loose_unit_quantity AS plan_loose_unit_quantity,
                  pl.route_sequence AS plan_route_sequence,
                  pl.reasons_json AS plan_reasons_json
           FROM picking_task_items i
           LEFT JOIN picking_plan_lines pl ON pl.allocation_id = i.allocation_id
           WHERE i.picking_task_id = ?
           ORDER BY i.id`,
        )
        .all(id) as Array<Record<string, unknown>>
    );
    const exceptions = this.db
      .prepare(`SELECT * FROM picking_exceptions WHERE picking_task_id = ? ORDER BY id DESC LIMIT 100`)
      .all(id) as Array<Record<string, unknown>>;
    const recent_events = this.db
      .prepare(`SELECT * FROM picking_task_events WHERE picking_task_id = ? ORDER BY id DESC LIMIT 50`)
      .all(id) as Array<Record<string, unknown>>;
    const recent_scans = this.db
      .prepare(`SELECT * FROM picking_scan_events WHERE picking_task_id = ? ORDER BY id DESC LIMIT 50`)
      .all(id) as Array<Record<string, unknown>>;
    let current: Record<string, unknown> | null = null;
    if (["in_progress", "paused"].includes(String(task.status))) {
      current = this.ensureActiveStop(id);
    }
    if (!current) {
      current =
        stops.find((s) => s.status === "active") ??
        stops.find((s) => ["pending", "blocked"].includes(String(s.status))) ??
        stops.find((s) => Number(s.sequence_no) === Number(task.current_stop_sequence)) ??
        null;
    }
    return { task, stops, items, exceptions, recent_events, recent_scans, current_stop: current };
  }

  getActiveTaskForOrder(orderId: number): PickingTaskDetail | null {
    const id = validatePositiveInt("orderId", orderId);
    const row = this.db
      .prepare(
        `SELECT id FROM picking_tasks
         WHERE outbound_order_id = ?
         ORDER BY CASE WHEN status IN ('created','assigned','in_progress','paused') THEN 0 ELSE 1 END, id DESC
         LIMIT 1`,
      )
      .get(id) as { id: number } | undefined;
    if (!row) return null;
    return this.getDetail(row.id);
  }

  /** Activate the next pending route stop when the task lost its active stop (recovery). */
  ensureActiveStop(taskId: number): Record<string, unknown> | null {
    const id = validatePositiveInt("taskId", taskId);
    const active = this.db
      .prepare(
        `SELECT * FROM picking_task_stops WHERE picking_task_id = ? AND status = 'active' ORDER BY sequence_no LIMIT 1`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (active) return active;

    const next = this.db
      .prepare(
        `SELECT * FROM picking_task_stops
         WHERE picking_task_id = ? AND status IN ('pending','blocked')
         ORDER BY sequence_no LIMIT 1`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!next) return null;

    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE picking_task_stops SET status = 'active', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
      )
      .run(ts, ts, Number(next.id));
    this.db
      .prepare(`UPDATE picking_tasks SET current_stop_sequence = ?, updated_at = ? WHERE id = ?`)
      .run(Number(next.sequence_no), ts, id);
    return this.db.prepare(`SELECT * FROM picking_task_stops WHERE id = ?`).get(Number(next.id)) as Record<
      string,
      unknown
    >;
  }

  requireTask(taskId: number): Record<string, unknown> {
    const row = this.db.prepare(`SELECT * FROM picking_tasks WHERE id = ?`).get(taskId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new NotFoundError("PICKING_TASK_NOT_FOUND");
    return row;
  }

  assertTaskSnapshotsFresh(task: Record<string, unknown>): void {
    if (["stale", "conflict", "cancelled"].includes(String(task.status))) {
      throw new ValidationError("TASK_STALE");
    }
    const orderId = Number(task.outbound_order_id);
    const order = this.db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId) as {
      status: string;
    };
    if (order.status === "cancelled" || order.status === "on_hold") {
      throw new ValidationError("ORDER_NOT_EXECUTABLE");
    }

    const route = this.db
      .prepare(`SELECT status, allocation_snapshot_hash, map_version FROM outbound_routes WHERE id = ?`)
      .get(Number(task.route_id)) as
      | { status: string; allocation_snapshot_hash: string; map_version: string | null }
      | undefined;
    if (!route || route.status !== "ready") throw new ValidationError("ROUTE_STALE");

    const snapshot = this.routing.loadAllocationSnapshot(orderId);
    const hash = this.routing.computeAllocationSnapshotHash(snapshot);
    if (hash !== String(task.allocation_snapshot_hash)) {
      this.db
        .prepare(`UPDATE picking_tasks SET status = 'stale', updated_at = ? WHERE id = ?`)
        .run(nowIso(), Number(task.id));
      throw new ValidationError("allocation_snapshot_changed");
    }

    const expectedRouteHash = `${route.allocation_snapshot_hash}:${route.map_version ?? ""}`;
    if (expectedRouteHash !== String(task.route_snapshot_hash)) {
      this.db
        .prepare(`UPDATE picking_tasks SET status = 'stale', updated_at = ? WHERE id = ?`)
        .run(nowIso(), Number(task.id));
      throw new ValidationError("route_stale");
    }

    const released = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM picking_task_items i
         LEFT JOIN inventory_reservations r ON r.id = i.reservation_id
         WHERE i.picking_task_id = ? AND i.reservation_id IS NOT NULL AND (r.id IS NULL OR r.status != 'active')`,
      )
      .get(Number(task.id)) as { c: number };
    if (released.c > 0) {
      this.db
        .prepare(`UPDATE picking_tasks SET status = 'stale', updated_at = ? WHERE id = ?`)
        .run(nowIso(), Number(task.id));
      throw new ValidationError("reservation_released");
    }
  }

  private assertDeviceAllowed(deviceId: string): void {
    const device = this.db
      .prepare(`SELECT device_id, allow_use, status FROM mobile_devices WHERE device_id = ?`)
      .get(deviceId) as { device_id: string; allow_use: number; status: string } | undefined;
    if (!device) {
      // Auto-register lightweight device for desktop/PDA simulator if missing.
      const ts = nowIso();
      this.db
        .prepare(
          `INSERT INTO mobile_devices (
             device_id, device_name, status, allow_use, created_at, updated_at
           ) VALUES (?, ?, 'active', 1, ?, ?)`,
        )
        .run(deviceId, `picking-${deviceId}`, ts, ts);
      return;
    }
    if (device.allow_use !== 1 || device.status === "disabled" || device.status === "blocked") {
      throw new ValidationError("device_unauthorized");
    }
  }

  private bindContainer(warehouseId: number, taskId: number, code: string): number {
    const existing = this.db
      .prepare(`SELECT * FROM picking_containers WHERE container_code = ?`)
      .get(code) as Record<string, unknown> | undefined;
    const ts = nowIso();
    if (existing) {
      if (existing.status === "assigned" && Number(existing.picking_task_id) !== taskId) {
        throw new ValidationError("CONTAINER_IN_USE");
      }
      this.db
        .prepare(
          `UPDATE picking_containers
           SET picking_task_id = ?, status = 'assigned', assigned_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(taskId, ts, ts, Number(existing.id));
      return Number(existing.id);
    }
    const res = this.db
      .prepare(
        `INSERT INTO picking_containers (
           container_code, warehouse_id, picking_task_id, status, assigned_at, created_at, updated_at
         ) VALUES (?, ?, ?, 'assigned', ?, ?, ?)`,
      )
      .run(code, warehouseId, taskId, ts, ts, ts);
    return Number(res.lastInsertRowid);
  }
}
