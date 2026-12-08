import type { SqliteDatabase } from "../../db/index.js";

export class ReplenishmentMetricsService {
  constructor(private readonly db: SqliteDatabase) {}

  dashboard(warehouseId: number): Record<string, unknown> {
    const belowMin = this.db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM replenishment_location_profiles rlp
         WHERE rlp.warehouse_id = ? AND rlp.active = 1
           AND (
             SELECT COALESCE(SUM(pl.quantity), 0)
             FROM product_locations pl
             WHERE pl.product_id = rlp.product_id AND pl.location_id = rlp.location_id
           ) < rlp.minimum_quantity`,
      )
      .get(warehouseId) as { c: number };

    const belowSafety = this.db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM replenishment_location_profiles rlp
         WHERE rlp.warehouse_id = ? AND rlp.active = 1
           AND (
             SELECT COALESCE(SUM(pl.quantity), 0)
             FROM product_locations pl
             WHERE pl.product_id = rlp.product_id AND pl.location_id = rlp.location_id
           ) < rlp.safety_stock_quantity`,
      )
      .get(warehouseId) as { c: number };

    const countStatus = (status: string) =>
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM replenishment_tasks
             WHERE warehouse_id = ? AND status = ?`,
          )
          .get(warehouseId, status) as { c: number }
      ).c;

    const urgent = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM replenishment_tasks
         WHERE warehouse_id = ?
           AND status IN ('ready','assigned','in_progress','partially_completed')
           AND priority_code IN ('critical','urgent')`,
      )
      .get(warehouseId) as { c: number };

    const pendingQty = this.db
      .prepare(
        `SELECT COALESCE(SUM(remaining_quantity), 0) AS q
         FROM replenishment_tasks
         WHERE warehouse_id = ?
           AND status IN ('ready','assigned','in_progress','partially_completed')`,
      )
      .get(warehouseId) as { q: number };

    const avgCompletion = this.db
      .prepare(
        `SELECT AVG(
           (julianday(completed_at) - julianday(started_at)) * 86400.0
         ) AS secs
         FROM replenishment_tasks
         WHERE warehouse_id = ? AND status = 'completed'
           AND started_at IS NOT NULL AND completed_at IS NOT NULL`,
      )
      .get(warehouseId) as { secs: number | null };

    const partial = countStatus("partially_completed");
    const failed = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM replenishment_exceptions e
         JOIN replenishment_tasks t ON t.id = e.task_id
         WHERE t.warehouse_id = ? AND e.severity IN ('error','critical')`,
      )
      .get(warehouseId) as { c: number };

    const waveBlocked = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM replenishment_exceptions
         WHERE exception_code = 'replenishment_wave_conflict'
           AND created_at >= datetime('now', '-7 days')`,
      )
      .get() as { c: number };

    const aClassRisk = this.db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM replenishment_location_profiles rlp
         LEFT JOIN abc_classification_results abc
           ON abc.product_id = rlp.product_id
          AND abc.warehouse_id = rlp.warehouse_id
          AND abc.is_current = 1
         WHERE rlp.warehouse_id = ? AND rlp.active = 1
           AND abc.abc_class = 'A'
           AND (
             SELECT COALESCE(SUM(pl.quantity), 0)
             FROM product_locations pl
             WHERE pl.product_id = rlp.product_id AND pl.location_id = rlp.location_id
           ) < rlp.safety_stock_quantity`,
      )
      .get(warehouseId) as { c: number };

    return {
      belowMinimumPickingFaces: Number(belowMin.c),
      belowSafetyStockPickingFaces: Number(belowSafety.c),
      urgentTasks: Number(urgent.c),
      readyTasks: countStatus("ready"),
      assignedTasks: countStatus("assigned"),
      inProgressTasks: countStatus("in_progress"),
      partiallyCompletedTasks: partial,
      completedTasks: countStatus("completed"),
      cancelledTasks: countStatus("cancelled"),
      failedExceptionCount: Number(failed.c),
      estimatedReplenishmentUnits: Number(pendingQty.q),
      averageCompletionTimeSeconds: avgCompletion.secs == null ? null : Number(avgCompletion.secs),
      waveBlockedByReplenishment: Number(waveBlocked.c),
      classAStockoutRisk: Number(aClassRisk.c),
    };
  }

  computeMetrics(warehouseId: number): Record<string, unknown> {
    const dash = this.dashboard(warehouseId);
    const taskCount = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM replenishment_tasks WHERE warehouse_id = ?`,
      )
      .get(warehouseId) as { c: number };
    const qty = this.db
      .prepare(
        `SELECT COALESCE(SUM(completed_quantity), 0) AS q
         FROM replenishment_tasks WHERE warehouse_id = ?`,
      )
      .get(warehouseId) as { q: number };
    const urgentRate =
      Number(taskCount.c) === 0
        ? 0
        : Number(dash.urgentTasks) / Number(taskCount.c);
    const partialRate =
      Number(taskCount.c) === 0
        ? 0
        : Number(dash.partiallyCompletedTasks) / Number(taskCount.c);
    const sources = this.db
      .prepare(
        `SELECT COUNT(DISTINCT source_location_id) AS c
         FROM replenishment_task_items i
         JOIN replenishment_tasks t ON t.id = i.task_id
         WHERE t.warehouse_id = ?`,
      )
      .get(warehouseId) as { c: number };
    const targets = this.db
      .prepare(
        `SELECT COUNT(DISTINCT target_location_id) AS c
         FROM replenishment_tasks WHERE warehouse_id = ?`,
      )
      .get(warehouseId) as { c: number };

    const metricDate = new Date().toISOString().slice(0, 10);
    const details = {
      ...dash,
      replenishment_task_count: Number(taskCount.c),
      replenishment_quantity: Number(qty.q),
      urgent_task_rate: urgentRate,
      partial_completion_rate: partialRate,
      source_location_count: Number(sources.c),
      target_location_count: Number(targets.c),
    };
    this.db
      .prepare(
        `INSERT INTO replenishment_metrics (
           warehouse_id, metric_date, replenishment_task_count, replenishment_quantity,
           average_completion_time_seconds, urgent_task_rate, partial_completion_rate,
           source_location_count, target_location_count, replenishment_distance,
           pick_face_stockout_rate, wave_blocked_by_replenishment, replenishment_failure_rate,
           details_json, created_at
         ) VALUES (?,?,?,?, ?,?,?, ?,?,?, ?,?,?, ?,?)
         ON CONFLICT(warehouse_id, metric_date) DO UPDATE SET
           replenishment_task_count = excluded.replenishment_task_count,
           replenishment_quantity = excluded.replenishment_quantity,
           average_completion_time_seconds = excluded.average_completion_time_seconds,
           urgent_task_rate = excluded.urgent_task_rate,
           partial_completion_rate = excluded.partial_completion_rate,
           source_location_count = excluded.source_location_count,
           target_location_count = excluded.target_location_count,
           details_json = excluded.details_json`,
      )
      .run(
        warehouseId,
        metricDate,
        Number(taskCount.c),
        Number(qty.q),
        dash.averageCompletionTimeSeconds,
        urgentRate,
        partialRate,
        Number(sources.c),
        Number(targets.c),
        null,
        Number(dash.belowMinimumPickingFaces),
        Number(dash.waveBlockedByReplenishment),
        Number(dash.failedExceptionCount),
        JSON.stringify(details),
        new Date().toISOString(),
      );
    return details;
  }

  listEvents(warehouseId: number, page = 1, pageSize = 50) {
    const offset = (Math.max(1, page) - 1) * pageSize;
    const items = this.db
      .prepare(
        `SELECT e.*
         FROM replenishment_events e
         LEFT JOIN replenishment_tasks t ON t.id = e.task_id
         LEFT JOIN replenishment_runs r ON r.id = e.run_id
         WHERE t.warehouse_id = ? OR r.warehouse_id = ?
         ORDER BY e.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(warehouseId, warehouseId, pageSize, offset) as Array<Record<string, unknown>>;
    return { items };
  }

  listRuns(warehouseId: number, page = 1, pageSize = 50) {
    const offset = (Math.max(1, page) - 1) * pageSize;
    const items = this.db
      .prepare(
        `SELECT * FROM replenishment_runs
         WHERE warehouse_id = ?
         ORDER BY id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(warehouseId, pageSize, offset) as Array<Record<string, unknown>>;
    return { items };
  }
}
