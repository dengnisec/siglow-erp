import type { SqliteDatabase } from "../../db/index.js";
import type { OpsAlertCandidate, OpsSeverity } from "./operationsTypes.js";
import { OperationsPolicyService } from "./OperationsPolicyService.js";

function dedupe(
  warehouseId: number,
  rule: string,
  entityType: string,
  entityId: string,
  scope: string,
): string {
  return `${warehouseId}|${rule}|${entityType}|${entityId}|${scope}`;
}

/**
 * Evaluates operations alert candidates by reading formal Stage 20.x tables.
 * Does not invent DOS / replenishment need — reuses profile mins and ABC/aging facts.
 */
export class OperationsAlertEngine {
  private readonly policies: OperationsPolicyService;

  constructor(private readonly db: SqliteDatabase) {
    this.policies = new OperationsPolicyService(db);
  }

  evaluate(warehouseId: number): OpsAlertCandidate[] {
    const policyMap = this.policies.getActivePolicyMap(warehouseId);
    const out: OpsAlertCandidate[] = [];
    const push = (c: OpsAlertCandidate, rule: string) => {
      const pol = policyMap.get(rule);
      if (!pol || Number(pol.enabled) !== 1) return;
      c.severity = String(pol.severity) as OpsSeverity;
      out.push(c);
    };

    this.evalInventoryStock(warehouseId, push);
    this.evalAgingExpiry(warehouseId, push);
    this.evalCapacity(warehouseId, push);
    this.evalPicking(warehouseId, push);
    this.evalPutaway(warehouseId, push);
    this.evalCycleCount(warehouseId, push);
    this.evalReplenishment(warehouseId, push);
    this.evalAbc(warehouseId, push);
    this.evalAccuracy(warehouseId, push);
    return out;
  }

