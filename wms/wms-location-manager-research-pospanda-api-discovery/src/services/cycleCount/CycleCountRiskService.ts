import type { SqliteDatabase } from "../../db/connection.js";
import type {
  CycleCountPolicy,
  PlanCandidate,
  RiskBreakdown,
  RiskWeights,
} from "./cycleCountTypes.js";

function daysBetween(iso: string | null, now = Date.now()): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (now - t) / (1000 * 60 * 60 * 24));
}

function abcScore(abc: string | null, w: RiskWeights): number {
  if (abc === "A") return w.abc_weight;
  if (abc === "B") return w.abc_weight * 0.5;
  if (abc === "C") return w.abc_weight * 0.2;
  return w.abc_weight * 0.3;
}

export class CycleCountRiskService {
  constructor(private readonly db: SqliteDatabase) {}

  buildCandidates(
    warehouseId: number,
    policy: CycleCountPolicy,
    riskThreshold: number,
    limit = 10000,
  ): PlanCandidate[] {
    const w = policy.risk_weights;
    const now = Date.now();

    const rows = this.db
      .prepare(
        `SELECT
           pl.product_id,
           pl.location_id,
           pl.batch_no,
           pl.quantity,
           p.reference AS product_reference,
           l.location_code,
           l.aisle,
           l.zone,
           cr.abc_class,
           cr.xyz_class,
           (
             SELECT MAX(si.counted_at)
             FROM stocktake_items si
             JOIN stocktake_orders so ON so.id = si.stocktake_order_id
             WHERE si.product_id = pl.product_id
               AND si.location_id = pl.location_id
               AND so.status = 'completed'
               AND si.counted_at IS NOT NULL
           ) AS last_count_at,
           (
             SELECT AVG(ABS(si.difference_quantity) * 1.0 / NULLIF(ABS(si.snapshot_quantity), 0))
             FROM stocktake_items si
             JOIN stocktake_orders so ON so.id = si.stocktake_order_id
             WHERE si.product_id = pl.product_id
               AND si.location_id = pl.location_id
               AND so.status = 'completed'
               AND si.difference_quantity IS NOT NULL
           ) AS hist_var_rate,
           (
             SELECT COUNT(*)
             FROM inventory_transactions it
             WHERE it.product_id = pl.product_id
               AND it.location_id = pl.location_id
               AND it.created_at >= datetime('now', '-90 days')
           ) AS movement_count,
           (
             SELECT MAX(julianday('now') - julianday(al.received_at))
             FROM inventory_aging_layers al
             WHERE al.product_id = pl.product_id
               AND al.location_id = pl.location_id
               AND al.remaining_quantity > 0
           ) AS aging_days,
           (
             SELECT SUM(al.unit_cost * al.remaining_quantity)
             FROM inventory_aging_layers al
             WHERE al.product_id = pl.product_id
               AND al.location_id = pl.location_id
               AND al.remaining_quantity > 0
           ) AS inventory_value
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         JOIN locations l ON l.id = pl.location_id
         LEFT JOIN abc_classification_results cr
           ON cr.product_id = pl.product_id
          AND cr.warehouse_id = ?
          AND cr.is_current = 1
         WHERE l.warehouse_id = ?
           AND l.status = 'active'
           AND pl.quantity >= 0
         ORDER BY pl.id
         LIMIT ?`,
      )
      .all(warehouseId, warehouseId, limit) as Array<{
      product_id: number;
      location_id: number;
      batch_no: string | null;
      quantity: number;
      product_reference: string;
      location_code: string;
      aisle: string | null;
      zone: string | null;
      abc_class: string | null;
      xyz_class: string | null;
      last_count_at: string | null;
      hist_var_rate: number | null;
      movement_count: number;
      aging_days: number | null;
      inventory_value: number | null;
    }>;

    const candidates: PlanCandidate[] = [];

    for (const row of rows) {
      const daysSince = daysBetween(row.last_count_at, now);
      const dueDays =
        row.abc_class === "A"
          ? policy.abc_period_a_days
          : row.abc_class === "B"
            ? policy.abc_period_b_days
            : row.abc_class === "C"
              ? policy.abc_period_c_days
              : policy.abc_period_b_days;

      const overdue = daysSince == null || daysSince >= dueDays;
      const histVar = row.hist_var_rate ?? 0;
      const movement = Number(row.movement_count ?? 0);
      const aging = row.aging_days ?? 0;
      const value = row.inventory_value;
      const highValue =
        policy.high_value_threshold != null &&
        value != null &&
        value >= policy.high_value_threshold;

      const breakdown: RiskBreakdown = {
        abc: abcScore(row.abc_class, w),
        value: highValue ? w.value_weight : value != null && value > 0 ? w.value_weight * 0.3 : 0,
        movement: Math.min(w.movement_weight, (movement / 50) * w.movement_weight),
        historical_variance: Math.min(
          w.historical_variance_weight,
          histVar * w.historical_variance_weight * 2,
        ),
        aging: Math.min(w.aging_weight, (aging / 180) * w.aging_weight),
        short_pick: 0,
        reallocation: 0,
        location_exception: 0,
        days_since_last_count: overdue
          ? w.days_since_last_count_weight
          : daysSince == null
            ? w.days_since_last_count_weight
            : Math.min(
                w.days_since_last_count_weight,
                (daysSince / dueDays) * w.days_since_last_count_weight,
              ),
        total: 0,
      };
      breakdown.total =
        breakdown.abc +
        breakdown.value +
        breakdown.movement +
        breakdown.historical_variance +
        breakdown.aging +
        breakdown.short_pick +
        breakdown.reallocation +
        breakdown.location_exception +
        breakdown.days_since_last_count;

      const reasons: string[] = [];
      if (row.abc_class === "A") reasons.push("abc_a_priority");
      if (overdue) reasons.push("overdue_cycle");
      if (daysSince == null) reasons.push("never_counted");
      if (histVar > 0.05) reasons.push("historical_variance");
      if (highValue) reasons.push("high_value");
      if (movement > 20) reasons.push("high_movement");
      if (aging > 90) reasons.push("aging_stock");

      // Soft score filter + hard overdue / never counted
      if (breakdown.total < riskThreshold && !overdue && daysSince != null) {
        continue;
      }

      candidates.push({
        product_id: row.product_id,
        location_id: row.location_id,
        batch_no: row.batch_no,
        product_reference: row.product_reference,
        location_code: row.location_code,
        abc_class: row.abc_class,
        xyz_class: row.xyz_class,
        risk_score: Math.round(breakdown.total * 100) / 100,
        risk_breakdown: breakdown,
        recommend_reasons: reasons.length ? reasons : ["risk_score"],
        last_count_at: row.last_count_at,
        historical_variance_rate: row.hist_var_rate,
        movement_frequency: movement,
        aging_days: row.aging_days,
        inventory_value: value,
        exception_codes: [],
        estimated_minutes: 1.5,
        snapshot_quantity: row.quantity,
      });
    }

    candidates.sort((a, b) => b.risk_score - a.risk_score);
    return candidates;
  }
}
