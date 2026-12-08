import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { LocationCapacityService } from "../putaway/LocationCapacityService.js";
import { ReplenishmentDemandService } from "./ReplenishmentDemandService.js";

function nowIso(): string {
  return new Date().toISOString();
}

export class ReplenishmentTaskService {
  constructor(private readonly db: SqliteDatabase) {}

  listTasks(
    warehouseId: number,
    page = 1,
    pageSize = 50,
    status?: string | null,
  ): { items: Array<Record<string, unknown>>; total: number } {
    const clauses = ["t.warehouse_id = ?"];
    const params: unknown[] = [warehouseId];
    if (status) {
      clauses.push("t.status = ?");
      params.push(status);
    }
    const where = clauses.join(" AND ");
    const total = (
      this.db
        .prepare(`SELECT COUNT(*) AS c FROM replenishment_tasks t WHERE ${where}`)
        .get(...params) as { c: number }
    ).c;
    const offset = (Math.max(1, page) - 1) * pageSize;
    const items = this.db
      .prepare(
        `SELECT t.*, p.reference AS product_reference, l.location_code AS target_location_code
         FROM replenishment_tasks t
         JOIN products p ON p.id = t.product_id
         JOIN locations l ON l.id = t.target_location_id
         WHERE ${where}
         ORDER BY t.priority_score DESC, t.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;
    return { items, total };
  }

  getTask(taskId: number): Record<string, unknown> {
    const row = this.db
      .prepare(
        `SELECT t.*, p.reference AS product_reference, p.name AS product_name,
                l.location_code AS target_location_code
         FROM replenishment_tasks t
         JOIN products p ON p.id = t.product_id
         JOIN locations l ON l.id = t.target_location_id
         WHERE t.id = ?`,
      )
      .get(taskId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("replenishment_task_not_found");
    return row;
  }

  getTaskDetail(taskId: number): {
    task: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    allocations: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
  } {
    const task = this.getTask(taskId);
    const items = this.db
      .prepare(
        `SELECT i.*, sl.location_code AS source_location_code
         FROM replenishment_task_items i
         JOIN locations sl ON sl.id = i.source_location_id
         WHERE i.task_id = ?
         ORDER BY i.execution_no`,
      )
      .all(taskId) as Array<Record<string, unknown>>;
    const allocations = this.db
      .prepare(
        `SELECT a.*, l.location_code AS source_location_code
         FROM replenishment_allocations a
         JOIN locations l ON l.id = a.source_location_id
         WHERE a.task_id = ?
         ORDER BY a.id`,
      )
      .all(taskId) as Array<Record<string, unknown>>;
    const events = this.db
      .prepare(
        `SELECT * FROM replenishment_events WHERE task_id = ? ORDER BY id DESC LIMIT 100`,
      )
      .all(taskId) as Array<Record<string, unknown>>;
    return { task, items, allocations, events };
  }

  assign(taskId: number, assignedTo: string): Record<string, unknown> {
    const task = this.getTask(taskId);
    if (!["ready", "assigned", "draft"].includes(String(task.status))) {
      throw new ValidationError("replenishment_task_not_assignable");
    }
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE replenishment_tasks
         SET assigned_to = ?, status = 'assigned', updated_at = ?
         WHERE id = ?`,
      )
      .run(assignedTo, ts, taskId);
    this.writeEvent(taskId, "assign", { assignedTo }, null, null, assignedTo);
    return this.getTask(taskId);
  }

