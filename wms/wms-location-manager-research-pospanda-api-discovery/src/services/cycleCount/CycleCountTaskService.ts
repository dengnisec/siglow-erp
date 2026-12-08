import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError, normalizeBatchNo } from "../../db/validation.js";
import { StocktakeService } from "../stocktake/StocktakeService.js";
import { CycleCountPolicyService } from "./CycleCountPolicyService.js";
import { isBlindRestrictedRole } from "./cycleCountPermissions.js";
import { mapTask } from "./CycleCountPlanService.js";
import type {
  ApprovalRules,
  CycleCountPolicy,
  CycleCountTask,
  RecountRules,
} from "./cycleCountTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function stripBlindFields<T extends Record<string, unknown>>(
  row: T,
  blind: boolean,
  role?: string | null,
): T {
  if (!blind || !isBlindRestrictedRole(role)) return row;
  const copy = { ...row };
  for (const key of [
    "snapshot_quantity",
    "snapshot_revision",
    "difference_quantity",
    "inventory_value",
    "expected_difference",
    "system_quantity",
    "historical_count_quantity",
  ]) {
    if (key in copy) delete copy[key];
  }
  return copy;
}

export class CycleCountTaskService {
  private readonly stocktake: StocktakeService;
  private readonly policies: CycleCountPolicyService;

  constructor(private readonly db: SqliteDatabase) {
    this.stocktake = new StocktakeService(db);
    this.policies = new CycleCountPolicyService(db);
  }

