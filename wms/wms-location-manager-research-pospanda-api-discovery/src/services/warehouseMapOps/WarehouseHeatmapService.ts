import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import {
  HEATMAP_LEGENDS,
  HEATMAP_METRIC_TYPES,
  type DataQuality,
  type HeatmapCellView,
  type HeatmapMetricType,
  type HeatmapRunView,
  type LegendBand,
  type PeriodCode,
} from "./mapOpsTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function periodRange(code: PeriodCode, customStart?: string | null, customEnd?: string | null): {
  start: string;
  end: string;
  code: string;
} {
  const end = customEnd ?? nowIso();
  if (code === "custom") {
    if (!customStart) throw new ValidationError("period_start_required");
    return { start: customStart, end, code: "custom" };
  }
  const days = code === "7d" ? 7 : code === "30d" ? 30 : code === "90d" ? 90 : 365;
  const start = new Date(Date.parse(end) - days * 86400000).toISOString();
  return { start, end, code };
}

function ageDays(iso: string | null, now = Date.now()): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now - t) / 86400000));
}

function capacityBucket(pct: number | null, quality: DataQuality): string {
  if (quality === "no_capacity" || quality === "unknown" || pct == null) return "unknown";
  if (pct <= 0) return "0";
  if (pct <= 25) return "1_25";
  if (pct <= 50) return "26_50";
  if (pct <= 75) return "51_75";
  if (pct <= 90) return "76_90";
  if (pct <= 100) return "91_100";
  return "over";
}

function ageBucket(days: number | null, empty: boolean): string {
  if (empty) return "empty";
  if (days == null) return "empty";
  if (days <= 30) return "fresh";
  if (days <= 90) return "warm";
  if (days <= 365) return "aging";
  return "old";
}

function tertileBucket(value: number, sortedPositive: number[]): string {
  if (value <= 0) return "zero";
  if (sortedPositive.length === 0) return "low";
  const p33 = sortedPositive[Math.floor(sortedPositive.length * 0.33)] ?? value;
  const p66 = sortedPositive[Math.floor(sortedPositive.length * 0.66)] ?? value;
  if (value <= p33) return "low";
  if (value <= p66) return "mid";
  return "high";
}

/**
 * Stage 20.4 heatmap engine.
 * Read-only aggregation over inventory / aging / ABC / putaway / picking.
 * Never mutates on_hand, reservations, allocations, or picking.
 */
export class WarehouseHeatmapService {
  constructor(private readonly db: SqliteDatabase) {}

