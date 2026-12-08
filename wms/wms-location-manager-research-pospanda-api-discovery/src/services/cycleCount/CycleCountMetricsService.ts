import type { SqliteDatabase } from "../../db/connection.js";
import type {
  CycleCountDashboard,
  CycleCountMetricsView,
} from "./cycleCountTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Accuracy formulas (denominator = completed items only; unfinished excluded):
 *
 * item_accuracy_rate = count(diff==0 AND status in adjusted/approved) / completed
 * quantity_accuracy_rate = 1 - sum(|diff|) / sum(snapshot) for completed with snapshot>0
 * location_accuracy_rate = locations with all items accurate / locations with completed items
 * first_count_accuracy = first_count exact matches / completed with first_count
 * recount_rate = recount items / completed
 * adjustment_rate = adjusted items / completed
 * conflict_rate = conflict / (completed + conflict)
 */
export class CycleCountMetricsService {
  constructor(private readonly db: SqliteDatabase) {}

  compute(input: {
    warehouseId: number;
    planId?: number | null;
    periodStart?: string;
    periodEnd?: string;
  }): CycleCountMetricsView {
    const params: unknown[] = [input.warehouseId];
    let planFilter = "";
    if (input.planId != null) {
      planFilter = " AND t.plan_id = ?";
      params.push(input.planId);
    }

    const rows = this.db
      .prepare(
        `SELECT
           ti.status,
           ti.first_counted_quantity,
           ti.recount_quantity,
           ti.approved_quantity,
           ti.difference_quantity,
           ti.location_id,
           si.snapshot_quantity
         FROM cycle_count_task_items ti
         JOIN cycle_count_tasks t ON t.id = ti.task_id
         LEFT JOIN stocktake_items si ON si.id = ti.stocktake_item_id
         WHERE t.warehouse_id = ?
           AND ti.status IN ('approved','adjusted','rejected','conflict')
           ${planFilter}`,
      )
      .all(...params) as Array<{
      status: string;
      first_counted_quantity: number | null;
      recount_quantity: number | null;
      approved_quantity: number | null;
      difference_quantity: number | null;
      location_id: number;
      snapshot_quantity: number | null;
    }>;

    // Unfinished must not enter denominator
    const completed = rows.filter((r) =>
      ["approved", "adjusted", "rejected"].includes(r.status),
    );
    const conflicts = rows.filter((r) => r.status === "conflict");
    const completedCount = completed.length;
    const exact = completed.filter((r) => (r.difference_quantity ?? 0) === 0).length;
    const recountCount = completed.filter((r) => r.recount_quantity != null).length;
    const adjustedCount = completed.filter((r) => r.status === "adjusted").length;
    const varianceCount = completed.filter((r) => (r.difference_quantity ?? 0) !== 0).length;

    let sumAbsDiff = 0;
    let sumSnap = 0;
    let gain = 0;
    let loss = 0;
    for (const r of completed) {
      const diff = r.difference_quantity ?? 0;
      const snap = r.snapshot_quantity ?? 0;
      sumAbsDiff += Math.abs(diff);
      if (snap > 0) sumSnap += snap;
      if (diff > 0) gain += diff;
      if (diff < 0) loss += Math.abs(diff);
    }

    const locMap = new Map<number, boolean>();
    for (const r of completed) {
      const ok = (r.difference_quantity ?? 0) === 0;
      const prev = locMap.get(r.location_id);
      locMap.set(r.location_id, prev === undefined ? ok : prev && ok);
    }
    const locAccurate = [...locMap.values()].filter(Boolean).length;

    const firstExact = completed.filter((r) => {
      if (r.first_counted_quantity == null || r.snapshot_quantity == null) return false;
      return r.first_counted_quantity === r.snapshot_quantity;
    }).length;

    const metrics: CycleCountMetricsView = {
      item_accuracy_rate: completedCount ? exact / completedCount : null,
      quantity_accuracy_rate: sumSnap > 0 ? 1 - sumAbsDiff / sumSnap : null,
      location_accuracy_rate: locMap.size ? locAccurate / locMap.size : null,
      first_count_accuracy: completedCount ? firstExact / completedCount : null,
      recount_rate: completedCount ? recountCount / completedCount : null,
      adjustment_rate: completedCount ? adjustedCount / completedCount : null,
      conflict_rate:
        completedCount + conflicts.length > 0
          ? conflicts.length / (completedCount + conflicts.length)
          : null,
      completed_item_count: completedCount,
      variance_item_count: varianceCount,
      recount_item_count: recountCount,
      adjusted_item_count: adjustedCount,
      conflict_item_count: conflicts.length,
      gain_quantity: gain,
      loss_quantity: loss,
    };

    this.db
      .prepare(
        `INSERT INTO cycle_count_metrics (
           warehouse_id, plan_id, period_start, period_end,
           item_accuracy_rate, quantity_accuracy_rate, location_accuracy_rate,
           first_count_accuracy, recount_rate, adjustment_rate, conflict_rate,
           completed_item_count, variance_item_count, recount_item_count,
           adjusted_item_count, conflict_item_count, gain_quantity, loss_quantity,
           computed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.warehouseId,
        input.planId ?? null,
        input.periodStart ?? nowIso().slice(0, 10),
        input.periodEnd ?? nowIso().slice(0, 10),
        metrics.item_accuracy_rate,
        metrics.quantity_accuracy_rate,
        metrics.location_accuracy_rate,
        metrics.first_count_accuracy,
        metrics.recount_rate,
        metrics.adjustment_rate,
        metrics.conflict_rate,
        metrics.completed_item_count,
        metrics.variance_item_count,
        metrics.recount_item_count,
        metrics.adjusted_item_count,
        metrics.conflict_item_count,
        metrics.gain_quantity,
        metrics.loss_quantity,
        nowIso(),
      );

    return metrics;
  }

  dashboard(warehouseId: number): CycleCountDashboard {
    const planned = (
      this.db
        .prepare(
          `SELECT COALESCE(SUM(planned_item_count),0) AS c FROM cycle_count_plans
           WHERE warehouse_id = ? AND status IN ('published','in_progress','completed')`,
        )
        .get(warehouseId) as { c: number }
    ).c;

    const completed = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM cycle_count_task_items ti
           JOIN cycle_count_tasks t ON t.id = ti.task_id
           WHERE t.warehouse_id = ? AND ti.status IN ('adjusted','approved')`,
        )
        .get(warehouseId) as { c: number }
    ).c;