  getTask(id: number): CycleCountTask | null {
    const row = this.db
      .prepare(`SELECT * FROM cycle_count_tasks WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapTask(row) : null;
  }

  listTasksPage(input: {
    warehouseId: number;
    status?: string;
    page?: number;
    pageSize?: number;
  }): { items: CycleCountTask[]; total: number } {
    const page = input.page ?? 1;
    const pageSize = input.pageSize ?? 50;
    const params: unknown[] = [input.warehouseId];
    let where = `warehouse_id = ?`;
    if (input.status) {
      where += ` AND status = ?`;
      params.push(input.status);
    }
    const total = (
      this.db
        .prepare(`SELECT COUNT(*) AS c FROM cycle_count_tasks WHERE ${where}`)
        .get(...params) as { c: number }
    ).c;
    const items = (
      this.db
        .prepare(
          `SELECT * FROM cycle_count_tasks WHERE ${where}
           ORDER BY priority DESC, id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]
    ).map(mapTask);
    return { items, total };
  }

  assign(input: {
    taskId: number;
    operatorId: string;
    deviceId?: string | null;
    assignedBy?: string | null;
  }): CycleCountTask {
    const task = this.getTask(input.taskId);
    if (!task) throw new ValidationError("cycle_count_task_not_ready");
    if (!["pending", "assigned"].includes(task.status)) {
      throw new ValidationError("cycle_count_task_not_ready");
    }
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO cycle_count_assignments (
           task_id, operator_id, device_id, assigned_by, assigned_at, status
         ) VALUES (?, ?, ?, ?, ?, 'assigned')`,
      )
      .run(
        input.taskId,
        input.operatorId,
        input.deviceId ?? null,
        input.assignedBy ?? null,
        ts,
      );
    this.db
      .prepare(
        `UPDATE cycle_count_tasks SET status = 'assigned', updated_at = ? WHERE id = ?`,
      )
      .run(ts, input.taskId);
    this.writeEvent({
      eventType: "task_assigned",
      taskId: input.taskId,
      operatorId: input.operatorId,
      deviceId: input.deviceId ?? null,
      payload: { assignedBy: input.assignedBy ?? null },
    });
    return this.getTask(input.taskId)!;
  }

  start(input: {
    taskId: number;
    operatorId?: string | null;
    deviceId?: string | null;
    clientEventId?: string | null;
    role?: string | null;
  }): {
    task: CycleCountTask;
    items: Record<string, unknown>[];
    inventory_unchanged: true;
  } {
    if (input.clientEventId) {
      const dup = this.findEvent(input.clientEventId);
      if (dup) {
        return {
          ...this.taskDetail(input.taskId, input.role),
          inventory_unchanged: true,
        };
      }
    }

    const run = this.db.transaction(() => {
      const task = this.getTask(input.taskId);
      if (!task) throw new ValidationError("cycle_count_task_not_ready");
      if (!task.stocktake_order_id) {
        throw new ValidationError("cycle_count_task_not_ready");
      }
      if (!["pending", "assigned"].includes(task.status)) {
        throw new ValidationError("cycle_count_task_not_ready");
      }

      const order = this.stocktake.getOrder(task.stocktake_order_id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      if (order.status === "draft") {
        this.stocktake.start(task.stocktake_order_id);
      }

      // Link stocktake items to cycle task items
      const stItems = this.db
        .prepare(
          `SELECT id, product_id, location_id, batch_no, snapshot_quantity, snapshot_revision
           FROM stocktake_items WHERE stocktake_order_id = ?`,
        )
        .all(task.stocktake_order_id) as Array<{
        id: number;
        product_id: number;
        location_id: number;
        batch_no: string | null;
        snapshot_quantity: number;
        snapshot_revision: number;
      }>;

      const ts = nowIso();
      for (const si of stItems) {
        this.db
          .prepare(
            `UPDATE cycle_count_task_items
             SET stocktake_item_id = ?, updated_at = ?
             WHERE task_id = ?
               AND product_id = ?
               AND location_id = ?
               AND COALESCE(batch_no, '') = COALESCE(?, '')`,
          )
          .run(
            si.id,
            ts,
            task.id,
            si.product_id,
            si.location_id,
            normalizeBatchNo(si.batch_no),
          );
      }

      this.db
        .prepare(
          `UPDATE cycle_count_tasks
           SET status = 'in_progress', started_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(ts, ts, task.id);

      this.db
        .prepare(
          `UPDATE cycle_count_plans SET status = 'in_progress', updated_at = ?
           WHERE id = ? AND status = 'published'`,
        )
        .run(ts, task.plan_id);

      this.writeEvent({
        eventType: "task_started",
        taskId: task.id,
        planId: task.plan_id,
        operatorId: input.operatorId ?? null,
        deviceId: input.deviceId ?? null,
        clientEventId: input.clientEventId ?? null,
      });
    });

    run();
    return {
      ...this.taskDetail(input.taskId, input.role),
      inventory_unchanged: true,
    };
  }

  taskDetail(
    taskId: number,
    role?: string | null,
  ): { task: CycleCountTask; items: Record<string, unknown>[] } {
    const task = this.getTask(taskId);
    if (!task) throw new ValidationError("cycle_count_task_not_ready");
    const blind = task.is_blind === 1;
    const rows = this.db
      .prepare(
        `SELECT
           ti.*,
           p.reference AS product_reference,
           p.barcode AS product_barcode,
           l.location_code,
           si.snapshot_quantity,
           si.snapshot_revision,
           si.counted_quantity,
           si.difference_quantity
         FROM cycle_count_task_items ti
         JOIN products p ON p.id = ti.product_id
         JOIN locations l ON l.id = ti.location_id
         LEFT JOIN stocktake_items si ON si.id = ti.stocktake_item_id
         WHERE ti.task_id = ?
         ORDER BY ti.id`,
      )
      .all(taskId) as Record<string, unknown>[];

    return {
      task,
      items: rows.map((r) => stripBlindFields(r, blind, role)),
    };
  }

  scanLocation(input: {
    taskId: number;
    locationCode: string;
    role?: string | null;
  }): Record<string, unknown> {
    const task = this.getTask(input.taskId);
    if (!task || task.status !== "in_progress") {
      throw new ValidationError("cycle_count_task_not_ready");
    }
    const loc = this.db
      .prepare(
        `SELECT id, location_code FROM locations
         WHERE warehouse_id = ? AND location_code = ?`,
      )
      .get(task.warehouse_id, input.locationCode) as
      | { id: number; location_code: string }
      | undefined;
    if (!loc) throw new ValidationError("cycle_count_wrong_location");
    const inScope = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM cycle_count_task_items
         WHERE task_id = ? AND location_id = ?`,
      )
      .get(task.id, loc.id) as { c: number };
    if (inScope.c === 0) throw new ValidationError("cycle_count_wrong_location");
    return { location_id: loc.id, location_code: loc.location_code, ok: true };
  }

  scanProduct(input: {
    taskId: number;
    barcodeOrRef: string;
    locationId?: number;
  }): Record<string, unknown> {
    const task = this.getTask(input.taskId);
    if (!task || task.status !== "in_progress") {
      throw new ValidationError("cycle_count_task_not_ready");
    }
    const product = this.db
      .prepare(
        `SELECT id, reference, barcode, name FROM products
         WHERE barcode = ? OR reference = ? LIMIT 1`,
      )
      .get(input.barcodeOrRef, input.barcodeOrRef) as
      | { id: number; reference: string; barcode: string | null; name: string }
      | undefined;
    if (!product) throw new ValidationError("cycle_count_wrong_product");
    let sql = `SELECT COUNT(*) AS c FROM cycle_count_task_items WHERE task_id = ? AND product_id = ?`;
    const params: unknown[] = [task.id, product.id];
    if (input.locationId != null) {
      sql += ` AND location_id = ?`;
      params.push(input.locationId);
    }
    const inScope = this.db.prepare(sql).get(...params) as { c: number };
    if (inScope.c === 0) throw new ValidationError("cycle_count_wrong_product");
    return {
      product_id: product.id,
      reference: product.reference,
      barcode: product.barcode,
      name: product.name,
      ok: true,
    };
  }

  /**
   * Submit count quantity. Difference is computed in Main from snapshot.
   * Does NOT adjust inventory.
   */
  countSubmit(input: {
    taskId: number;
    taskItemId: number;
    countedQuantity: number;
    batchNo?: string | null;
    operatorId?: string | null;
    deviceId?: string | null;
    clientEventId?: string | null;
    role?: string | null;
  }): {
    item: Record<string, unknown>;
    inventory_unchanged: true;
  } {
    if (input.clientEventId) {
      const dup = this.findEvent(input.clientEventId);
      if (dup) {
        const detail = this.taskDetail(input.taskId, input.role);
        const item = detail.items.find((i) => i.id === input.taskItemId);
        if (item) return { item, inventory_unchanged: true };
      }
    }

    if (
      !Number.isInteger(input.countedQuantity) ||
      input.countedQuantity < 0
    ) {
      throw new ValidationError("cycle_count_quantity_invalid");
    }

    const run = this.db.transaction(() => {
      const task = this.getTask(input.taskId);
      if (!task || task.status !== "in_progress") {
        throw new ValidationError("cycle_count_task_not_ready");
      }
      const ti = this.db
        .prepare(
          `SELECT * FROM cycle_count_task_items WHERE id = ? AND task_id = ?`,
        )
        .get(input.taskItemId, input.taskId) as Record<string, unknown> | undefined;
      if (!ti) throw new ValidationError("ITEM_NOT_FOUND");
      if (!ti.stocktake_item_id) {
        throw new ValidationError("cycle_count_task_not_ready");
      }

      if (input.batchNo !== undefined) {
        const expected = normalizeBatchNo(ti.batch_no as string | null);
        const got = normalizeBatchNo(input.batchNo);
        if (expected !== got) {
          throw new ValidationError("cycle_count_batch_mismatch");
        }
      }

      // Main computes difference via stocktake updateCount
      this.stocktake.updateCount(
        task.stocktake_order_id!,
        ti.stocktake_item_id as number,
        input.countedQuantity,
      );

      const si = this.db
        .prepare(
          `SELECT snapshot_quantity, counted_quantity, difference_quantity, snapshot_revision
           FROM stocktake_items WHERE id = ?`,
        )
        .get(ti.stocktake_item_id as number) as {
        snapshot_quantity: number;
        counted_quantity: number;
        difference_quantity: number;
        snapshot_revision: number;
      };

      const ts = nowIso();
      const isRecount = ti.status === "recount_required" || ti.recount_quantity != null;

      if (isRecount) {
        if (
          this.policyRequiresDifferentOperator(task) &&
          ti.first_counted_by &&
          input.operatorId &&
          ti.first_counted_by === input.operatorId
        ) {
          this.writeException({
            code: "cycle_count_recount_operator_conflict",
            taskId: task.id,
            taskItemId: input.taskItemId,
            severity: "error",
            auditAnomaly: true,
          });
          throw new ValidationError("cycle_count_recount_operator_conflict");
        }
        this.db
          .prepare(
            `UPDATE cycle_count_task_items SET
               recount_quantity = ?, recount_by = ?, recount_at = ?,
               difference_quantity = ?, status = 'pending_review', updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.countedQuantity,
            input.operatorId ?? null,
            ts,
            si.difference_quantity,
            ts,
            input.taskItemId,
          );
      } else {
        this.db
          .prepare(
            `UPDATE cycle_count_task_items SET
               first_counted_quantity = ?, first_counted_by = ?, first_counted_at = ?,
               difference_quantity = ?, status = 'counted', updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.countedQuantity,
            input.operatorId ?? null,
            ts,
            si.difference_quantity,
            ts,
            input.taskItemId,
          );
      }

      this.writeEvent({
        eventType: "count_submit",
        taskId: task.id,
        taskItemId: input.taskItemId,
        operatorId: input.operatorId ?? null,
        deviceId: input.deviceId ?? null,
        clientEventId: input.clientEventId ?? null,
        payload: {
          countedQuantity: input.countedQuantity,
          // never trust renderer difference — Main stores computed
          difference: si.difference_quantity,
        },
      });
    });

    run();
    const detail = this.taskDetail(input.taskId, input.role);
    const item = detail.items.find((i) => i.id === input.taskItemId)!;
    return { item, inventory_unchanged: true };
  }

  completeTask(input: {
    taskId: number;
    operatorId?: string | null;
    clientEventId?: string | null;
  }): { task: CycleCountTask; inventory_unchanged: true } {
    if (input.clientEventId) {
      const dup = this.findEvent(input.clientEventId);
      if (dup) {
        return { task: this.getTask(input.taskId)!, inventory_unchanged: true };
      }
    }

    const run = this.db.transaction(() => {
      const task = this.getTask(input.taskId);
      if (!task || task.status !== "in_progress") {
        throw new ValidationError("cycle_count_task_not_ready");
      }
      const uncounted = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM cycle_count_task_items
           WHERE task_id = ? AND first_counted_quantity IS NULL`,
        )
        .get(task.id) as { c: number };
      if (uncounted.c > 0) throw new ValidationError("UNCOUNTED_ITEMS");

      const policy = this.getPolicyForTask(task);
      const items = this.db
        .prepare(`SELECT * FROM cycle_count_task_items WHERE task_id = ?`)
        .all(task.id) as Record<string, unknown>[];

      const ts = nowIso();
      let needsRecount = false;
      let needsApproval = false;

      for (const item of items) {
        const snapshot = this.db
          .prepare(
            `SELECT snapshot_quantity FROM stocktake_items WHERE id = ?`,
          )
          .get(item.stocktake_item_id as number) as
          | { snapshot_quantity: number }
          | undefined;
        const snap = snapshot?.snapshot_quantity ?? 0;
        const counted = item.first_counted_quantity as number;
        const diff = counted - snap;
        const abc = this.lookupAbc(task.warehouse_id, item.product_id as number);

        if (this.needsRecount(diff, snap, abc, policy.recount_rules, policy)) {
          needsRecount = true;
          this.db
            .prepare(
              `UPDATE cycle_count_task_items SET status = 'recount_required', updated_at = ? WHERE id = ?`,
            )
            .run(ts, item.id);
          this.db
            .prepare(
              `INSERT INTO cycle_count_reviews (
                 task_id, task_item_id, stocktake_item_id, status,
                 first_count, snapshot_quantity, difference_quantity,
                 approval_required, created_at, updated_at
               ) VALUES (?, ?, ?, 'recount_required', ?, ?, ?, 0, ?, ?)`,
            )
            .run(
              task.id,
              item.id,
              item.stocktake_item_id,
              counted,
              snap,
              diff,
              ts,
              ts,
            );
          continue;
        }

        const approvalRequired = this.needsApproval(
          diff,
          snap,
          abc,
          policy.approval_rules,
        );
        if (approvalRequired || diff !== 0) {
          needsApproval = true;
          this.db
            .prepare(
              `UPDATE cycle_count_task_items SET
                 status = ?, snapshot_quantity_at_review = ?, difference_quantity = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              approvalRequired ? "pending_approval" : "pending_review",
              snap,
              diff,
              ts,
              item.id,
            );
          this.db
            .prepare(
              `INSERT INTO cycle_count_reviews (
                 task_id, task_item_id, stocktake_item_id, status,
                 first_count, snapshot_quantity, difference_quantity,
                 approval_required, approval_reasons_json, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              task.id,
              item.id,
              item.stocktake_item_id,
              approvalRequired ? "pending_review" : "pending_review",
              counted,
              snap,
              diff,
              approvalRequired ? 1 : 0,
              JSON.stringify(approvalRequired ? ["policy"] : []),
              ts,
              ts,
            );
        } else {
          this.db
            .prepare(
              `UPDATE cycle_count_task_items SET status = 'approved', difference_quantity = 0, updated_at = ? WHERE id = ?`,
            )
            .run(ts, item.id);
        }
      }

      let status: CycleCountTask["status"] = "pending_review";
      if (needsRecount) status = "recount_required";
      else if (needsApproval) status = "pending_approval";
      else status = "pending_approval"; // still go through review for zero-diff complete path

      // If all zero-diff approved, mark adjustment_pending with nothing to adjust
      const allApproved = items.every((i) => {
        const st = this.db
          .prepare(`SELECT status FROM cycle_count_task_items WHERE id = ?`)
          .get(i.id as number) as { status: string };
        return st.status === "approved";
      });
      if (allApproved) status = "completed";

      this.db
        .prepare(
          `UPDATE cycle_count_tasks SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END, updated_at = ? WHERE id = ?`,
        )
        .run(status, status, ts, ts, task.id);

      if (task.stocktake_order_id) {
        // Move stocktake to review without adjusting — cycle path owns adjust
        this.db
          .prepare(
            `UPDATE stocktake_orders SET status = 'review', updated_at = ?
             WHERE id = ? AND status = 'counting'`,
          )
          .run(ts, task.stocktake_order_id);
      }

      this.writeEvent({
        eventType: "task_complete",
        taskId: task.id,
        operatorId: input.operatorId ?? null,
        clientEventId: input.clientEventId ?? null,
        payload: { status },
      });
    });

    run();
    return { task: this.getTask(input.taskId)!, inventory_unchanged: true };
  }

  createRecount(input: {
    taskId: number;
    taskItemIds?: number[];
    assignedOperatorId?: string | null;
    createdBy?: string | null;
  }): CycleCountTask {
    const task = this.getTask(input.taskId);
    if (!task) throw new ValidationError("cycle_count_task_not_ready");
    const ts = nowIso();
    const ids =
      input.taskItemIds ??
      (
        this.db
          .prepare(
            `SELECT id FROM cycle_count_task_items WHERE task_id = ? AND status = 'recount_required'`,
          )
          .all(task.id) as Array<{ id: number }>
      ).map((r) => r.id);

    this.db.transaction(() => {
      for (const id of ids) {
        // Preserve first_counted_*; clear only recount fields; keep status recount_required
        this.db
          .prepare(
            `UPDATE cycle_count_task_items SET
               recount_quantity = NULL, recount_by = NULL, recount_at = NULL,
               status = 'recount_required', updated_at = ?
             WHERE id = ?`,
          )
          .run(ts, id);
      }
      this.db
        .prepare(
          `UPDATE cycle_count_tasks SET status = 'in_progress', is_blind = 1, count_type = 'RECOUNT', updated_at = ? WHERE id = ?`,
        )
        .run(ts, task.id);

      // Re-open stocktake for recount submissions (do not wipe first stocktake counts)
      if (task.stocktake_order_id) {
        this.db
          .prepare(
            `UPDATE stocktake_orders SET status = 'counting', updated_at = ?
             WHERE id = ? AND status IN ('review','counting')`,
          )
          .run(ts, task.stocktake_order_id);
      }

      if (input.assignedOperatorId) {
        this.db
          .prepare(
            `INSERT INTO cycle_count_assignments (
               task_id, operator_id, assigned_by, assigned_at, status
             ) VALUES (?, ?, ?, ?, 'assigned')`,
          )
          .run(task.id, input.assignedOperatorId, input.createdBy ?? null, ts);
      }

      this.writeEvent({
        eventType: "recount_created",
        taskId: task.id,
        operatorId: typeof input.createdBy === "string" ? input.createdBy : null,
        payload: { itemIds: ids },
      });
    })();

    return this.getTask(input.taskId)!;
  }

  private needsRecount(
    diff: number,
    snapshot: number,
    abc: string | null,
    rules: RecountRules,
    policy: CycleCountPolicy,
  ): boolean {
    if (diff === 0) return false;
    if (rules.abc_a_any_diff && abc === "A") return true;
    if (Math.abs(diff) >= rules.absolute_qty_threshold) return true;
    const pct = snapshot === 0 ? 100 : (Math.abs(diff) / snapshot) * 100;
    if (pct >= rules.percent_threshold) return true;
    if (
      rules.high_value_any_diff &&
      policy.high_value_threshold != null
    ) {
      // value check deferred if unknown
    }
    return false;
  }

  private needsApproval(
    diff: number,
    snapshot: number,
    abc: string | null,
    rules: ApprovalRules,
  ): boolean {
    if (diff === 0) return false;
    if (rules.abc_a_any_diff && abc === "A") return true;
    const pct = snapshot === 0 ? 100 : (Math.abs(diff) / snapshot) * 100;
    if (abc === "B" && pct > rules.abc_b_percent) return true;
    if (abc === "C" && pct > rules.abc_c_percent) return true;
    if (!abc && pct > rules.abc_b_percent) return true;
    if (Math.abs(diff) >= rules.absolute_qty_threshold) return true;
    return true; // any remaining variance needs at least review/approval for cycle path
  }

  private lookupAbc(warehouseId: number, productId: number): string | null {
    const row = this.db
      .prepare(
        `SELECT abc_class FROM abc_classification_results
         WHERE warehouse_id = ? AND product_id = ? AND is_current = 1`,
      )
      .get(warehouseId, productId) as { abc_class: string } | undefined;
    return row?.abc_class ?? null;
  }

  private getPolicyForTask(task: CycleCountTask): CycleCountPolicy {
    const plan = this.db
      .prepare(`SELECT policy_id FROM cycle_count_plans WHERE id = ?`)
      .get(task.plan_id) as { policy_id: number };
    return this.policies.get(plan.policy_id) ?? this.policies.getActiveForWarehouse(task.warehouse_id);
  }

  private policyRequiresDifferentOperator(task: CycleCountTask): boolean {
    return this.getPolicyForTask(task).recount_require_different_operator === 1;
  }

  private findEvent(clientEventId: string): { id: number } | undefined {
    return this.db
      .prepare(`SELECT id FROM cycle_count_events WHERE client_event_id = ?`)
      .get(clientEventId) as { id: number } | undefined;
  }

  private writeEvent(input: {
    eventType: string;
    planId?: number | null;
    taskId?: number | null;
    taskItemId?: number | null;
    operatorId?: string | null;
    deviceId?: string | null;
    clientEventId?: string | null;
    payload?: unknown;
  }): void {
    if (input.clientEventId) {
      const dup = this.findEvent(input.clientEventId);
      if (dup) return;
    }
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO cycle_count_events (
           event_type, plan_id, task_id, task_item_id, operator_id, device_id,
           client_event_id, occurred_at, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventType,
        input.planId ?? null,
        input.taskId ?? null,
        input.taskItemId ?? null,
        input.operatorId ?? null,
        input.deviceId ?? null,
        input.clientEventId ?? null,
        ts,
        JSON.stringify(input.payload ?? {}),
        ts,
      );
  }

  private writeException(input: {
    code: string;
    severity: string;
    taskId?: number;
    taskItemId?: number;
    auditAnomaly?: boolean;
    message?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO cycle_count_exceptions (
           code, severity, task_id, task_item_id, message, audit_anomaly, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.code,
        input.severity,
        input.taskId ?? null,
        input.taskItemId ?? null,
        input.message ?? input.code,
        input.auditAnomaly ? 1 : 0,
        nowIso(),
      );
  }
}