  private evalInventoryStock(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    // Product totals in warehouse
    const rows = this.db
      .prepare(
        `SELECT p.id AS product_id, p.reference AS reference,
                COALESCE(SUM(pl.quantity), 0) AS on_hand,
                COALESCE(res.reserved, 0) AS reserved
         FROM products p
         LEFT JOIN product_locations pl ON pl.product_id = p.id
         LEFT JOIN locations l ON l.id = pl.location_id AND l.warehouse_id = ?
         LEFT JOIN (
           SELECT pl2.product_id AS product_id,
                  SUM(COALESCE(r.active_quantity, r.quantity)) AS reserved
           FROM inventory_reservations r
           JOIN product_locations pl2 ON pl2.id = r.inventory_relation_id
           JOIN locations l2 ON l2.id = pl2.location_id
           WHERE l2.warehouse_id = ? AND r.status = 'active'
           GROUP BY pl2.product_id
         ) res ON res.product_id = p.id
         WHERE p.is_active = 1
         GROUP BY p.id
         HAVING on_hand > 0 OR reserved > 0 OR EXISTS (
           SELECT 1 FROM replenishment_location_profiles rp
           WHERE rp.warehouse_id = ? AND rp.product_id = p.id AND rp.active = 1
         )
         LIMIT 150000`,
      )
      .all(warehouseId, warehouseId, warehouseId) as Array<{
      product_id: number;
      reference: string;
      on_hand: number;
      reserved: number;
    }>;

    const profiles = this.db
      .prepare(
        `SELECT product_id, location_id, minimum_quantity, maximum_quantity, safety_stock_quantity
         FROM replenishment_location_profiles
         WHERE warehouse_id = ? AND active = 1`,
      )
      .all(warehouseId) as Array<{
      product_id: number;
      location_id: number;
      minimum_quantity: number;
      maximum_quantity: number;
      safety_stock_quantity: number;
    }>;
    const profileByProduct = new Map<number, (typeof profiles)[0]>();
    for (const pr of profiles) {
      if (!profileByProduct.has(pr.product_id)) profileByProduct.set(pr.product_id, pr);
    }
    const faceQtyByKey = new Map<string, number>();
    if (profiles.length > 0) {
      const faceRows = this.db
        .prepare(
          `SELECT rp.product_id AS product_id, rp.location_id AS location_id,
                  COALESCE(SUM(pl.quantity), 0) AS q
           FROM replenishment_location_profiles rp
           LEFT JOIN product_locations pl
             ON pl.product_id = rp.product_id AND pl.location_id = rp.location_id
           WHERE rp.warehouse_id = ? AND rp.active = 1
           GROUP BY rp.product_id, rp.location_id`,
        )
        .all(warehouseId) as Array<{ product_id: number; location_id: number; q: number }>;
      for (const fr of faceRows) {
        faceQtyByKey.set(`${fr.product_id}:${fr.location_id}`, Number(fr.q));
      }
    }

    for (const row of rows) {
      const onHand = Number(row.on_hand);
      const reserved = Number(row.reserved);
      const available = onHand - reserved;
      const pid = String(row.product_id);
      const ref = String(row.reference);

      if (onHand <= 0) {
        push(
          {
            ruleCode: "OUT_OF_STOCK",
            module: "inventory",
            severity: "critical",
            entityType: "product",
            entityId: pid,
            scopeKey: "warehouse",
            dedupeKey: dedupe(warehouseId, "OUT_OF_STOCK", "product", pid, "warehouse"),
            title: `Out of stock: ${ref}`,
            message: `SKU ${ref} has zero on-hand in warehouse`,
            currentMetric: onHand,
            thresholdMetric: 0,
            metricUnit: "units",
            evidence: { onHand, reserved, available },
            recommendation: {
              code: "OPEN_REPLENISHMENT_PREVIEW",
              reason: "sku_out_of_stock",
              suggestedAction: "Run replenishment Preview",
              targetModule: "replenishment",
              targetNavigation: "page:replenishment|tab:preview",
            },
          },
          "OUT_OF_STOCK",
        );
      }

      if (available < 0) {
        push(
          {
            ruleCode: "NEGATIVE_AVAILABLE_RISK",
            module: "inventory",
            severity: "critical",
            entityType: "product",
            entityId: pid,
            scopeKey: "warehouse",
            dedupeKey: dedupe(warehouseId, "NEGATIVE_AVAILABLE_RISK", "product", pid, "warehouse"),
            title: `Negative available risk: ${ref}`,
            message: `Available ${available} (on_hand ${onHand} − reserved ${reserved})`,
            currentMetric: available,
            thresholdMetric: 0,
            metricUnit: "units",
            evidence: { onHand, reserved, available },
          },
          "NEGATIVE_AVAILABLE_RISK",
        );
      }

      if (reserved > onHand && onHand >= 0) {
        push(
          {
            ruleCode: "RESERVATION_EXCEEDS_AVAILABLE",
            module: "inventory",
            severity: "error",
            entityType: "product",
            entityId: pid,
            scopeKey: "warehouse",
            dedupeKey: dedupe(
              warehouseId,
              "RESERVATION_EXCEEDS_AVAILABLE",
              "product",
              pid,
              "warehouse",
            ),
            title: `Reservation exceeds on-hand: ${ref}`,
            message: `Reserved ${reserved} > on_hand ${onHand}`,
            currentMetric: reserved,
            thresholdMetric: onHand,
            metricUnit: "units",
            evidence: { onHand, reserved },
          },
          "RESERVATION_EXCEEDS_AVAILABLE",
        );
      }

      const profile = profileByProduct.get(row.product_id);
      if (profile) {
        const faceQty = faceQtyByKey.get(`${row.product_id}:${profile.location_id}`) ?? 0;
        if (faceQty < Number(profile.minimum_quantity)) {
          push(
            {
              ruleCode: "LOW_STOCK",
              module: "inventory",
              severity: "warning",
              entityType: "product_location",
              entityId: `${row.product_id}:${profile.location_id}`,
              scopeKey: `loc:${profile.location_id}`,
              dedupeKey: dedupe(
                warehouseId,
                "LOW_STOCK",
                "product_location",
                `${row.product_id}:${profile.location_id}`,
                `loc:${profile.location_id}`,
              ),
              title: `Low stock on pick face: ${ref}`,
              message: `Face qty ${faceQty} < minimum ${profile.minimum_quantity}`,
              currentMetric: faceQty,
              thresholdMetric: Number(profile.minimum_quantity),
              metricUnit: "units",
              evidence: {
                faceQty,
                minimum: profile.minimum_quantity,
                locationId: profile.location_id,
              },
              recommendation: {
                code: "OPEN_REPLENISHMENT_PREVIEW",
                reason: "below_minimum",
                suggestedAction: "Open replenishment Preview",
                targetModule: "replenishment",
                targetNavigation: "page:replenishment|tab:preview",
              },
            },
            "LOW_STOCK",
          );
        }
        if (faceQty < Number(profile.safety_stock_quantity)) {
          push(
            {
              ruleCode: "BELOW_SAFETY_STOCK",
              module: "inventory",
              severity: "error",
              entityType: "product_location",
              entityId: `${row.product_id}:${profile.location_id}`,
              scopeKey: `loc:${profile.location_id}`,
              dedupeKey: dedupe(
                warehouseId,
                "BELOW_SAFETY_STOCK",
                "product_location",
                `${row.product_id}:${profile.location_id}`,
                `loc:${profile.location_id}`,
              ),
              title: `Below safety stock: ${ref}`,
              message: `Face qty ${faceQty} < safety ${profile.safety_stock_quantity}`,
              currentMetric: faceQty,
              thresholdMetric: Number(profile.safety_stock_quantity),
              metricUnit: "units",
              evidence: { faceQty, safety: profile.safety_stock_quantity },
            },
            "BELOW_SAFETY_STOCK",
          );
        }
        if (faceQty > Number(profile.maximum_quantity)) {
          push(
            {
              ruleCode: "EXCESS_STOCK",
              module: "inventory",
              severity: "warning",
              entityType: "product_location",
              entityId: `${row.product_id}:${profile.location_id}`,
              scopeKey: `loc:${profile.location_id}`,
              dedupeKey: dedupe(
                warehouseId,
                "EXCESS_STOCK",
                "product_location",
                `${row.product_id}:${profile.location_id}`,
                `loc:${profile.location_id}`,
              ),
              title: `Excess stock on pick face: ${ref}`,
              message: `Face qty ${faceQty} > maximum ${profile.maximum_quantity}`,
              currentMetric: faceQty,
              thresholdMetric: Number(profile.maximum_quantity),
              metricUnit: "units",
              evidence: { faceQty, maximum: profile.maximum_quantity },
            },
            "EXCESS_STOCK",
          );
        }
        if (faceQty <= 0) {
          push(
            {
              ruleCode: "PICK_FACE_STOCKOUT_RISK",
              module: "replenishment",
              severity: "error",
              entityType: "product_location",
              entityId: `${row.product_id}:${profile.location_id}`,
              scopeKey: `loc:${profile.location_id}`,
              dedupeKey: dedupe(
                warehouseId,
                "PICK_FACE_STOCKOUT_RISK",
                "product_location",
                `${row.product_id}:${profile.location_id}`,
                `loc:${profile.location_id}`,
              ),
              title: `Pick-face stockout risk: ${ref}`,
              message: `Picking face empty for ${ref}`,
              currentMetric: faceQty,
              thresholdMetric: 0,
              metricUnit: "units",
              evidence: { locationId: profile.location_id },
              recommendation: {
                code: "OPEN_REPLENISHMENT_PREVIEW",
                reason: "pick_face_empty",
                suggestedAction: "Open replenishment Preview",
                targetModule: "replenishment",
                targetNavigation: "page:replenishment|tab:preview",
              },
            },
            "PICK_FACE_STOCKOUT_RISK",
          );
        }
      }
    }
  }

