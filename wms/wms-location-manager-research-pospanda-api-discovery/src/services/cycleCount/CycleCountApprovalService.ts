import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { StocktakeService } from "../stocktake/StocktakeService.js";
import { mapTask } from "./CycleCountPlanService.js";
import type { CycleCountTask } from "./cycleCountTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Review / approve / adjust for cycle count.
 * Only approved adjustment mutates inventory via InventoryService.
 */
export class CycleCountApprovalService {
  private readonly inventory: InventoryService;
  private readonly stocktake: StocktakeService;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
    this.stocktake = new StocktakeService(db);
  }

  review(input: {
    taskId: number;
    taskItemId: number;
    action: "ok" | "recount_required" | "reject";
    reviewedBy: string;
    remark?: string | null;
  }): Record<string, unknown> {
    const ts = nowIso();
    const run = this.db.transaction(() => {
      const review = this.db
        .prepare(
          `SELECT * FROM cycle_count_reviews
           WHERE task_id = ? AND task_item_id = ?
           ORDER BY id DESC LIMIT 1`,
        )
        .get(input.taskId, input.taskItemId) as Record<string, unknown> | undefined;
      if (!review) throw new ValidationError("cycle_count_approval_missing");

      if (input.action === "recount_required") {
        this.db
          .prepare(
            `UPDATE cycle_count_reviews SET status = 'recount_required', reviewed_by = ?, reviewed_at = ?, remark = ?, updated_at = ? WHERE id = ?`,
          )
          .run(input.reviewedBy, ts, input.remark ?? null, ts, review.id);
        this.db
          .prepare(
            `UPDATE cycle_count_task_items SET status = 'recount_required', updated_at = ? WHERE id = ?`,
          )
          .run(ts, input.taskItemId);
        this.db
          .prepare(
            `UPDATE cycle_count_tasks SET status = 'recount_required', updated_at = ? WHERE id = ?`,
          )
          .run(ts, input.taskId);
      } else if (input.action === "reject") {
        this.db
          .prepare(
            `UPDATE cycle_count_reviews SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, remark = ?, updated_at = ? WHERE id = ?`,
          )
          .run(input.reviewedBy, ts, input.remark ?? null, ts, review.id);
        this.db
          .prepare(
            `UPDATE cycle_count_task_items SET status = 'rejected', updated_at = ? WHERE id = ?`,
          )
          .run(ts, input.taskItemId);
      } else {
        this.db
          .prepare(
            `UPDATE cycle_count_reviews SET status = 'pending_review', reviewed_by = ?, reviewed_at = ?, remark = ?, updated_at = ? WHERE id = ?`,
          )
          .run(input.reviewedBy, ts, input.remark ?? null, ts, review.id);
      }

      this.writeEvent({
        eventType: "review",
        taskId: input.taskId,
        taskItemId: input.taskItemId,
        operatorId: input.reviewedBy,
        payload: { action: input.action },
      });
    });
    run();
    return this.db
      .prepare(`SELECT * FROM cycle_count_task_items WHERE id = ?`)
      .get(input.taskItemId) as Record<string, unknown>;
  }

  approve(input: {
    taskId: number;
    taskItemId: number;
    /** Main decides approved qty — renderer may suggest but Main recomputes from recount/first. */
    useRecount?: boolean;
    approverId: string;
    reason?: string | null;
    clientEventId?: string | null;
  }): { item: Record<string, unknown>; inventory_unchanged: true } {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(`SELECT id FROM cycle_count_approvals WHERE client_event_id = ?`)
        .get(input.clientEventId) as { id: number } | undefined;
      if (dup) {
        return {
          item: this.db
            .prepare(`SELECT * FROM cycle_count_task_items WHERE id = ?`)
            .get(input.taskItemId) as Record<string, unknown>,
          inventory_unchanged: true,
        };
      }
    }

    const run = this.db.transaction(() => {
      const ti = this.db
        .prepare(
          `SELECT * FROM cycle_count_task_items WHERE id = ? AND task_id = ?`,
        )
        .get(input.taskItemId, input.taskId) as Record<string, unknown> | undefined;
      if (!ti) throw new ValidationError("ITEM_NOT_FOUND");

      const review = this.db
        .prepare(
          `SELECT * FROM cycle_count_reviews
           WHERE task_item_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(input.taskItemId) as Record<string, unknown> | undefined;
      if (!review) throw new ValidationError("cycle_count_approval_missing");

      const approvedQty =
        input.useRecount && ti.recount_quantity != null
          ? (ti.recount_quantity as number)
          : (ti.first_counted_quantity as number);

      if (approvedQty == null || !Number.isInteger(approvedQty) || approvedQty < 0) {
        throw new ValidationError("cycle_count_quantity_invalid");
      }

      const ts = nowIso();
      this.db
        .prepare(
          `INSERT INTO cycle_count_approvals (
             review_id, task_item_id, action, approved_quantity, approver_id, reason, client_event_id, created_at
           ) VALUES (?, ?, 'approve', ?, ?, ?, ?, ?)`,
        )
        .run(
          review.id,
          input.taskItemId,
          approvedQty,
          input.approverId,
          input.reason ?? null,
          input.clientEventId ?? null,
          ts,
        );

      this.db
        .prepare(
          `UPDATE cycle_count_reviews SET status = 'approved', updated_at = ? WHERE id = ?`,
        )
        .run(ts, review.id);
      this.db
        .prepare(
          `UPDATE cycle_count_task_items SET
             approved_quantity = ?, status = 'approved', updated_at = ?
           WHERE id = ?`,
        )
        .run(approvedQty, ts, input.taskItemId);

      this.writeEvent({
        eventType: "approve",
        taskId: input.taskId,
        taskItemId: input.taskItemId,
        operatorId: input.approverId,
        clientEventId: input.clientEventId
          ? `${input.clientEventId}:evt`
          : null,
        payload: { approvedQty },
      });
    });
    run();
    return {
      item: this.db
        .prepare(`SELECT * FROM cycle_count_task_items WHERE id = ?`)
        .get(input.taskItemId) as Record<string, unknown>,
      inventory_unchanged: true,
    };
  }

  reject(input: {
    taskId: number;
    taskItemId: number;
    approverId: string;
    reason?: string | null;
    clientEventId?: string | null;
  }): { item: Record<string, unknown>; inventory_unchanged: true } {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(`SELECT id FROM cycle_count_approvals WHERE client_event_id = ?`)
        .get(input.clientEventId) as { id: number } | undefined;
      if (dup) {
        return {
          item: this.db
            .prepare(`SELECT * FROM cycle_count_task_items WHERE id = ?`)
            .get(input.taskItemId) as Record<string, unknown>,
          inventory_unchanged: true,
        };
      }
    }

    const ts = nowIso();
    this.db.transaction(() => {
      const review = this.db
        .prepare(
          `SELECT * FROM cycle_count_reviews WHERE task_item_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(input.taskItemId) as Record<string, unknown> | undefined;
      if (!review) throw new ValidationError("cycle_count_approval_missing");
      this.db
        .prepare(
          `INSERT INTO cycle_count_approvals (
             review_id, task_item_id, action, approved_quantity, approver_id, reason, client_event_id, created_at
           ) VALUES (?, ?, 'reject', NULL, ?, ?, ?, ?)`,
        )
        .run(
          review.id,
          input.taskItemId,
          input.approverId,
          input.reason ?? null,
          input.clientEventId ?? null,
          ts,
        );
      this.db
        .prepare(
          `UPDATE cycle_count_reviews SET status = 'rejected', updated_at = ? WHERE id = ?`,
        )
        .run(ts, review.id);
      this.db
        .prepare(
          `UPDATE cycle_count_task_items SET status = 'rejected', updated_at = ? WHERE id = ?`,
        )
        .run(ts, input.taskItemId);
    })();

    return {
      item: this.db
        .prepare(`SELECT * FROM cycle_count_task_items WHERE id = ?`)
        .get(input.taskItemId) as Record<string, unknown>,
      inventory_unchanged: true,
    };
  }

  /**
   * Adjust approved items via InventoryService in a single transaction.
   * Uses expected quantity = snapshot + revision ABA protection.
   */
  adjust(input: {
    taskId: number;
    taskItemIds?: number[];
    operatorId: string;
    clientEventId?: string | null;
  }): {
    task: CycleCountTask;
    adjusted: number;
    conflicts: unknown[];
  } {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(
          `SELECT id FROM cycle_count_events
           WHERE client_event_id = ? AND event_type = 'adjust'`,
        )
        .get(input.clientEventId) as { id: number } | undefined;
      if (dup) {
        return {
          task: mapTask(
            this.db
              .prepare(`SELECT * FROM cycle_count_tasks WHERE id = ?`)
              .get(input.taskId) as Record<string, unknown>,
          ),
          adjusted: 0,
          conflicts: [],
        };
      }
    }

    let adjusted = 0;
    const conflicts: unknown[] = [];

    const run = this.db.transaction(() => {
      const taskRow = this.db
        .prepare(`SELECT * FROM cycle_count_tasks WHERE id = ?`)
        .get(input.taskId) as Record<string, unknown> | undefined;
      if (!taskRow) throw new ValidationError("cycle_count_task_not_ready");
      const task = mapTask(taskRow);
      if (!task.stocktake_order_id) {
        throw new ValidationError("cycle_count_task_not_ready");
      }

      const order = this.stocktake.getOrder(task.stocktake_order_id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");

      const items = (
        input.taskItemIds
          ? this.db
              .prepare(
                `SELECT * FROM cycle_count_task_items
                 WHERE task_id = ? AND id IN (${input.taskItemIds.map(() => "?").join(",")})
                   AND status = 'approved'`,
              )
              .all(input.taskId, ...input.taskItemIds)
          : this.db
              .prepare(
                `SELECT * FROM cycle_count_task_items
                 WHERE task_id = ? AND status = 'approved' AND approved_quantity IS NOT NULL`,
              )
              .all(input.taskId)
      ) as Record<string, unknown>[];

      const correlationId = InventoryService.newCorrelationId();
      const ts = nowIso();
      const policyConflict =
        (
          this.db
            .prepare(
              `SELECT conflict_strategy FROM cycle_count_policies p
               JOIN cycle_count_plans pl ON pl.policy_id = p.id
               WHERE pl.id = ?`,
            )
            .get(task.plan_id) as { conflict_strategy: string } | undefined
        )?.conflict_strategy ?? "CONFLICT_ON_CHANGE";

      for (const item of items) {
        if (item.approved_quantity == null) {
          throw new ValidationError("cycle_count_approval_missing");
        }
        const si = this.db
          .prepare(
            `SELECT * FROM stocktake_items WHERE id = ?`,
          )
          .get(item.stocktake_item_id as number) as {
          id: number;
          product_id: number;
          location_id: number;
          batch_no: string | null;
          snapshot_quantity: number;
          snapshot_revision: number;
        };

        const current = this.db
          .prepare(
            `SELECT quantity, revision FROM product_locations
             WHERE product_id = ? AND location_id = ? AND COALESCE(batch_no,'') = COALESCE(?, '')`,
          )
          .get(si.product_id, si.location_id, si.batch_no) as
          | { quantity: number; revision: number }
          | undefined;

        if (!current) {
          // zero target when no row and approved is 0 is ok via adjust path creating?
          // InventoryService handles missing rows — check conflict first
        }

        if (policyConflict === "CONFLICT_ON_CHANGE" && current) {
          if (
            current.quantity !== si.snapshot_quantity ||
            current.revision !== si.snapshot_revision
          ) {
            // ABA: same qty different revision still conflict
            conflicts.push({
              taskItemId: item.id,
              code: "cycle_count_snapshot_conflict",
              snapshotQuantity: si.snapshot_quantity,
              currentQuantity: current.quantity,
              snapshotRevision: si.snapshot_revision,
              currentRevision: current.revision,
            });
            this.db
              .prepare(
                `UPDATE cycle_count_task_items SET status = 'conflict', updated_at = ? WHERE id = ?`,
              )
              .run(ts, item.id);
            this.db
              .prepare(
                `INSERT INTO cycle_count_exceptions (
                   code, severity, task_id, task_item_id, message, audit_anomaly, created_at
                 ) VALUES ('cycle_count_snapshot_conflict', 'critical', ?, ?, ?, 1, ?)`,
              )
              .run(task.id, item.id, "snapshot changed during count", ts);
            continue;
          }
        }

        const target = item.approved_quantity as number;
        if (target === si.snapshot_quantity) {
          this.db
            .prepare(
              `UPDATE cycle_count_task_items SET status = 'adjusted', updated_at = ? WHERE id = ?`,
            )
            .run(ts, item.id);
          continue;
        }

        try {
          this.inventory.adjustInventoryToQuantity({
            productId: si.product_id,
            locationId: si.location_id,
            batchNo: si.batch_no,
            expectedCurrentQuantity: si.snapshot_quantity,
            targetQuantity: target,
            audit: {
              transactionType: "stocktake_adjustment",
              sourceType: "stocktake_order",
              sourceRef: order.order_no,
              sourceId: order.id,
              sourceLineId: si.id,
              correlationId,
              operatorId: input.operatorId,
              operatorNameSnapshot: input.operatorId,
              deviceRef: "cycle-count",
              reason: "cycle_count_approved_adjustment",
              remark: `plan_task=${task.task_no};approved=${target};snapshot=${si.snapshot_quantity};approver=${input.operatorId}`,
            },
          });
          adjusted += 1;
          this.db
            .prepare(
              `UPDATE cycle_count_task_items SET status = 'adjusted', updated_at = ? WHERE id = ?`,
            )
            .run(ts, item.id);
          this.db
            .prepare(
              `UPDATE cycle_count_reviews SET status = 'adjusted', updated_at = ?
               WHERE task_item_id = ?`,
            )
            .run(ts, item.id);
        } catch (err) {
          conflicts.push({
            taskItemId: item.id,
            code: "cycle_count_adjustment_conflict",
            error: err instanceof Error ? err.message : String(err),
          });
          this.db
            .prepare(
              `UPDATE cycle_count_task_items SET status = 'conflict', updated_at = ? WHERE id = ?`,
            )
            .run(ts, item.id);
        }
      }

      // Complete stocktake order without going through StocktakeService.complete
      const pending = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM cycle_count_task_items
           WHERE task_id = ? AND status IN ('pending','counted','pending_review','pending_approval','recount_required','approved')`,
        )
        .get(task.id) as { c: number };

      if (pending.c === 0 && conflicts.length === 0) {
        this.db
          .prepare(
            `UPDATE stocktake_orders SET status = 'completed', completed_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(ts, ts, task.stocktake_order_id);
        this.db
          .prepare(
            `UPDATE cycle_count_tasks SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?`,
          )
          .run(ts, ts, task.id);

        const openTasks = this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM cycle_count_tasks
             WHERE plan_id = ? AND status NOT IN ('completed','cancelled')`,
          )
          .get(task.plan_id) as { c: number };
        if (openTasks.c === 0) {
          this.db
            .prepare(
              `UPDATE cycle_count_plans SET status = 'completed', updated_at = ? WHERE id = ?`,
            )
            .run(ts, task.plan_id);
        }
      } else if (conflicts.length > 0) {
        this.db
          .prepare(
            `UPDATE cycle_count_tasks SET status = 'conflict', updated_at = ? WHERE id = ?`,
          )
          .run(ts, task.id);
      }

      this.writeEvent({
        eventType: "adjust",
        taskId: task.id,
        planId: task.plan_id,
        operatorId: input.operatorId,
        clientEventId: input.clientEventId ?? null,
        payload: { adjusted, conflicts: conflicts.length },
      });
    });

    run();
    return {
      task: mapTask(
        this.db
          .prepare(`SELECT * FROM cycle_count_tasks WHERE id = ?`)
          .get(input.taskId) as Record<string, unknown>,
      ),
      adjusted,
      conflicts,
    };
  }

  private writeEvent(input: {
    eventType: string;
    planId?: number | null;
    taskId?: number | null;
    taskItemId?: number | null;
    operatorId?: string | null;
    clientEventId?: string | null;
    payload?: unknown;
  }): void {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(`SELECT id FROM cycle_count_events WHERE client_event_id = ?`)
        .get(input.clientEventId) as { id: number } | undefined;
      if (dup) return;
    }
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO cycle_count_events (
           event_type, plan_id, task_id, task_item_id, operator_id,
           client_event_id, occurred_at, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventType,
        input.planId ?? null,
        input.taskId ?? null,
        input.taskItemId ?? null,
        input.operatorId ?? null,
        input.clientEventId ?? null,
        ts,
        JSON.stringify(input.payload ?? {}),
        ts,
      );
  }
}