  private nextRunNo(): string {
    const day = dayStamp();
    const existing = this.db
      .prepare(`SELECT last_seq FROM warehouse_heatmap_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (existing?.last_seq ?? 0) + 1;
    if (existing) {
      this.db
        .prepare(`UPDATE warehouse_heatmap_sequences SET last_seq = ? WHERE day = ?`)
        .run(next, day);
    } else {
      this.db
        .prepare(`INSERT INTO warehouse_heatmap_sequences (day, last_seq) VALUES (?, ?)`)
        .run(day, next);
    }
    return `HMAP-${day}-${String(next).padStart(5, "0")}`;
  }

  private publishedLayout(warehouseId: number): {
    layoutId: number | null;
    layoutVersionId: number | null;
    contentHash: string;
  } {
    const layout = this.db
      .prepare(
        `SELECT id FROM warehouse_map_layouts
         WHERE warehouse_id = ? AND publish_status = 'PUBLISHED'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(warehouseId) as { id: number } | undefined;
    if (!layout) {
      return { layoutId: null, layoutVersionId: null, contentHash: `nolayout:${warehouseId}` };
    }
    const ver = this.db
      .prepare(
        `SELECT id, version_number FROM warehouse_map_layout_versions
         WHERE layout_id = ? AND status = 'PUBLISHED'
         ORDER BY version_number DESC LIMIT 1`,
      )
      .get(layout.id) as { id: number; version_number: number } | undefined;
    const bindingCount = Number(
      (
        this.db
          .prepare(`SELECT COUNT(*) AS c FROM warehouse_map_location_bindings WHERE layout_id = ?`)
          .get(layout.id) as { c: number }
      ).c,
    );
    const hash = createHash("sha256")
      .update(`layout:${layout.id}:v:${ver?.version_number ?? 0}:b:${bindingCount}`)
      .digest("hex")
      .slice(0, 24);
    return {
      layoutId: layout.id,
      layoutVersionId: ver?.id ?? null,
      contentHash: hash,
    };
  }

  private bindingMap(layoutId: number | null): Map<number, number> {
    const map = new Map<number, number>();
    if (layoutId == null) return map;
    const rows = this.db
      .prepare(
        `SELECT location_id, block_id FROM warehouse_map_location_bindings WHERE layout_id = ?`,
      )
      .all(layoutId) as Array<{ location_id: number; block_id: number }>;
    for (const r of rows) map.set(Number(r.location_id), Number(r.block_id));
    return map;
  }

  private locations(warehouseId: number): Array<{
    id: number;
    location_code: string;
    location_role: string | null;
    status: string;
    max_units: number | null;
    capacity_mode: string | null;
  }> {
    return this.db
      .prepare(
        `SELECT id, location_code, location_role, status, max_units, capacity_mode
         FROM locations WHERE warehouse_id = ?`,
      )
      .all(warehouseId) as Array<{
      id: number;
      location_code: string;
      location_role: string | null;
      status: string;
      max_units: number | null;
      capacity_mode: string | null;
    }>;
  }

  private inventoryAgg(warehouseId: number): Map<
    number,
    { qty: number; reserved: number; sku: number; batches: number }
  > {
    const rows = this.db
      .prepare(
        `SELECT pl.location_id AS location_id,
                COALESCE(SUM(pl.quantity),0) AS qty,
                COUNT(DISTINCT pl.product_id) AS sku,
                COUNT(DISTINCT IFNULL(pl.batch_no,'')) AS batches
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ? AND pl.quantity > 0
         GROUP BY pl.location_id`,
      )
      .all(warehouseId) as Array<{
      location_id: number;
      qty: number;
      sku: number;
      batches: number;
    }>;
    const reservedRows = this.db
      .prepare(
        `SELECT r.location_id AS location_id,
                COALESCE(SUM(COALESCE(r.active_quantity, r.quantity)),0) AS reserved
         FROM inventory_reservations r
         JOIN locations l ON l.id = r.location_id
         WHERE l.warehouse_id = ? AND r.status = 'active'
         GROUP BY r.location_id`,
      )
      .all(warehouseId) as Array<{ location_id: number; reserved: number }>;
    const map = new Map<number, { qty: number; reserved: number; sku: number; batches: number }>();
    for (const r of rows) {
      map.set(Number(r.location_id), {
        qty: Number(r.qty),
        reserved: 0,
        sku: Number(r.sku),
        batches: Number(r.batches),
      });
    }
    for (const r of reservedRows) {
      const cur = map.get(Number(r.location_id)) ?? {
        qty: 0,
        reserved: 0,
        sku: 0,
        batches: 0,
      };
      cur.reserved = Number(r.reserved);
      map.set(Number(r.location_id), cur);
    }
    return map;
  }

  private assertMetric(metric: string): HeatmapMetricType {
    if (!(HEATMAP_METRIC_TYPES as readonly string[]).includes(metric)) {
      throw new ValidationError("warehouse_map_heatmap_data_incomplete");
    }
    return metric as HeatmapMetricType;
  }

  private legendFor(metric: HeatmapMetricType): LegendBand[] {
    if (metric === "capacity_utilization" || metric === "occupancy_units") {
      return HEATMAP_LEGENDS.capacity_utilization!;
    }
    if (metric === "avg_age_days" || metric === "oldest_age_days" || metric === "slow_moving" || metric === "expiry_risk") {
      return HEATMAP_LEGENDS.avg_age_days!;
    }
    if (metric === "abc_distribution") return HEATMAP_LEGENDS.abc_distribution!;
    if (metric === "pick_frequency" || metric === "putaway_frequency") {
      return HEATMAP_LEGENDS.pick_frequency!;
    }
    if (metric === "congestion") return HEATMAP_LEGENDS.congestion!;
    if (metric === "exceptions") return HEATMAP_LEGENDS.exceptions!;
    if (metric === "count_variance") return HEATMAP_LEGENDS.count_variance!;
    if (
      metric === "replenishment_need" ||
      metric === "replenishment_frequency" ||
      metric === "replenishment_delay"
    ) {
      return HEATMAP_LEGENDS[metric]!;
    }
    if (metric === "stock_value") {
      return [
        ...HEATMAP_LEGENDS.stock_quantity!,
        {
          code: "no_cost",
          labelZh: "无成本",
          labelIt: "Costo non disponibile",
          min: null,
          max: null,
          color: "#9CA3AF",
          pattern: "dots",
        },
      ];
    }
    return HEATMAP_LEGENDS.stock_quantity!;
  }

  runHeatmap(input: {
    warehouseId: number;
    metricType: string;
    periodCode?: PeriodCode;
    periodStart?: string | null;
    periodEnd?: string | null;
    actor?: string | null;
    clientEventId?: string | null;
    persist?: boolean;
  }): HeatmapRunView {
    const warehouseId = input.warehouseId;
    const wh = this.db.prepare(`SELECT id FROM warehouses WHERE id = ?`).get(warehouseId);
    if (!wh) throw new ValidationError("warehouse_not_found");
    const metric = this.assertMetric(input.metricType);

    if (input.clientEventId) {
      const dup = this.db
        .prepare(`SELECT id FROM warehouse_heatmap_runs WHERE client_event_id = ? LIMIT 1`)
        .get(input.clientEventId) as { id: number } | undefined;
      if (dup) return this.getRun(dup.id);
    }

    const period = periodRange(
      input.periodCode ?? "30d",
      input.periodStart,
      input.periodEnd,
    );
    const mapMeta = this.publishedLayout(warehouseId);
    const inv = this.inventoryAgg(warehouseId);
    const invHash = createHash("sha256")
      .update(
        JSON.stringify(
          [...inv.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([id, v]) => [id, v.qty, v.reserved]),
        ),
      )
      .digest("hex")
      .slice(0, 16);
    const inputHash = createHash("sha256")
      .update([warehouseId, metric, period.code, period.start, period.end, mapMeta.contentHash, invHash].join("|"))
      .digest("hex")
      .slice(0, 32);

    const cached = this.db
      .prepare(
        `SELECT id FROM warehouse_heatmap_runs
         WHERE warehouse_id = ? AND input_hash = ? AND status IN ('completed','completed_with_warning','preview')
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY id DESC LIMIT 1`,
      )
      .get(warehouseId, inputHash, nowIso()) as { id: number } | undefined;
    if (cached && input.persist !== false) return this.getRun(cached.id);

    const locs = this.locations(warehouseId);
    const bindings = this.bindingMap(mapMeta.layoutId);
    const cells = this.computeCells(metric, warehouseId, locs, inv, bindings, period);
    const warnings: string[] = [];
    let warningCount = 0;
    for (const c of cells) {
      warningCount += c.warningCodes.length;
      if (c.bucket === "over") {
        warnings.push("warehouse_map_capacity_exceeded");
        if (input.persist !== false) {
          this.db
            .prepare(
              `INSERT INTO warehouse_map_ops_exceptions (
                 warehouse_id, location_id, run_id, exception_code, severity, message, details_json, created_at
               ) VALUES (?, ?, NULL, 'warehouse_map_capacity_exceeded', 'warning', ?, ?, ?)`,
            )
            .run(
              warehouseId,
              c.locationId,
              `location ${c.locationId} utilization > 100%`,
              JSON.stringify(c.details),
              nowIso(),
            );
        }
      }
      if (c.dataQuality === "unmapped") warnings.push("warehouse_map_location_unmapped");
      if (c.dataQuality === "no_capacity") warnings.push("warehouse_map_capacity_unknown");
      if (c.dataQuality === "no_cost") warnings.push("warehouse_map_cost_unavailable");
    }
    const uniqueWarnings = [...new Set(warnings)];
    const status =
      cells.length === 0
        ? "failed"
        : uniqueWarnings.length > 0
          ? "completed_with_warning"
          : "completed";
    const overallQuality: DataQuality =
      metric === "congestion"
        ? "estimated"
        : cells.some((c) => c.dataQuality === "unknown" || c.dataQuality === "partial")
          ? "partial"
          : "known";

    const legend = this.legendFor(metric);
    const unit =
      metric.includes("age")
        ? "days"
        : metric.includes("utilization") || metric === "occupancy_units"
          ? "percent"
          : metric === "stock_value"
            ? "currency"
            : metric.includes("frequency") || metric === "congestion" || metric === "exceptions"
              ? "count"
              : "units";

    if (input.persist === false) {
      return {
        id: 0,
        runNo: "PREVIEW",
        warehouseId,
        layoutId: mapMeta.layoutId,
        layoutVersionId: mapMeta.layoutVersionId,
        mapContentHash: mapMeta.contentHash,
        metricType: metric,
        periodStart: period.start,
        periodEnd: period.end,
        periodCode: period.code,
        status: "preview",
        inputHash,
        dataQuality: overallQuality,
        normalization: metric.includes("frequency") || metric.includes("quantity") || metric === "stock_value"
          ? "percentile"
          : "absolute_thresholds",
        unit,
        cellCount: cells.length,
        warningCount,
        legend,
        warnings: uniqueWarnings,
        generatedBy: input.actor ?? null,
        generatedAt: nowIso(),
        expiresAt: null,
        cells,
      };
    }

    const ts = nowIso();
    const expires = new Date(Date.now() + 3600_000).toISOString();
    const runNo = this.nextRunNo();
    const ins = this.db
      .prepare(
        `INSERT INTO warehouse_heatmap_runs (
           run_no, warehouse_id, layout_id, layout_version_id, map_content_hash,
           metric_type, period_start, period_end, period_code, status, input_hash,
           data_quality, normalization, unit, cell_count, warning_count,
           legend_json, warnings_json, generated_by, generated_at, expires_at, client_event_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runNo,
        warehouseId,
        mapMeta.layoutId,
        mapMeta.layoutVersionId,
        mapMeta.contentHash,
        metric,
        period.start,
        period.end,
        period.code,
        status,
        inputHash,
        overallQuality,
        metric.includes("frequency") || metric.includes("quantity") || metric === "stock_value"
          ? "percentile"
          : "absolute_thresholds",
        unit,
        cells.length,
        warningCount,
        JSON.stringify(legend),
        JSON.stringify(uniqueWarnings),
        input.actor ?? null,
        ts,
        expires,
        input.clientEventId ?? null,
      );
    const runId = Number(ins.lastInsertRowid);
    const insertCell = this.db.prepare(
      `INSERT INTO warehouse_heatmap_cells (
         run_id, location_id, map_block_id, metric_value, normalized_value, bucket, unit,
         data_quality, warning_codes_json, details_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of cells) {
      insertCell.run(
        runId,
        c.locationId,
        c.mapBlockId,
        c.metricValue,
        c.normalizedValue,
        c.bucket,
        c.unit,
        c.dataQuality,
        JSON.stringify(c.warningCodes),
        JSON.stringify(c.details),
      );
    }
    this.db
      .prepare(
        `INSERT INTO warehouse_map_ops_events (
           warehouse_id, event_type, actor, payload_json, client_event_id, created_at
         ) VALUES (?, 'heatmap_run', ?, ?, ?, ?)`,
      )
      .run(
        warehouseId,
        input.actor ?? null,
        JSON.stringify({ runId, metric, inputHash }),
        input.clientEventId ?? null,
        ts,
      );
    return this.getRun(runId);
  }

  private computeCells(
    metric: HeatmapMetricType,
    warehouseId: number,
    locs: ReturnType<WarehouseHeatmapService["locations"]>,
    inv: ReturnType<WarehouseHeatmapService["inventoryAgg"]>,
    bindings: Map<number, number>,
    period: { start: string; end: string; code: string },
  ): HeatmapCellView[] {
    if (metric === "count_variance") {
      // Stage 20.5: real stocktake / cycle-count variance (completed items)
      const varianceRows = this.db
        .prepare(
          `SELECT
             si.location_id,
             SUM(COALESCE(si.difference_quantity, 0)) AS net_diff,
             SUM(CASE WHEN si.difference_quantity > 0 THEN si.difference_quantity ELSE 0 END) AS gain_qty,
             SUM(CASE WHEN si.difference_quantity < 0 THEN ABS(si.difference_quantity) ELSE 0 END) AS loss_qty,
             COUNT(*) AS sample_count,
             MAX(si.counted_at) AS last_count_at
           FROM stocktake_items si
           JOIN stocktake_orders so ON so.id = si.stocktake_order_id
           JOIN locations l ON l.id = si.location_id
           WHERE l.warehouse_id = ?
             AND so.status = 'completed'
             AND si.difference_quantity IS NOT NULL
             AND (si.counted_at IS NULL OR (si.counted_at >= ? AND si.counted_at <= ?))
           GROUP BY si.location_id`,
        )
        .all(warehouseId, period.start, period.end) as Array<{
        location_id: number;
        net_diff: number;
        gain_qty: number;
        loss_qty: number;
        sample_count: number;
        last_count_at: string | null;
      }>;
      const byLoc = new Map(varianceRows.map((r) => [r.location_id, r]));

      const conflictLocs = new Set(
        (
          this.db
            .prepare(
              `SELECT DISTINCT ti.location_id
               FROM cycle_count_task_items ti
               JOIN cycle_count_tasks t ON t.id = ti.task_id
               WHERE t.warehouse_id = ? AND ti.status = 'conflict'`,
            )
            .all(warehouseId) as Array<{ location_id: number }>
        ).map((r) => r.location_id),
      );

      // Pending count locations for map overlay
      const pendingLocs = new Set(
        (
          this.db
            .prepare(
              `SELECT DISTINCT ti.location_id
               FROM cycle_count_task_items ti
               JOIN cycle_count_tasks t ON t.id = ti.task_id
               WHERE t.warehouse_id = ?
                 AND t.status IN ('pending','assigned','in_progress','pending_review','recount_required','pending_approval')`,
            )
            .all(warehouseId) as Array<{ location_id: number }>
        ).map((r) => r.location_id),
      );

      return locs.map((loc) => {
        if (conflictLocs.has(loc.id)) {
          return {
            locationId: loc.id,
            mapBlockId: bindings.get(loc.id) ?? null,
            metricValue: null,
            normalizedValue: null,
            bucket: "conflict",
            unit: "units",
            dataQuality: "known" as DataQuality,
            warningCodes: ["cycle_count_snapshot_conflict"],
            details: { pending: pendingLocs.has(loc.id) },
          };
        }
        const row = byLoc.get(loc.id);
        if (!row) {
          return {
            locationId: loc.id,
            mapBlockId: bindings.get(loc.id) ?? null,
            metricValue: null,
            normalizedValue: null,
            bucket: "no_data",
            unit: "units",
            dataQuality: "unknown" as DataQuality,
            warningCodes: [],
            details: {
              pending: pendingLocs.has(loc.id),
              note: pendingLocs.has(loc.id) ? "pending_count" : "no_completed_count",
            },
          };
        }
        const net = Number(row.net_diff);
        let bucket = "zero";
        if (net > 0) bucket = "gain";
        else if (net < 0) bucket = "loss";
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: net,
          normalizedValue: null,
          bucket,
          unit: "units",
          dataQuality: "known" as DataQuality,
          warningCodes: [],
          details: {
            gain: row.gain_qty,
            loss: row.loss_qty,
            samples: row.sample_count,
            lastCountAt: row.last_count_at,
            pending: pendingLocs.has(loc.id),
          },
        };
      });
    }

    if (metric === "replenishment_need") {
      const needRows = this.db
        .prepare(
          `SELECT
             rlp.location_id AS location_id,
             MAX(0,
               COALESCE(rlp.target_quantity, rlp.maximum_quantity)
               - (
                 SELECT COALESCE(SUM(pl.quantity), 0)
                 FROM product_locations pl
                 WHERE pl.product_id = rlp.product_id AND pl.location_id = rlp.location_id
               )
             ) AS need_qty
           FROM replenishment_location_profiles rlp
           WHERE rlp.warehouse_id = ? AND rlp.active = 1
           GROUP BY rlp.location_id`,
        )
        .all(warehouseId) as Array<{ location_id: number; need_qty: number }>;
      const byLoc = new Map(needRows.map((r) => [Number(r.location_id), Number(r.need_qty)]));
      const positive = [...byLoc.values()].filter((v) => v > 0).sort((a, b) => a - b);
      const profiled = new Set(byLoc.keys());
      return locs.map((loc) => {
        if (!profiled.has(loc.id)) {
          return {
            locationId: loc.id,
            mapBlockId: bindings.get(loc.id) ?? null,
            metricValue: null,
            normalizedValue: null,
            bucket: "no_data",
            unit: "units",
            dataQuality: "unknown" as DataQuality,
            warningCodes: [],
            details: {},
          };
        }
        const value = byLoc.get(loc.id) ?? 0;
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: positive.length ? value / (positive[positive.length - 1] || 1) : 0,
          bucket: value === 0 ? "none" : tertileBucket(value, positive),
          unit: "units",
          dataQuality: "known" as DataQuality,
          warningCodes: [],
          details: {},
        };
      });
    }

    if (metric === "replenishment_frequency") {
      const freqRows = this.db
        .prepare(
          `SELECT t.target_location_id AS location_id, COUNT(*) AS c
           FROM replenishment_tasks t
           WHERE t.warehouse_id = ?
             AND t.created_at >= ? AND t.created_at <= ?
           GROUP BY t.target_location_id`,
        )
        .all(warehouseId, period.start, period.end) as Array<{
        location_id: number;
        c: number;
      }>;
      const byLoc = new Map(freqRows.map((r) => [Number(r.location_id), Number(r.c)]));
      const positive = [...byLoc.values()].filter((v) => v > 0).sort((a, b) => a - b);
      return locs.map((loc) => {
        const value = byLoc.get(loc.id) ?? 0;
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: positive.length ? value / (positive[positive.length - 1] || 1) : 0,
          bucket: value === 0 ? "no_activity" : tertileBucket(value, positive),
          unit: "count",
          dataQuality: (value === 0 ? "no_activity" : "known") as DataQuality,
          warningCodes: [],
          details: {},
        };
      });
    }