  private evalAgingExpiry(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const today = new Date().toISOString().slice(0, 10);
    const in30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const in60 = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);

    const buckets = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN julianday(?) - julianday(substr(received_at,1,10)) > 90
                    THEN remaining_quantity ELSE 0 END) AS over90,
           SUM(CASE WHEN julianday(?) - julianday(substr(received_at,1,10)) > 180
                    THEN remaining_quantity ELSE 0 END) AS over180,
           SUM(CASE WHEN julianday(?) - julianday(substr(received_at,1,10)) > 365
                    THEN remaining_quantity ELSE 0 END) AS over365,
           SUM(CASE WHEN expiry_date IS NOT NULL AND expiry_date < ?
                    THEN remaining_quantity ELSE 0 END) AS expired,
           SUM(CASE WHEN expiry_date IS NOT NULL AND expiry_date >= ? AND expiry_date < ?
                    THEN remaining_quantity ELSE 0 END) AS exp30,
           SUM(CASE WHEN expiry_date IS NOT NULL AND expiry_date >= ? AND expiry_date < ?
                    THEN remaining_quantity ELSE 0 END) AS exp60,
           SUM(CASE WHEN source_type IS NULL OR source_type = '' OR source_type = 'UNKNOWN'
                    THEN remaining_quantity ELSE 0 END) AS unknown_src
         FROM inventory_aging_layers
         WHERE warehouse_id = ? AND remaining_quantity > 0`,
      )
      .get(today, today, today, today, today, in30, in30, in60, warehouseId) as Record<
      string,
      number
    >;

    const emitQty = (
      rule: OpsAlertCandidate["ruleCode"],
      qty: number,
      title: string,
      threshold: number,
    ) => {
      if (qty <= 0) return;
      push(
        {
          ruleCode: rule,
          module: "aging",
          severity: "warning",
          entityType: "warehouse",
          entityId: String(warehouseId),
          scopeKey: "aging",
          dedupeKey: dedupe(warehouseId, rule, "warehouse", String(warehouseId), "aging"),
          title,
          message: `${qty} units`,
          currentMetric: qty,
          thresholdMetric: threshold,
          metricUnit: "units",
          evidence: { quantity: qty, asOf: today },
          recommendation: {
            code: "OPEN_AGING_DASHBOARD",
            reason: "aging_risk",
            suggestedAction: "Review aging dashboard",
            targetModule: "aging",
            targetNavigation: "page:inventory-aging|tab:dashboard",
          },
        },
        rule,
      );
    };

    emitQty("AGING_OVER_90_DAYS", Number(buckets.over90 ?? 0), "Aged stock > 90 days", 0);
    emitQty("AGING_OVER_180_DAYS", Number(buckets.over180 ?? 0), "Aged stock > 180 days", 0);
    emitQty("AGING_OVER_365_DAYS", Number(buckets.over365 ?? 0), "Aged stock > 365 days", 0);
    emitQty("EXPIRED_STOCK", Number(buckets.expired ?? 0), "Expired stock", 0);
    emitQty("EXPIRING_30_DAYS", Number(buckets.exp30 ?? 0), "Expiring within 30 days", 0);
    emitQty("EXPIRING_60_DAYS", Number(buckets.exp60 ?? 0), "Expiring within 60 days", 0);
    emitQty(
      "AGING_SOURCE_UNKNOWN",
      Number(buckets.unknown_src ?? 0),
      "Unknown aging source stock",
      0,
    );
  }

  private evalCapacity(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const over = this.db
      .prepare(
        `SELECT l.id AS location_id, l.location_code, l.max_units,
                COALESCE(SUM(pl.quantity),0) AS qty
         FROM locations l
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.warehouse_id = ? AND l.max_units IS NOT NULL
         GROUP BY l.id
         HAVING qty > l.max_units
         LIMIT 150000`,
      )
      .all(warehouseId) as Array<{
      location_id: number;
      location_code: string;
      max_units: number;
      qty: number;
    }>;
    for (const row of over) {
      push(
        {
          ruleCode: "LOCATION_CAPACITY_EXCEEDED",
          module: "capacity",
          severity: "error",
          entityType: "location",
          entityId: String(row.location_id),
          scopeKey: "capacity",
          dedupeKey: dedupe(
            warehouseId,
            "LOCATION_CAPACITY_EXCEEDED",
            "location",
            String(row.location_id),
            "capacity",
          ),
          title: `Capacity exceeded: ${row.location_code}`,
          message: `Occupancy ${row.qty} > max ${row.max_units}`,
          currentMetric: Number(row.qty),
          thresholdMetric: Number(row.max_units),
          metricUnit: "units",
          evidence: { ...row },
          recommendation: {
            code: "OPEN_MAP_LOCATION",
            reason: "over_capacity",
            suggestedAction: "Open warehouse map location detail",
            targetModule: "warehouse_map",
            targetNavigation: `page:warehouse-map-ops|location:${row.location_id}`,
          },
        },
        "LOCATION_CAPACITY_EXCEEDED",
      );
    }

    const blocked = this.db
      .prepare(
        `SELECT l.id AS location_id, l.location_code, l.status,
                COALESCE(SUM(pl.quantity),0) AS qty
         FROM locations l
         JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.warehouse_id = ? AND l.status IN ('blocked','inactive')
         GROUP BY l.id
         HAVING qty > 0
         LIMIT 2000`,
      )
      .all(warehouseId) as Array<{
      location_id: number;
      location_code: string;
      status: string;
      qty: number;
    }>;
    for (const row of blocked) {
      const rule =
        row.status === "blocked"
          ? ("LOCATION_BLOCKED_WITH_STOCK" as const)
          : ("LOCATION_INACTIVE_WITH_STOCK" as const);
      push(
        {
          ruleCode: rule,
          module: "capacity",
          severity: "warning",
          entityType: "location",
          entityId: String(row.location_id),
          scopeKey: "status",
          dedupeKey: dedupe(warehouseId, rule, "location", String(row.location_id), "status"),
          title: `${row.status} location with stock: ${row.location_code}`,
          message: `${row.qty} units on ${row.status} location`,
          currentMetric: Number(row.qty),
          thresholdMetric: 0,
          metricUnit: "units",
          evidence: { ...row },
          recommendation: {
            code: "OPEN_MAP_LOCATION",
            reason: "blocked_with_stock",
            suggestedAction: "Open warehouse map location detail",
            targetModule: "warehouse_map",
            targetNavigation: `page:warehouse-map-ops|location:${row.location_id}`,
          },
        },
        rule,
      );
    }
  }

  private evalPicking(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const overdue = this.db
      .prepare(
        `SELECT id, task_no, status, created_at
         FROM picking_tasks
         WHERE warehouse_id = ?
           AND status IN ('ready','assigned','in_progress')
           AND created_at < datetime('now', '-8 hours')
         LIMIT 2000`,
      )
      .all(warehouseId) as Array<{ id: number; task_no: string; status: string }>;
    for (const t of overdue) {
      push(
        {
          ruleCode: "PICKING_TASK_OVERDUE",
          module: "picking",
          severity: "warning",
          entityType: "picking_task",
          entityId: String(t.id),
          scopeKey: "task",
          dedupeKey: dedupe(warehouseId, "PICKING_TASK_OVERDUE", "picking_task", String(t.id), "task"),
          title: `Picking overdue: ${t.task_no}`,
          message: `Task ${t.task_no} still ${t.status}`,
          currentMetric: 1,
          thresholdMetric: 0,
          metricUnit: "tasks",
          evidence: { ...t, congestionNote: "estimated" },
        },
        "PICKING_TASK_OVERDUE",
      );
    }

    const short = this.db
      .prepare(
        `SELECT
           COUNT(*) AS lines,
           SUM(CASE WHEN COALESCE(pti.short_quantity,0) > 0 THEN 1 ELSE 0 END) AS short_lines
         FROM picking_task_items pti
         JOIN picking_tasks pt ON pt.id = pti.picking_task_id
         WHERE pt.warehouse_id = ?
           AND pt.created_at >= datetime('now', '-7 days')`,
      )
      .get(warehouseId) as { lines: number; short_lines: number };
    const lines = Number(short.lines ?? 0);
    const shortLines = Number(short.short_lines ?? 0);
    const rate = lines > 0 ? shortLines / lines : 0;
    if (lines >= 10 && rate >= 0.1) {
      push(
        {
          ruleCode: "PICKING_SHORT_RATE_HIGH",
          module: "picking",
          severity: "error",
          entityType: "warehouse",
          entityId: String(warehouseId),
          scopeKey: "7d",
          dedupeKey: dedupe(warehouseId, "PICKING_SHORT_RATE_HIGH", "warehouse", String(warehouseId), "7d"),
          title: "High picking short rate (7d)",
          message: `Short rate ${(rate * 100).toFixed(1)}% (estimated from task items)`,
          currentMetric: rate,
          thresholdMetric: 0.1,
          metricUnit: "rate",
          evidence: { lines, shortLines, rate, note: "estimated" },
        },
        "PICKING_SHORT_RATE_HIGH",
      );
    }
  }

  private evalPutaway(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const overdue = this.db
      .prepare(
        `SELECT id, task_no, status
         FROM putaway_tasks
         WHERE warehouse_id = ?
           AND status IN ('ready','assigned','in_progress','draft')
           AND created_at < datetime('now', '-24 hours')
         LIMIT 2000`,
      )
      .all(warehouseId) as Array<{ id: number; task_no: string; status: string }>;
    for (const t of overdue) {
      push(
        {
          ruleCode: "PUTAWAY_TASK_OVERDUE",
          module: "putaway",
          severity: "warning",
          entityType: "putaway_task",
          entityId: String(t.id),
          scopeKey: "task",
          dedupeKey: dedupe(warehouseId, "PUTAWAY_TASK_OVERDUE", "putaway_task", String(t.id), "task"),
          title: `Putaway overdue: ${t.task_no}`,
          message: `Task still ${t.status}`,
          currentMetric: 1,
          thresholdMetric: 0,
          metricUnit: "tasks",
          evidence: { ...t },
        },
        "PUTAWAY_TASK_OVERDUE",
      );
    }
  }

  private evalCycleCount(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const overdue = this.db
      .prepare(
        `SELECT id, plan_no, status
         FROM cycle_count_plans
         WHERE warehouse_id = ?
           AND status IN ('draft','preview','published','in_progress')
           AND created_at < datetime('now', '-7 days')
         LIMIT 500`,
      )
      .all(warehouseId) as Array<{ id: number; plan_no: string; status: string }>;
    for (const p of overdue) {
      push(
        {
          ruleCode: "CYCLE_COUNT_OVERDUE",
          module: "cycle_count",
          severity: "warning",
          entityType: "cycle_count_plan",
          entityId: String(p.id),
          scopeKey: "plan",
          dedupeKey: dedupe(
            warehouseId,
            "CYCLE_COUNT_OVERDUE",
            "cycle_count_plan",
            String(p.id),
            "plan",
          ),
          title: `Cycle count overdue: ${p.plan_no}`,
          message: `Plan still ${p.status}`,
          currentMetric: 1,
          thresholdMetric: 0,
          metricUnit: "plans",
          evidence: { ...p },
          recommendation: {
            code: "OPEN_CYCLE_COUNT_PREVIEW",
            reason: "count_overdue",
            suggestedAction: "Open cycle count Preview",
            targetModule: "cycle_count",
            targetNavigation: "page:cycle-count|tab:preview",
          },
        },
        "CYCLE_COUNT_OVERDUE",
      );
    }

    const pendingApproval = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM cycle_count_reviews r
             JOIN cycle_count_tasks t ON t.id = r.task_id
             WHERE t.warehouse_id = ?
               AND r.status IN ('pending_review','adjustment_pending')`,
          )
          .get(warehouseId) as { c: number } | undefined
      )?.c ?? 0,
    );
    if (pendingApproval > 0) {
      push(
        {
          ruleCode: "APPROVAL_PENDING",
          module: "cycle_count",
          severity: "warning",
          entityType: "warehouse",
          entityId: String(warehouseId),
          scopeKey: "approvals",
          dedupeKey: dedupe(warehouseId, "APPROVAL_PENDING", "warehouse", String(warehouseId), "approvals"),
          title: "Cycle count approvals pending",
          message: `${pendingApproval} pending approvals`,
          currentMetric: pendingApproval,
          thresholdMetric: 0,
          metricUnit: "approvals",
          evidence: { pendingApproval },
        },
        "APPROVAL_PENDING",
      );
    }
  }

  private evalReplenishment(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const below = this.db
      .prepare(
        `SELECT rp.product_id, rp.location_id, rp.minimum_quantity, rp.maximum_quantity,
                rp.target_quantity, p.reference AS product_reference,
                COALESCE((
                  SELECT SUM(pl.quantity) FROM product_locations pl
                  WHERE pl.product_id = rp.product_id AND pl.location_id = rp.location_id
                ), 0) AS face_qty
         FROM replenishment_location_profiles rp
         JOIN products p ON p.id = rp.product_id
         WHERE rp.warehouse_id = ? AND rp.active = 1
         LIMIT 150000`,
      )
      .all(warehouseId) as Array<{
      product_id: number;
      location_id: number;
      minimum_quantity: number;
      maximum_quantity: number;
      target_quantity: number | null;
      product_reference: string;
      face_qty: number;
    }>;
    for (const row of below) {
      if (Number(row.face_qty) >= Number(row.minimum_quantity)) continue;
      const critical = Number(row.face_qty) <= 0;
      const rule = critical ? ("REPLENISHMENT_CRITICAL" as const) : ("REPLENISHMENT_REQUIRED" as const);
      const target = Number(
        row.target_quantity ?? row.maximum_quantity ?? row.minimum_quantity,
      );
      const suggested = Math.max(0, target - Number(row.face_qty));
      const ref = row.product_reference || String(row.product_id);
      push(
        {
          ruleCode: rule,
          module: "replenishment",
          severity: critical ? "critical" : "warning",
          entityType: "product_location",
          entityId: `${row.product_id}:${row.location_id}`,
          scopeKey: `loc:${row.location_id}`,
          dedupeKey: dedupe(
            warehouseId,
            rule,
            "product_location",
            `${row.product_id}:${row.location_id}`,
            `loc:${row.location_id}`,
          ),
          title: critical
            ? `Replenishment critical: ${ref}`
            : `Replenishment required: ${ref}`,
          message: `Face ${row.face_qty} < min ${row.minimum_quantity}`,
          currentMetric: Number(row.face_qty),
          thresholdMetric: Number(row.minimum_quantity),
          metricUnit: "units",
          evidence: {
            product_id: row.product_id,
            location_id: row.location_id,
            minimum_quantity: row.minimum_quantity,
            maximum_quantity: row.maximum_quantity,
            target_quantity: row.target_quantity,
            face_qty: row.face_qty,
            product_reference: ref,
            suggested_replenish_qty: suggested,
          },
          recommendation: {
            code: "OPEN_REPLENISHMENT_PREVIEW",
            reason: "replenishment_need",
            suggestedAction: "Open replenishment Preview",
            targetModule: "replenishment",
            targetNavigation: "page:replenishment|tab:preview",
          },
        },
        rule,
      );
    }

    const overdueTasks = this.db
      .prepare(
        `SELECT id, task_no, status
         FROM replenishment_tasks
         WHERE warehouse_id = ?
           AND status IN ('ready','assigned','in_progress','partially_completed')
           AND created_at < datetime('now', '-24 hours')
         LIMIT 2000`,
      )
      .all(warehouseId) as Array<{ id: number; task_no: string }>;
    for (const t of overdueTasks) {
      push(
        {
          ruleCode: "REPLENISHMENT_OVERDUE",
          module: "replenishment",
          severity: "warning",
          entityType: "replenishment_task",
          entityId: String(t.id),
          scopeKey: "task",
          dedupeKey: dedupe(
            warehouseId,
            "REPLENISHMENT_OVERDUE",
            "replenishment_task",
            String(t.id),
            "task",
          ),
          title: `Replenishment overdue: ${t.task_no}`,
          message: "Task open > 24h",
          currentMetric: 1,
          thresholdMetric: 0,
          metricUnit: "tasks",
          evidence: { ...t },
        },
        "REPLENISHMENT_OVERDUE",
      );
    }
  }

  private evalAbc(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const abcOut = this.db
      .prepare(
        `SELECT a.product_id, a.abc_class
         FROM abc_classification_results a
         WHERE a.warehouse_id = ? AND a.is_current = 1 AND a.abc_class = 'A'
         LIMIT 5000`,
      )
      .all(warehouseId) as Array<{ product_id: number; abc_class: string }>;
    for (const row of abcOut) {
      const onHand = Number(
        (
          this.db
            .prepare(
              `SELECT COALESCE(SUM(pl.quantity),0) AS q
               FROM product_locations pl
               JOIN locations l ON l.id = pl.location_id
               WHERE pl.product_id = ? AND l.warehouse_id = ?`,
            )
            .get(row.product_id, warehouseId) as { q: number }
        ).q,
      );
      if (onHand > 0) continue;
      push(
        {
          ruleCode: "ABC_A_OUT_OF_STOCK",
          module: "abc",
          severity: "critical",
          entityType: "product",
          entityId: String(row.product_id),
          scopeKey: "abc_a",
          dedupeKey: dedupe(
            warehouseId,
            "ABC_A_OUT_OF_STOCK",
            "product",
            String(row.product_id),
            "abc_a",
          ),
          title: "ABC-A out of stock",
          message: `Product ${row.product_id} class A has zero stock`,
          currentMetric: onHand,
          thresholdMetric: 0,
          metricUnit: "units",
          evidence: { productId: row.product_id, abcClass: "A" },
          recommendation: {
            code: "OPEN_REPLENISHMENT_PREVIEW",
            reason: "abc_a_oos",
            suggestedAction: "Open replenishment Preview",
            targetModule: "replenishment",
            targetNavigation: "page:replenishment|tab:preview",
          },
        },
        "ABC_A_OUT_OF_STOCK",
      );
    }
  }

  private evalAccuracy(
    warehouseId: number,
    push: (c: OpsAlertCandidate, rule: string) => void,
  ): void {
    const unknown = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(remaining_quantity),0) AS q
             FROM inventory_aging_layers
             WHERE warehouse_id = ?
               AND remaining_quantity > 0
               AND (source_type IS NULL OR source_type = '' OR source_type = 'UNKNOWN'
                    OR source_type = 'INITIAL_INVENTORY')`,
          )
          .get(warehouseId) as { q: number }
      ).q,
    );
    const total = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(remaining_quantity),0) AS q
             FROM inventory_aging_layers
             WHERE warehouse_id = ? AND remaining_quantity > 0`,
          )
          .get(warehouseId) as { q: number }
      ).q,
    );
    if (total > 0 && unknown / total >= 0.25) {
      push(
        {
          ruleCode: "UNKNOWN_SOURCE_STOCK_HIGH",
          module: "accuracy",
          severity: "warning",
          entityType: "warehouse",
          entityId: String(warehouseId),
          scopeKey: "aging_source",
          dedupeKey: dedupe(
            warehouseId,
            "UNKNOWN_SOURCE_STOCK_HIGH",
            "warehouse",
            String(warehouseId),
            "aging_source",
          ),
          title: "High unknown-source aging stock",
          message: `${unknown}/${total} units lack reliable source`,
          currentMetric: unknown / total,
          thresholdMetric: 0.25,
          metricUnit: "ratio",
          evidence: { unknown, total },
        },
        "UNKNOWN_SOURCE_STOCK_HIGH",
      );
    }
  }

  inventorySnapshotRevision(warehouseId: number): string {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(SUM(pl.quantity),0) AS q,
                COALESCE(SUM(pl.revision),0) AS r
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ?`,
      )
      .get(warehouseId) as { c: number; q: number; r: number };
    return `${row.c}:${row.q}:${row.r}`;
  }
}