  start(taskId: number, operatorId?: string | null): Record<string, unknown> {
    const task = this.getTask(taskId);
    if (!["ready", "assigned", "partially_completed"].includes(String(task.status))) {
      throw new ValidationError("replenishment_task_not_startable");
    }
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE replenishment_tasks
         SET status = 'in_progress', started_at = COALESCE(started_at, ?), updated_at = ?
         WHERE id = ?`,
      )
      .run(ts, ts, taskId);
    this.writeEvent(taskId, "task_start", {}, null, null, operatorId ?? null);
    return this.getTask(taskId);
  }

  cancel(
    taskId: number,
    reason: string,
    actor?: string | null,
  ): Record<string, unknown> {
    const task = this.getTask(taskId);
    const status = String(task.status);
    if (["completed", "cancelled"].includes(status)) {
      throw new ValidationError("replenishment_task_not_cancellable");
    }
    const ts = nowIso();
    this.db.transaction(() => {
      // Release remaining source holds; keep completed moves
      this.db
        .prepare(
          `UPDATE replenishment_allocations
           SET status = CASE
             WHEN remaining_held_quantity < held_quantity THEN 'partially_released'
             ELSE 'released'
           END,
           remaining_held_quantity = 0,
           released_at = ?
           WHERE task_id = ? AND status IN ('active', 'partially_released')`,
        )
        .run(ts, taskId);
      this.db
        .prepare(
          `UPDATE replenishment_capacity_reservations
           SET released_at = ?
           WHERE task_id = ? AND released_at IS NULL`,
        )
        .run(ts, taskId);
      this.db
        .prepare(
          `UPDATE replenishment_tasks
           SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(reason, ts, ts, taskId);
      this.writeEvent(taskId, "cancel", { reason }, null, null, actor ?? null);
    })();
    return this.getTask(taskId);
  }

  writeEvent(
    taskId: number | null,
    eventType: string,
    payload: Record<string, unknown>,
    deviceId: string | null,
    clientEventId: string | null,
    operatorId: string | null,
  ): { duplicate: boolean; eventId: number } {
    if (deviceId && clientEventId) {
      const dup = this.db
        .prepare(
          `SELECT id FROM replenishment_events WHERE device_id = ? AND client_event_id = ?`,
        )
        .get(deviceId, clientEventId) as { id: number } | undefined;
      if (dup) return { duplicate: true, eventId: dup.id };
    }
    const result = this.db
      .prepare(
        `INSERT INTO replenishment_events (
           task_id, run_id, event_type, payload_json, device_id, client_event_id, operator_id, created_at
         ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        taskId,
        eventType,
        JSON.stringify(payload),
        deviceId,
        clientEventId,
        operatorId,
        nowIso(),
      );
    return { duplicate: false, eventId: Number(result.lastInsertRowid) };
  }

  writeException(
    taskId: number | null,
    code: string,
    severity: "info" | "warning" | "error" | "critical",
    message: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO replenishment_exceptions (
           task_id, run_id, exception_code, severity, message, details_json, created_at
         ) VALUES (?, NULL, ?, ?, ?, NULL, ?)`,
      )
      .run(taskId, code, severity, message, nowIso());
  }
}