    const overdue = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM cycle_count_tasks
           WHERE warehouse_id = ?
             AND status NOT IN ('completed','cancelled')
             AND due_at IS NOT NULL AND due_at < ?`,
        )
        .get(warehouseId, nowIso()) as { c: number }
    ).c;

    const pendingRecount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM cycle_count_task_items ti
           JOIN cycle_count_tasks t ON t.id = ti.task_id
           WHERE t.warehouse_id = ? AND ti.status = 'recount_required'`,
        )
        .get(warehouseId) as { c: number }
    ).c;

    const pendingApproval = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM cycle_count_task_items ti
           JOIN cycle_count_tasks t ON t.id = ti.task_id
           WHERE t.warehouse_id = ? AND ti.status IN ('pending_approval','pending_review','approved')`,
        )
        .get(warehouseId) as { c: number }
    ).c;

    const metrics = this.compute({ warehouseId });

    const varianceSku = (
      this.db
        .prepare(
          `SELECT COUNT(DISTINCT ti.product_id) AS c
           FROM cycle_count_task_items ti
           JOIN cycle_count_tasks t ON t.id = ti.task_id
           WHERE t.warehouse_id = ?
             AND ti.difference_quantity IS NOT NULL
             AND ti.difference_quantity != 0`,
        )
        .get(warehouseId) as { c: number }
    ).c;

    const highRiskUncounted = (
      this.db
        .prepare(
          `SELECT COUNT(DISTINCT pi.location_id) AS c
           FROM cycle_count_plan_items pi
           JOIN cycle_count_plans p ON p.id = pi.plan_id
           LEFT JOIN cycle_count_task_items ti
             ON ti.plan_item_id = pi.id AND ti.status IN ('adjusted','approved')
           WHERE p.warehouse_id = ?
             AND p.status IN ('published','in_progress')
             AND pi.risk_score >= 40
             AND ti.id IS NULL`,
        )
        .get(warehouseId) as { c: number }
    ).c;

    const abcAOverdue = (
      this.db
        .prepare(
          `SELECT COUNT(DISTINCT pi.product_id) AS c
           FROM cycle_count_plan_items pi
           JOIN cycle_count_plans p ON p.id = pi.plan_id
           WHERE p.warehouse_id = ?
             AND pi.abc_class = 'A'
             AND p.status IN ('published','in_progress')
             AND (pi.last_count_at IS NULL OR pi.last_count_at < datetime('now','-30 days'))`,
        )
        .get(warehouseId) as { c: number }
    ).c;

    return {
      planned_count: planned,
      completed_count: completed,
      overdue_count: overdue,
      pending_recount: pendingRecount,
      pending_approval: pendingApproval,
      variance_sku_count: varianceSku,
      gain_quantity: metrics.gain_quantity,
      loss_quantity: metrics.loss_quantity,
      item_accuracy_rate: metrics.item_accuracy_rate,
      recount_rate: metrics.recount_rate,
      adjustment_rate: metrics.adjustment_rate,
      high_risk_uncounted_locations: highRiskUncounted,
      abc_a_overdue_skus: abcAOverdue,
    };
  }
}