    if (metric === "replenishment_delay") {
      const delayRows = this.db
        .prepare(
          `SELECT
             t.target_location_id AS location_id,
             AVG((julianday(COALESCE(t.completed_at, CURRENT_TIMESTAMP)) - julianday(t.created_at)) * 86400.0) AS delay_secs
           FROM replenishment_tasks t
           WHERE t.warehouse_id = ?
             AND t.status IN ('ready','assigned','in_progress','partially_completed','completed')
             AND t.created_at >= ? AND t.created_at <= ?
           GROUP BY t.target_location_id`,
        )
        .all(warehouseId, period.start, period.end) as Array<{
        location_id: number;
        delay_secs: number;
      }>;
      const byLoc = new Map(
        delayRows.map((r) => [Number(r.location_id), Number(r.delay_secs)]),
      );
      const positive = [...byLoc.values()].filter((v) => v > 0).sort((a, b) => a - b);
      return locs.map((loc) => {
        const value = byLoc.get(loc.id) ?? 0;
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: positive.length ? value / (positive[positive.length - 1] || 1) : 0,
          bucket: value === 0 ? "none" : value > (positive[Math.floor(positive.length * 0.66)] ?? 0) ? "high" : "low",
          unit: "seconds",
          dataQuality: (value === 0 ? "no_activity" : "known") as DataQuality,
          warningCodes: [],
          details: {},
        };
      });
    }

    if (metric === "capacity_utilization" || metric === "occupancy_units") {
      return locs.map((loc) => {
        const agg = inv.get(loc.id);
        const used = agg?.qty ?? 0;
        const max = loc.max_units;
        const mapped = bindings.has(loc.id);
        if (max == null || max <= 0) {
          return {
            locationId: loc.id,
            mapBlockId: bindings.get(loc.id) ?? null,
            metricValue: null,
            normalizedValue: null,
            bucket: "unknown",
            unit: "percent",
            dataQuality: "no_capacity" as DataQuality,
            warningCodes: mapped ? ["warehouse_map_capacity_unknown"] : ["warehouse_map_location_unmapped", "warehouse_map_capacity_unknown"],
            details: { used, capacity: null, remaining: null },
          };
        }
        const pct = (used / max) * 100;
        const quality: DataQuality = mapped ? "known" : "unmapped";
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: Math.round(pct * 100) / 100,
          normalizedValue: Math.min(1, used / max),
          bucket: capacityBucket(pct, "known"),
          unit: "percent",
          dataQuality: quality,
          warningCodes: [
            ...(pct > 100 ? ["warehouse_map_capacity_exceeded"] : []),
            ...(!mapped ? ["warehouse_map_location_unmapped"] : []),
          ],
          details: { used, capacity: max, remaining: Math.max(0, max - used), mode: loc.capacity_mode },
        };
      });
    }

    if (metric === "stock_quantity" || metric === "available_quantity" || metric === "reserved_quantity") {
      const values = locs.map((loc) => {
        const agg = inv.get(loc.id);
        const qty = agg?.qty ?? 0;
        const reserved = agg?.reserved ?? 0;
        const available = Math.max(0, qty - reserved);
        const value =
          metric === "reserved_quantity" ? reserved : metric === "available_quantity" ? available : qty;
        return { loc, value, qty, reserved, available };
      });
      const positive = values.map((v) => v.value).filter((v) => v > 0).sort((a, b) => a - b);
      return values.map(({ loc, value, qty, reserved, available }) => {
        const mapped = bindings.has(loc.id);
        const bucket = value === 0 ? "zero" : tertileBucket(value, positive);
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: positive.length ? value / (positive[positive.length - 1] || 1) : 0,
          bucket,
          unit: "units",
          dataQuality: (mapped ? (value === 0 ? "zero" : "known") : "unmapped") as DataQuality,
          warningCodes: mapped ? [] : ["warehouse_map_location_unmapped"],
          details: { qty, reserved, available },
        };
      });
    }

    if (metric === "stock_value") {
      const costRows = this.db
        .prepare(
          `SELECT al.location_id AS location_id,
                  SUM(al.remaining_quantity * COALESCE(al.unit_cost, 0)) AS value,
                  SUM(CASE WHEN al.unit_cost IS NULL THEN al.remaining_quantity ELSE 0 END) AS unknown_qty,
                  SUM(al.remaining_quantity) AS total_qty
           FROM inventory_aging_layers al
           WHERE al.warehouse_id = ? AND al.remaining_quantity > 0
           GROUP BY al.location_id`,
        )
        .all(warehouseId) as Array<{
        location_id: number;
        value: number;
        unknown_qty: number;
        total_qty: number;
      }>;
      const costMap = new Map(costRows.map((r) => [Number(r.location_id), r]));
      const positive = costRows
        .filter((r) => Number(r.unknown_qty) === 0 && Number(r.value) > 0)
        .map((r) => Number(r.value))
        .sort((a, b) => a - b);
      return locs.map((loc) => {
        const row = costMap.get(loc.id);
        const mapped = bindings.has(loc.id);
        if (!row || Number(row.total_qty) <= 0) {
          return {
            locationId: loc.id,
            mapBlockId: bindings.get(loc.id) ?? null,
            metricValue: 0,
            normalizedValue: 0,
            bucket: "zero",
            unit: "currency",
            dataQuality: "zero" as DataQuality,
            warningCodes: mapped ? [] : ["warehouse_map_location_unmapped"],
            details: {},
          };
        }
        if (Number(row.unknown_qty) > 0) {
          return {
            locationId: loc.id,
            mapBlockId: bindings.get(loc.id) ?? null,
            metricValue: null,
            normalizedValue: null,
            bucket: "no_cost",
            unit: "currency",
            dataQuality: "no_cost" as DataQuality,
            warningCodes: ["warehouse_map_cost_unavailable"],
            details: { unknownQty: Number(row.unknown_qty) },
          };
        }
        const value = Number(row.value);
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: positive.length ? value / (positive[positive.length - 1] || 1) : 0,
          bucket: tertileBucket(value, positive),
          unit: "currency",
          dataQuality: "known" as DataQuality,
          warningCodes: [],
          details: { value },
        };
      });
    }

    if (metric === "avg_age_days" || metric === "oldest_age_days" || metric === "slow_moving" || metric === "expiry_risk") {
      const layerRows = this.db
        .prepare(
          `SELECT location_id, received_at, expiry_date, remaining_quantity
           FROM inventory_aging_layers
           WHERE warehouse_id = ? AND remaining_quantity > 0`,
        )
        .all(warehouseId) as Array<{
        location_id: number;
        received_at: string | null;
        expiry_date: string | null;
        remaining_quantity: number;
      }>;
      const byLoc = new Map<
        number,
        { weighted: number; weight: number; oldest: number; slow: number; expiryRisk: number }
      >();
      const now = Date.now();
      const today = new Date().toISOString().slice(0, 10);
      for (const row of layerRows) {
        const days = ageDays(row.received_at, now);
        const qty = Number(row.remaining_quantity);
        const cur = byLoc.get(Number(row.location_id)) ?? {
          weighted: 0,
          weight: 0,
          oldest: 0,
          slow: 0,
          expiryRisk: 0,
        };
        if (days != null) {
          cur.weighted += days * qty;
          cur.weight += qty;
          cur.oldest = Math.max(cur.oldest, days);
          if (days >= 365) cur.slow += qty;
        }
        if (row.expiry_date) {
          const exp = String(row.expiry_date);
          const daysTo = Math.floor((Date.parse(exp) - Date.parse(today)) / 86400000);
          if (daysTo <= 30) cur.expiryRisk += qty;
        }
        byLoc.set(Number(row.location_id), cur);
      }
      return locs.map((loc) => {
        const cur = byLoc.get(loc.id);
        const empty = !cur || cur.weight <= 0;
        let value: number | null = null;
        if (!empty && cur) {
          if (metric === "avg_age_days") value = cur.weighted / cur.weight;
          else if (metric === "oldest_age_days") value = cur.oldest;
          else if (metric === "slow_moving") value = cur.slow;
          else value = cur.expiryRisk;
        }
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value == null ? null : Math.round(value * 100) / 100,
          normalizedValue: value,
          bucket:
            metric === "slow_moving" || metric === "expiry_risk"
              ? empty || !value
                ? "empty"
                : ageBucket(365, false)
              : ageBucket(value, empty),
          unit: metric === "slow_moving" || metric === "expiry_risk" ? "units" : "days",
          dataQuality: (empty ? "zero" : "known") as DataQuality,
          warningCodes: [],
          details: cur ?? {},
        };
      });
    }

    if (metric === "abc_distribution") {
      const rows = this.db
        .prepare(
          `SELECT pl.location_id AS location_id,
                  COALESCE(cr.abc_class, 'UNCLASSIFIED') AS abc_class,
                  SUM(pl.quantity) AS qty
           FROM product_locations pl
           JOIN locations l ON l.id = pl.location_id
           LEFT JOIN abc_classification_results cr
             ON cr.product_id = pl.product_id AND cr.is_current = 1
           WHERE l.warehouse_id = ? AND pl.quantity > 0
           GROUP BY pl.location_id, COALESCE(cr.abc_class, 'UNCLASSIFIED')`,
        )
        .all(warehouseId) as Array<{ location_id: number; abc_class: string; qty: number }>;
      const byLoc = new Map<number, Record<string, number>>();
      for (const r of rows) {
        const m = byLoc.get(Number(r.location_id)) ?? {};
        m[String(r.abc_class)] = (m[String(r.abc_class)] ?? 0) + Number(r.qty);
        byLoc.set(Number(r.location_id), m);
      }
      return locs.map((loc) => {
        const m = byLoc.get(loc.id);
        if (!m) {
          return {
            locationId: loc.id,
            mapBlockId: bindings.get(loc.id) ?? null,
            metricValue: null,
            normalizedValue: null,
            bucket: "empty",
            unit: null,
            dataQuality: "zero" as DataQuality,
            warningCodes: [],
            details: {},
          };
        }
        const dominant = Object.entries(m).sort((a, b) => b[1] - a[1])[0]![0];
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: m[dominant] ?? 0,
          normalizedValue: null,
          bucket: dominant,
          unit: "units",
          dataQuality: "known" as DataQuality,
          warningCodes: [],
          details: m,
        };
      });
    }

    if (metric === "pick_frequency") {
      const stopRows = this.db
        .prepare(
          `SELECT s.location_id AS location_id, COUNT(*) AS c
           FROM picking_task_stops s
           JOIN picking_tasks t ON t.id = s.picking_task_id
           WHERE t.warehouse_id = ?
             AND t.status NOT IN ('cancelled','failed','stale')
             AND s.updated_at >= ? AND s.updated_at <= ?
             AND s.location_id IS NOT NULL
           GROUP BY s.location_id`,
        )
        .all(warehouseId, period.start, period.end) as Array<{ location_id: number; c: number }>;
      const byLoc = new Map(stopRows.map((r) => [Number(r.location_id), Number(r.c)]));
      const positive = [...byLoc.values()].filter((v) => v > 0).sort((a, b) => a - b);
      const hasAnyHistory = byLoc.size > 0;
      return locs.map((loc) => {
        const value = byLoc.get(loc.id) ?? 0;
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: positive.length ? value / (positive[positive.length - 1] || 1) : 0,
          bucket: !hasAnyHistory && value === 0 ? "unknown" : value === 0 ? "no_activity" : tertileBucket(value, positive),
          unit: "count",
          dataQuality: (!hasAnyHistory ? "unknown" : value === 0 ? "no_activity" : "known") as DataQuality,
          warningCodes: [],
          details: { period },
        };
      });
    }

    if (metric === "putaway_frequency") {
      const rows = this.db
        .prepare(
          `SELECT ti.target_location_id AS location_id, COUNT(*) AS c
           FROM putaway_task_items ti
           JOIN putaway_tasks t ON t.id = ti.task_id
           WHERE t.warehouse_id = ?
             AND ti.created_at >= ? AND ti.created_at <= ?
             AND ti.target_location_id IS NOT NULL
           GROUP BY ti.target_location_id`,
        )
        .all(warehouseId, period.start, period.end) as Array<{ location_id: number; c: number }>;
      const byLoc = new Map(rows.map((r) => [Number(r.location_id), Number(r.c)]));
      const positive = [...byLoc.values()].filter((v) => v > 0).sort((a, b) => a - b);
      const hasAny = byLoc.size > 0;
      return locs.map((loc) => {
        const value = byLoc.get(loc.id) ?? 0;
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: positive.length ? value / (positive[positive.length - 1] || 1) : 0,
          bucket: !hasAny && value === 0 ? "unknown" : value === 0 ? "no_activity" : tertileBucket(value, positive),
          unit: "count",
          dataQuality: (!hasAny ? "unknown" : value === 0 ? "no_activity" : "known") as DataQuality,
          warningCodes: [],
          details: { period },
        };
      });
    }

    if (metric === "congestion") {
      const rows = this.db
        .prepare(
          `SELECT s.location_id AS location_id, COUNT(*) AS c
           FROM picking_task_stops s
           JOIN picking_tasks t ON t.id = s.picking_task_id
           WHERE t.warehouse_id = ?
             AND t.status IN ('created','assigned','in_progress','paused')
             AND s.status IN ('pending','active')
             AND s.location_id IS NOT NULL
           GROUP BY s.location_id`,
        )
        .all(warehouseId) as Array<{ location_id: number; c: number }>;
      const byLoc = new Map(rows.map((r) => [Number(r.location_id), Number(r.c)]));
      return locs.map((loc) => {
        const value = byLoc.get(loc.id) ?? 0;
        return {
          locationId: loc.id,
          mapBlockId: bindings.get(loc.id) ?? null,
          metricValue: value,
          normalizedValue: value,
          bucket: value === 0 ? "none" : value >= 3 ? "high" : "low",
          unit: "count",
          dataQuality: "estimated" as DataQuality,
          warningCodes: [],
          details: { quality: "estimated", note: "not real-time person tracking" },
        };
      });
    }

    // exceptions
    return locs.map((loc) => {
      const codes: string[] = [];
      const agg = inv.get(loc.id);
      const used = agg?.qty ?? 0;
      if (loc.max_units != null && loc.max_units > 0 && used > loc.max_units) {
        codes.push("warehouse_map_capacity_exceeded");
      }
      if (loc.location_role === "quarantine" || loc.location_role === "damaged" || loc.location_role === "blocked") {
        codes.push(`role_${loc.location_role}`);
      }
      if (loc.status !== "active") codes.push("location_inactive");
      if (!bindings.has(loc.id)) codes.push("warehouse_map_location_unmapped");
      return {
        locationId: loc.id,
        mapBlockId: bindings.get(loc.id) ?? null,
        metricValue: codes.length,
        normalizedValue: codes.length,
        bucket: codes.length === 0 ? "none" : codes.some((c) => c.includes("exceeded")) ? "error" : "warn",
        unit: "count",
        dataQuality: "known" as DataQuality,
        warningCodes: codes,
        details: { codes },
      };
    });
  }

  getRun(runId: number): HeatmapRunView {
    const row = this.db
      .prepare(`SELECT * FROM warehouse_heatmap_runs WHERE id = ?`)
      .get(runId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("warehouse_map_heatmap_snapshot_expired");
    const cells = (
      this.db
        .prepare(`SELECT * FROM warehouse_heatmap_cells WHERE run_id = ? ORDER BY location_id`)
        .all(runId) as Array<Record<string, unknown>>
    ).map(
      (c) =>
        ({
          locationId: Number(c.location_id),
          mapBlockId: c.map_block_id == null ? null : Number(c.map_block_id),
          metricValue: c.metric_value == null ? null : Number(c.metric_value),
          normalizedValue: c.normalized_value == null ? null : Number(c.normalized_value),
          bucket: String(c.bucket),
          unit: c.unit == null ? null : String(c.unit),
          dataQuality: c.data_quality as DataQuality,
          warningCodes: JSON.parse(String(c.warning_codes_json ?? "[]")) as string[],
          details: JSON.parse(String(c.details_json ?? "{}")) as Record<string, unknown>,
        }) satisfies HeatmapCellView,
    );
    return {
      id: Number(row.id),
      runNo: String(row.run_no),
      warehouseId: Number(row.warehouse_id),
      layoutId: row.layout_id == null ? null : Number(row.layout_id),
      layoutVersionId: row.layout_version_id == null ? null : Number(row.layout_version_id),
      mapContentHash: row.map_content_hash == null ? null : String(row.map_content_hash),
      metricType: row.metric_type as HeatmapMetricType,
      periodStart: row.period_start == null ? null : String(row.period_start),
      periodEnd: row.period_end == null ? null : String(row.period_end),
      periodCode: row.period_code == null ? null : String(row.period_code),
      status: row.status as HeatmapRunView["status"],
      inputHash: String(row.input_hash),
      dataQuality: row.data_quality as DataQuality,
      normalization: row.normalization as HeatmapRunView["normalization"],
      unit: row.unit == null ? null : String(row.unit),
      cellCount: Number(row.cell_count),
      warningCount: Number(row.warning_count),
      legend: JSON.parse(String(row.legend_json ?? "[]")) as LegendBand[],
      warnings: JSON.parse(String(row.warnings_json ?? "[]")) as string[],
      generatedBy: row.generated_by == null ? null : String(row.generated_by),
      generatedAt: String(row.generated_at),
      expiresAt: row.expires_at == null ? null : String(row.expires_at),
      cells,
    };
  }

  listRuns(warehouseId: number, limit = 50): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT id, run_no, metric_type, period_code, status, data_quality, cell_count,
                warning_count, generated_at, map_content_hash, input_hash
         FROM warehouse_heatmap_runs
         WHERE warehouse_id = ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(warehouseId, limit) as Array<Record<string, unknown>>;
  }
}