export class ReplenishmentExecutionService {
  private readonly inventory: InventoryService;
  private readonly tasks: ReplenishmentTaskService;
  private readonly demand: ReplenishmentDemandService;
  private readonly capacity: LocationCapacityService;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
    this.tasks = new ReplenishmentTaskService(db);
    this.demand = new ReplenishmentDemandService(db);
    this.capacity = new LocationCapacityService(db);
  }

  recordScan(input: {
    taskId: number;
    eventType:
      | "scan_source"
      | "scan_product"
      | "scan_batch"
      | "scan_target"
      | "quantity_confirm";
    deviceId: string;
    clientEventId: string;
    operatorId?: string | null;
    payload?: Record<string, unknown>;
  }): { duplicate: boolean; eventId: number; ok: boolean } {
    if (!input.deviceId?.trim() || !input.clientEventId?.trim()) {
      throw new ValidationError("replenishment_duplicate_client_event");
    }
    const task = this.tasks.getTask(input.taskId);
    const payload = input.payload ?? {};

    if (input.eventType === "scan_source") {
      const scanned = Number(payload.locationId);
      const holds = this.db
        .prepare(
          `SELECT source_location_id FROM replenishment_allocations
           WHERE task_id = ? AND status IN ('active','partially_released')
             AND remaining_held_quantity > 0`,
        )
        .all(input.taskId) as Array<{ source_location_id: number }>;
      if (!holds.some((h) => h.source_location_id === scanned)) {
        this.tasks.writeException(
          input.taskId,
          "replenishment_source_inventory_insufficient",
          "error",
          "Source scan mismatch",
        );
        throw new ValidationError("replenishment_source_mismatch");
      }
    }
    if (input.eventType === "scan_product") {
      if (Number(payload.productId) !== Number(task.product_id)) {
        throw new ValidationError("replenishment_product_mismatch");
      }
    }
    if (input.eventType === "scan_batch") {
      const scanned =
        payload.batchNo == null || payload.batchNo === ""
          ? null
          : String(payload.batchNo);
      const preferred =
        task.preferred_batch_no == null ? null : String(task.preferred_batch_no);
      if (preferred && scanned !== preferred) {
        this.tasks.writeException(
          input.taskId,
          "replenishment_batch_mismatch",
          "error",
          "Batch mismatch",
        );
        throw new ValidationError("replenishment_batch_mismatch");
      }
    }
    if (input.eventType === "scan_target") {
      if (Number(payload.locationId) !== Number(task.target_location_id)) {
        throw new ValidationError("replenishment_target_mismatch");
      }
    }

    const ev = this.tasks.writeEvent(
      input.taskId,
      input.eventType,
      payload,
      input.deviceId,
      input.clientEventId,
      input.operatorId ?? null,
    );
    return { ...ev, ok: true };
  }

  execute(input: {
    taskId: number;
    sourceLocationId: number;
    quantity: number;
    batchNo?: string | null;
    agingLayerId?: number | null;
    deviceId: string;
    clientEventId: string;
    operatorId?: string | null;
    operatorName?: string | null;
  }): Record<string, unknown> {
    if (!input.deviceId?.trim() || !input.clientEventId?.trim()) {
      throw new ValidationError("replenishment_duplicate_client_event");
    }

    const dupItem = this.db
      .prepare(
        `SELECT * FROM replenishment_task_items WHERE device_id = ? AND client_event_id = ?`,
      )
      .get(input.deviceId, input.clientEventId) as Record<string, unknown> | undefined;
    if (dupItem) {
      return { duplicate: true, item: dupItem, task: this.tasks.getTask(input.taskId) };
    }

    const qty = Number(input.quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new ValidationError("replenishment_quantity_invalid");
    }

    return this.db.transaction(() => {
      const task = this.tasks.getTask(input.taskId);
      const status = String(task.status);
      if (
        !["ready", "assigned", "in_progress", "partially_completed"].includes(status)
      ) {
        throw new ValidationError("replenishment_task_not_executable");
      }
      if (qty > Number(task.remaining_quantity)) {
        this.tasks.writeException(
          input.taskId,
          "replenishment_quantity_exceeded",
          "error",
          "Quantity exceeds remaining",
        );
        throw new ValidationError("replenishment_quantity_exceeded");
      }

      const targetLoc = this.db
        .prepare(
          `SELECT location_role, status FROM locations WHERE id = ?`,
        )
        .get(Number(task.target_location_id)) as Record<string, unknown> | undefined;
      if (!targetLoc || String(targetLoc.location_role) !== "picking") {
        throw new ValidationError("replenishment_target_not_picking_location");
      }
      if (String(targetLoc.status) !== "active") {
        throw new ValidationError("replenishment_location_inactive");
      }

      // Find matching source hold
      const hold = this.db
        .prepare(
          `SELECT * FROM replenishment_allocations
           WHERE task_id = ?
             AND source_location_id = ?
             AND status IN ('active', 'partially_released')
             AND remaining_held_quantity > 0
             AND expires_at > ?
           ORDER BY id
           LIMIT 1`,
        )
        .get(input.taskId, input.sourceLocationId, nowIso()) as
        | Record<string, unknown>
        | undefined;
      if (!hold) {
        this.tasks.writeException(
          input.taskId,
          "replenishment_source_hold_conflict",
          "error",
          "No active source hold",
        );
        throw new ValidationError("replenishment_source_hold_conflict");
      }
      if (qty > Number(hold.remaining_held_quantity)) {
        throw new ValidationError("replenishment_source_inventory_insufficient");
      }

      const batchNo =
        input.batchNo !== undefined
          ? input.batchNo
          : hold.batch_no == null
            ? null
            : String(hold.batch_no);

      // Re-validate source availability vs order reservations
      const relationId = Number(hold.inventory_relation_id);
      const rel = this.db
        .prepare(`SELECT quantity FROM product_locations WHERE id = ?`)
        .get(relationId) as { quantity: number } | undefined;
      if (!rel) throw new ValidationError("replenishment_source_inventory_insufficient");
      // Available besides OTHER holds: on_hand - order_res - other_holds
      // Our hold already accounts for this qty; ensure order reservation still respected:
      const orderReserved = this.db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS r
           FROM inventory_reservations
           WHERE inventory_relation_id = ? AND status = 'active'`,
        )
        .get(relationId) as { r: number };
      const otherHolds = this.db
        .prepare(
          `SELECT COALESCE(SUM(remaining_held_quantity), 0) AS h
           FROM replenishment_allocations
           WHERE inventory_relation_id = ?
             AND id != ?
             AND status IN ('active','partially_released')
             AND remaining_held_quantity > 0
             AND expires_at > ?`,
        )
        .get(relationId, Number(hold.id), nowIso()) as { h: number };
      const free = Number(rel.quantity) - Number(orderReserved.r) - Number(otherHolds.h);
      if (qty > free) {
        throw new ValidationError("replenishment_source_reserved");
      }

      // Capacity re-check at target
      const snap = this.capacity.snapshot(Number(task.target_location_id));
      if (snap.maxUnits != null) {
        const used =
          snap.occupancy.currentUnits + snap.occupancy.reservedUnits;
        if (used - Number(task.remaining_quantity) + qty > snap.maxUnits) {
          throw new ValidationError("replenishment_target_capacity_insufficient");
        }
      }

      const onHandTarget = this.demand.onHandAtLocation(
        Number(task.product_id),
        Number(task.target_location_id),
      );
      if (task.profile_id != null) {
        const profile = this.db
          .prepare(
            `SELECT maximum_quantity FROM replenishment_location_profiles WHERE id = ?`,
          )
          .get(Number(task.profile_id)) as { maximum_quantity: number } | undefined;
        if (profile && onHandTarget + qty > Number(profile.maximum_quantity)) {
          throw new ValidationError("replenishment_quantity_exceeded");
        }
      }

      const agingStrategy =
        String(task.aging_strategy) === "FEFO" ? ("FEFO" as const) : ("FIFO" as const);

      let transferResult;
      try {
        transferResult = this.inventory.transferInventory({
          productId: Number(task.product_id),
          sourceLocationId: input.sourceLocationId,
          targetLocationId: Number(task.target_location_id),
          batchNo,
          quantity: qty,
          sourceRef: String(task.task_no),
          sourceId: Number(task.id),
          correlationId: `repl-${task.id}-${input.clientEventId}`,
          operatorId: input.operatorId ?? null,
          operatorNameSnapshot: input.operatorName ?? null,
          deviceRef: input.deviceId,
          remark: "replenishment_transfer",
          agingStrategy,
        });
      } catch (err) {
        this.tasks.writeException(
          input.taskId,
          "replenishment_transfer_failed",
          "critical",
          err instanceof Error ? err.message : "transfer failed",
        );
        throw err;
      }

      const execNo =
        (
          this.db
            .prepare(
              `SELECT COALESCE(MAX(execution_no), 0) + 1 AS n
               FROM replenishment_task_items WHERE task_id = ?`,
            )
            .get(input.taskId) as { n: number }
        ).n;

      this.db
        .prepare(
          `INSERT INTO replenishment_task_items (
             task_id, execution_no, source_location_id, source_inventory_relation_id,
             aging_layer_id, batch_no, quantity,
             inventory_transaction_out_id, inventory_transaction_in_id, correlation_id,
             operator_id, device_id, client_event_id, created_at
           ) VALUES (?,?,?,?, ?,?,?, ?,?,?, ?,?,?,?)`,
        )
        .run(
          input.taskId,
          execNo,
          input.sourceLocationId,
          relationId,
          input.agingLayerId ?? hold.aging_layer_id ?? null,
          batchNo,
          qty,
          transferResult.outTransactionId,
          transferResult.inTransactionId,
          transferResult.correlationId,
          input.operatorId ?? null,
          input.deviceId,
          input.clientEventId,
          nowIso(),
        );

      const newRemainingHold = Number(hold.remaining_held_quantity) - qty;
      this.db
        .prepare(
          `UPDATE replenishment_allocations
           SET remaining_held_quantity = ?,
               status = CASE WHEN ? <= 0 THEN 'consumed' ELSE 'partially_released' END
           WHERE id = ?`,
        )
        .run(Math.max(0, newRemainingHold), newRemainingHold, Number(hold.id));

      // Reduce capacity reservation
      this.db
        .prepare(
          `UPDATE replenishment_capacity_reservations
           SET reserved_units = MAX(0, reserved_units - ?)
           WHERE task_id = ? AND released_at IS NULL`,
        )
        .run(qty, input.taskId);

      const completed = Number(task.completed_quantity) + qty;
      const remaining = Number(task.suggested_quantity) - completed;
      const newStatus =
        remaining <= 0
          ? "completed"
          : "partially_completed";
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE replenishment_tasks SET
             completed_quantity = ?,
             remaining_quantity = ?,
             status = ?,
             completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END,
             updated_at = ?
           WHERE id = ?`,
        )
        .run(completed, remaining, newStatus, newStatus, ts, ts, input.taskId);

      if (newStatus === "completed") {
        this.db
          .prepare(
            `UPDATE replenishment_capacity_reservations
             SET released_at = ?, reserved_units = 0
             WHERE task_id = ? AND released_at IS NULL`,
          )
          .run(ts, input.taskId);
        this.db
          .prepare(
            `UPDATE replenishment_allocations
             SET remaining_held_quantity = 0, status = 'consumed', released_at = ?
             WHERE task_id = ? AND status IN ('active','partially_released')`,
          )
          .run(ts, input.taskId);
      }

      this.tasks.writeEvent(
        input.taskId,
        "execute",
        {
          quantity: qty,
          sourceLocationId: input.sourceLocationId,
          outTx: transferResult.outTransactionId,
          inTx: transferResult.inTransactionId,
        },
        input.deviceId,
        `${input.clientEventId}:evt`,
        input.operatorId ?? null,
      );

      return {
        duplicate: false,
        quantity: qty,
        completedQuantity: completed,
        remainingQuantity: remaining,
        status: newStatus,
        transfer: transferResult,
        task: this.tasks.getTask(input.taskId),
      };
    })();
  }
}
