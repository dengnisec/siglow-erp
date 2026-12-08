import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import type { OpsKpiBundle, TimeRangePreset } from "./operationsTypes.js";
import { toZonedDateKey } from "../abc/abcTime.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(iso = nowIso()): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

export class OperationsMetricsService {
  constructor(private readonly db: SqliteDatabase) {}

  computeKpis(warehouseId: number, timezone = "Europe/Rome"): OpsKpiBundle {
    const ts = nowIso();
    const onHand = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(pl.quantity),0) AS q
             FROM product_locations pl
             JOIN locations l ON l.id = pl.location_id
             WHERE l.warehouse_id = ?`,
          )
          .get(warehouseId) as { q: number }
      ).q,
    );
    const reserved = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(r.active_quantity, r.quantity)),0) AS q
             FROM inventory_reservations r
             JOIN product_locations pl ON pl.id = r.inventory_relation_id
             JOIN locations l ON l.id = pl.location_id
             WHERE l.warehouse_id = ? AND r.status = 'active'`,
          )
          .get(warehouseId) as { q: number }
      ).q,
    );
    const skuWithStock = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(DISTINCT pl.product_id) AS c
             FROM product_locations pl
             JOIN locations l ON l.id = pl.location_id
             WHERE l.warehouse_id = ? AND pl.quantity > 0`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const openCritical = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alerts
             WHERE warehouse_id = ? AND severity = 'critical'
               AND status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const openAlerts = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alerts
             WHERE warehouse_id = ?
               AND status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const overdueAlerts = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alerts
             WHERE warehouse_id = ? AND due_at IS NOT NULL AND due_at < ?
               AND status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
          )
          .get(warehouseId, ts) as { c: number }
      ).c,
    );
    const aged = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(remaining_quantity),0) AS q
             FROM inventory_aging_layers
             WHERE warehouse_id = ? AND remaining_quantity > 0
               AND julianday('now') - julianday(substr(received_at,1,10)) > 90`,
          )
          .get(warehouseId) as { q: number }
      ).q,
    );
    const expired = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(remaining_quantity),0) AS q
             FROM inventory_aging_layers
             WHERE warehouse_id = ? AND remaining_quantity > 0
               AND expiry_date IS NOT NULL AND expiry_date < date('now')`,
          )
          .get(warehouseId) as { q: number }
      ).q,
    );
    const overCap = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM (
               SELECT l.id FROM locations l
               LEFT JOIN product_locations pl ON pl.location_id = l.id
               WHERE l.warehouse_id = ? AND l.max_units IS NOT NULL
               GROUP BY l.id HAVING COALESCE(SUM(pl.quantity),0) > l.max_units
             )`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const locCount = Number(
      (
        this.db
          .prepare(`SELECT COUNT(*) AS c FROM locations WHERE warehouse_id = ?`)
          .get(warehouseId) as { c: number }
      ).c,
    );
    const mapped = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(DISTINCT b.location_id) AS c
             FROM warehouse_map_location_bindings b
             JOIN locations l ON l.id = b.location_id
             WHERE l.warehouse_id = ?`,
          )
          .get(warehouseId) as { c: number } | undefined
      )?.c ?? 0,
    );
    const pendingPutaway = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM putaway_tasks
             WHERE warehouse_id = ? AND status IN ('ready','assigned','in_progress','draft')`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const activePicking = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_tasks
             WHERE warehouse_id = ? AND status IN ('ready','assigned','in_progress')`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const openRepl = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM replenishment_tasks
             WHERE warehouse_id = ?
               AND status IN ('ready','assigned','in_progress','partially_completed','draft')`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const urgentRepl = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alerts
             WHERE warehouse_id = ? AND rule_code = 'REPLENISHMENT_CRITICAL'
               AND status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );

    // Short rate estimated
    const short = this.db
      .prepare(
        `SELECT COUNT(*) AS lines,
                SUM(CASE WHEN COALESCE(pti.short_quantity,0) > 0 THEN 1 ELSE 0 END) AS short_lines
         FROM picking_task_items pti
         JOIN picking_tasks pt ON pt.id = pti.picking_task_id
         WHERE pt.warehouse_id = ? AND pt.created_at >= datetime('now', '-7 days')`,
      )
      .get(warehouseId) as { lines: number; short_lines: number };
    const shortRate =
      Number(short.lines) > 0 ? Number(short.short_lines) / Number(short.lines) : null;

    return {
      inventory: {
        total_on_hand: onHand,
        total_available: onHand - reserved,
        total_reserved: reserved,
        sku_with_stock: skuWithStock,
        out_of_stock_sku: null,
        low_stock_sku: null,
        excess_stock_sku: null,
        average_days_of_supply: null,
        average_turnover: null,
        aged_stock_quantity: aged,
        dead_stock_quantity: null,
        expiring_quantity: null,
        expired_quantity: expired,
        unknown_source_quantity: null,
      },
      space: {
        mapped_location_rate: locCount > 0 ? mapped / locCount : null,
        occupied_location_rate: null,
        capacity_utilization: null,
        over_capacity_location_count: overCap,
        unknown_capacity_location_count: null,
        blocked_with_stock_count: null,
        unreachable_location_count: null,
      },
      putaway: {
        pending_putaway_tasks: pendingPutaway,
        average_putaway_time: null,
        putaway_quantity: null,
        putaway_override_rate: null,
        putaway_failure_rate: null,
        no_candidate_rate: null,
      },
      picking: {
        active_picking_tasks: activePicking,
        completed_picking_tasks: null,
        average_picking_time: null,
        picking_lines_per_hour: null,
        picking_units_per_hour: null,
        average_route_distance: null,
        short_pick_rate: shortRate,
        reallocation_rate: null,
        full_case_pick_rate: null,
      },
      cycleCount: {
        planned_count_items: null,
        completed_count_items: null,
        overdue_count_items: null,
        item_accuracy_rate: null,
        quantity_accuracy_rate: null,
        recount_rate: null,
        adjustment_rate: null,
        conflict_rate: null,
        pending_approvals: null,
      },
      replenishment: {
        open_replenishment_tasks: openRepl,
        urgent_replenishment_tasks: urgentRepl,
        average_replenishment_time: null,
        replenishment_quantity: null,
        partial_completion_rate: null,
        replenishment_failure_rate: null,
        pick_face_stockout_rate: null,
        wave_blocked_count: null,
      },
      accuracy: {
        inventory_accuracy_rate: null,
        revision_conflict_rate: null,
        adjustment_rate: null,
      },
      risk: {
        critical_open_alerts: openCritical,
        open_alerts: openAlerts,
        overdue_alerts: overdueAlerts,
      },
      dataQuality: "partial",
      generatedAt: ts,
      timezone,
      amountMetricsEnabled: false,
      amountMetricsNote: "Unknown — reliable unit cost not available",
    };
  }

  dashboard(warehouseId: number): Record<string, unknown> {
    const kpis = this.computeKpis(warehouseId);
    return {
      cards: {
        criticalOpenAlerts: kpis.risk.critical_open_alerts,
        openAlerts: kpis.risk.open_alerts,
        overdueAlerts: kpis.risk.overdue_alerts,
        agedStock: kpis.inventory.aged_stock_quantity,
        expiredStock: kpis.inventory.expired_quantity,
        overCapacityLocations: kpis.space.over_capacity_location_count,
        pickingShortRate: kpis.picking.short_pick_rate,
        pickingShortRateNote: "estimated",
        urgentReplenishment: kpis.replenishment.urgent_replenishment_tasks,
        pendingPutaway: kpis.putaway.pending_putaway_tasks,
        openReplenishment: kpis.replenishment.open_replenishment_tasks,
        activePicking: kpis.picking.active_picking_tasks,
      },
      kpis,
      timezone: kpis.timezone,
    };
  }

  refreshSnapshot(input: {
    warehouseId: number;
    periodType?: "hourly" | "daily" | "weekly" | "monthly";
    generatedBy?: string | null;
  }): Record<string, unknown> {
    const periodType = input.periodType ?? "daily";
    const tz = "Europe/Rome";
    const now = new Date();
    const dayKey = toZonedDateKey(now.toISOString(), tz);
    const periodStart = `${dayKey}T00:00:00.000Z`;
    const periodEnd = now.toISOString();
    const kpis = this.computeKpis(input.warehouseId, tz);
    const inputHash = createHash("sha256")
      .update(JSON.stringify({ warehouseId: input.warehouseId, periodType, periodStart, kpis }))
      .digest("hex")
      .slice(0, 24);

    const existing = this.db
      .prepare(
        `SELECT id FROM operations_metric_snapshots
         WHERE warehouse_id = ? AND period_type = ? AND period_start = ? AND input_hash = ?`,
      )
      .get(input.warehouseId, periodType, periodStart, inputHash) as { id: number } | undefined;
    if (existing) {
      return {
        snapshotId: existing.id,
        duplicate: true,
        inputHash,
        metrics: kpis,
      };
    }

    const day = dayStamp();
    const snapNo = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO operations_snapshot_sequences (day, last_seq) VALUES (?, 0)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq AS s FROM operations_snapshot_sequences WHERE day = ?`)
        .get(day) as { s: number };
      return `OSNP-${day}-${String(row.s).padStart(4, "0")}`;
    })();

    const ins = this.db
      .prepare(
        `INSERT INTO operations_metric_snapshots (
           snapshot_no, warehouse_id, period_type, period_start, period_end, timezone,
           input_hash, metrics_json, data_quality, generated_by, generated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapNo,
        input.warehouseId,
        periodType,
        periodStart,
        periodEnd,
        tz,
        inputHash,
        JSON.stringify(kpis),
        kpis.dataQuality,
        input.generatedBy ?? null,
        nowIso(),
      );
    return {
      snapshotId: Number(ins.lastInsertRowid),
      snapshotNo: snapNo,
      duplicate: false,
      inputHash,
      metrics: kpis,
    };
  }

  trends(input: {
    warehouseId: number;
    preset?: TimeRangePreset;
    from?: string | null;
    to?: string | null;
  }): Record<string, unknown> {
    const rows = this.db
      .prepare(
        `SELECT period_start, generated_at, metrics_json, data_quality
         FROM operations_metric_snapshots
         WHERE warehouse_id = ?
         ORDER BY period_start ASC, id ASC
         LIMIT 90`,
      )
      .all(input.warehouseId) as Array<{
      period_start: string;
      generated_at: string;
      metrics_json: string;
      data_quality: string;
    }>;
    if (rows.length === 0) {
      return {
        hasData: false,
        message: "No Data",
        series: {},
        timezone: "Europe/Rome",
      };
    }
    const series = {
      total_on_hand: [] as Array<{ t: string; v: number | null }>,
      total_available: [] as Array<{ t: string; v: number | null }>,
      total_reserved: [] as Array<{ t: string; v: number | null }>,
      aged_stock_quantity: [] as Array<{ t: string; v: number | null }>,
      short_pick_rate: [] as Array<{ t: string; v: number | null }>,
      open_replenishment_tasks: [] as Array<{ t: string; v: number | null }>,
      over_capacity_location_count: [] as Array<{ t: string; v: number | null }>,
    };
    for (const row of rows) {
      const m = JSON.parse(row.metrics_json) as OpsKpiBundle;
      const t = row.period_start;
      series.total_on_hand.push({ t, v: m.inventory.total_on_hand ?? null });
      series.total_available.push({ t, v: m.inventory.total_available ?? null });
      series.total_reserved.push({ t, v: m.inventory.total_reserved ?? null });
      series.aged_stock_quantity.push({ t, v: m.inventory.aged_stock_quantity ?? null });
      series.short_pick_rate.push({ t, v: m.picking.short_pick_rate ?? null });
      series.open_replenishment_tasks.push({
        t,
        v: m.replenishment.open_replenishment_tasks ?? null,
      });
      series.over_capacity_location_count.push({
        t,
        v: m.space.over_capacity_location_count ?? null,
      });
    }
    return { hasData: true, series, timezone: "Europe/Rome", pointCount: rows.length };
  }

  mapAlerts(warehouseId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT a.id, a.alert_no, a.rule_code, a.severity, a.status, a.title,
                a.entity_type, a.entity_id, a.scope_key,
                CASE
                  WHEN a.entity_type = 'location' THEN CAST(a.entity_id AS INTEGER)
                  WHEN a.entity_type = 'product_location' THEN CAST(substr(a.entity_id, instr(a.entity_id, ':') + 1) AS INTEGER)
                  ELSE NULL
                END AS location_id
         FROM operations_alerts a
         WHERE a.warehouse_id = ?
           AND a.status IN ('open','acknowledged','in_progress','snoozed','reopened')
         ORDER BY
           CASE a.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
           a.last_seen_at DESC
         LIMIT 150000`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
  }
}
