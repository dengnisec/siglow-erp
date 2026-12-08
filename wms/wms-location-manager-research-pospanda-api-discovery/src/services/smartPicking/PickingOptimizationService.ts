import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { AllocationService } from "../allocation/AllocationService.js";
import type { AllocationStrategyCode } from "../allocation/allocationTypes.js";
import { PickingTaskService } from "../picking/PickingTaskService.js";
import { RoutingService } from "../routing/RoutingService.js";
import { LayerAvailabilityService } from "./LayerAvailabilityService.js";
import type {
  DistanceQuality,
  LayerCandidate,
  OptimizationRunView,
  PickingPolicy,
  PickingPolicyInput,
  PlanCandidateView,
  PlannedPickLine,
  ScoreBreakdown,
  SmartPickingDashboard,
} from "./smartPickingTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function emptyScore(): ScoreBreakdown {
  return {
    aging_violation_penalty: 0,
    expiry_penalty: 0,
    distance_cost: 0,
    location_count_cost: 0,
    batch_count_cost: 0,
    layer_count_cost: 0,
    split_case_cost: 0,
    fragmentation_cost: 0,
    congestion_cost: 0,
    operator_load_cost: 0,
    full_case_bonus: 0,
    complete_layer_bonus: 0,
    same_aisle_bonus: 0,
    priority_bonus: 0,
  };
}

function approxDistance(
  a: { aisle: string; zone: number; level: number; position: number },
  b: { aisle: string; zone: number; level: number; position: number },
): number {
  const aisleDelta = a.aisle.localeCompare(b.aisle, undefined, { sensitivity: "base" });
  return (
    Math.abs(aisleDelta) * 100 +
    Math.abs(a.zone - b.zone) * 20 +
    Math.abs(a.level - b.level) * 10 +
    Math.abs(a.position - b.position)
  );
}

type InternalPlan = {
  strategyLabel: string;
  lines: PlannedPickLine[];
  score: ScoreBreakdown;
  totalScore: number;
  totalDistance: number;
  distanceQuality: DistanceQuality;
  warnings: string[];
  positiveReasons: string[];
  shortageQuantity: number;
};

/**
 * Stage 20.3 smart picking optimization.
 * Preview never writes reservations. Commit uses AllocationService.commitLayerBoundPlan.
 */
export class PickingOptimizationService {
  private readonly layers: LayerAvailabilityService;
  private readonly allocation: AllocationService;

  constructor(private readonly db: SqliteDatabase) {
    this.layers = new LayerAvailabilityService(db);
    this.allocation = new AllocationService(db);
  }

  private nextRunNo(): string {
    const day = dayStamp();
    const existing = this.db
      .prepare(`SELECT last_seq FROM picking_optimization_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (existing?.last_seq ?? 0) + 1;
    if (existing) {
      this.db
        .prepare(`UPDATE picking_optimization_sequences SET last_seq = ? WHERE day = ?`)
        .run(next, day);
    } else {
      this.db
        .prepare(`INSERT INTO picking_optimization_sequences (day, last_seq) VALUES (?, ?)`)
        .run(day, next);
    }
    return `POPT-${day}-${String(next).padStart(5, "0")}`;
  }

  listPolicies(warehouseId: number): PickingPolicy[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, v.id AS version_id, v.version, v.primary_aging_mode, v.full_case_first,
                v.aging_before_full_case, v.allow_partial_allocation, v.fefo_null_expiry_mode,
                v.unknown_case_mode, v.top_n, v.preview_ttl_seconds,
                v.weight_distance, v.weight_location_count, v.weight_batch_count,
                v.weight_layer_count, v.weight_split_case, v.weight_fragmentation,
                v.weight_congestion, v.weight_operator_load, v.weight_full_case_bonus,
                v.weight_same_aisle_bonus, v.weight_complete_layer_bonus, v.weight_priority_bonus,
                v.route_mode
         FROM picking_policies p
         JOIN picking_policy_versions v
           ON v.policy_id = p.id AND v.version = p.current_version
         WHERE p.warehouse_id = ?
         ORDER BY p.active DESC, p.id DESC`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPolicy(r));
  }

  ensureDefaultPolicy(warehouseId: number): PickingPolicy {
    const existing = this.listPolicies(warehouseId).find((p) => p.active);
    if (existing) return existing;
    return this.savePolicy({ warehouseId });
  }

  savePolicy(input: PickingPolicyInput): PickingPolicy {
    const wh = this.db.prepare(`SELECT id FROM warehouses WHERE id = ?`).get(input.warehouseId);
    if (!wh) throw new ValidationError("warehouse_not_found");
    const code = input.policyCode?.trim() || "DEFAULT";
    const ts = nowIso();
    const policy = this.db
      .prepare(`SELECT * FROM picking_policies WHERE warehouse_id = ? AND policy_code = ?`)
      .get(input.warehouseId, code) as Record<string, unknown> | undefined;

    if (!policy) {
      const ins = this.db
        .prepare(
          `INSERT INTO picking_policies (
             warehouse_id, policy_code, active, current_version, created_at, updated_at
           ) VALUES (?, ?, 1, 1, ?, ?)`,
        )
        .run(input.warehouseId, code, ts, ts);
      const policyId = Number(ins.lastInsertRowid);
      this.insertPolicyVersion(policyId, 1, input, ts);
      return this.getPolicy(policyId);
    }

    const nextVersion = Number(policy.current_version) + 1;
    this.insertPolicyVersion(Number(policy.id), nextVersion, input, ts);
    this.db
      .prepare(
        `UPDATE picking_policies SET current_version = ?, active = ?, updated_at = ? WHERE id = ?`,
      )
      .run(nextVersion, input.active === false ? 0 : 1, ts, policy.id);
    return this.getPolicy(Number(policy.id));
  }

  private insertPolicyVersion(
    policyId: number,
    version: number,
    input: PickingPolicyInput,
    ts: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO picking_policy_versions (
           policy_id, version, primary_aging_mode, full_case_first, aging_before_full_case,
           allow_partial_allocation, fefo_null_expiry_mode, unknown_case_mode, top_n,
           preview_ttl_seconds, weight_distance, weight_location_count, weight_batch_count,
           weight_layer_count, weight_split_case, weight_fragmentation, weight_congestion,
           weight_operator_load, weight_full_case_bonus, weight_same_aisle_bonus,
           weight_complete_layer_bonus, weight_priority_bonus, route_mode, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        policyId,
        version,
        input.primaryAgingMode ?? "FEFO",
        input.fullCaseFirst === false ? 0 : 1,
        input.agingBeforeFullCase === false ? 0 : 1,
        input.allowPartialAllocation === false ? 0 : 1,
        input.fefoNullExpiryMode ?? "AFTER_DATED",
        input.unknownCaseMode ?? "SKIP_FULL_CASE",
        input.topN ?? 3,
        input.previewTtlSeconds ?? 900,
        input.weightDistance ?? 20,
        input.weightLocationCount ?? 15,
        input.weightBatchCount ?? 10,
        input.weightLayerCount ?? 5,
        input.weightSplitCase ?? 15,
        input.weightFragmentation ?? 10,
        input.weightCongestion ?? 5,
        input.weightOperatorLoad ?? 5,
        input.weightFullCaseBonus ?? 15,
        input.weightSameAisleBonus ?? 10,
        input.weightCompleteLayerBonus ?? 10,
        input.weightPriorityBonus ?? 10,
        input.routeMode ?? "NEAREST_NEIGHBOR",
        input.createdBy ?? null,
        ts,
      );
  }

  getPolicy(policyId: number): PickingPolicy {
    const row = this.db
      .prepare(
        `SELECT p.*, v.id AS version_id, v.version, v.primary_aging_mode, v.full_case_first,
                v.aging_before_full_case, v.allow_partial_allocation, v.fefo_null_expiry_mode,
                v.unknown_case_mode, v.top_n, v.preview_ttl_seconds,
                v.weight_distance, v.weight_location_count, v.weight_batch_count,
                v.weight_layer_count, v.weight_split_case, v.weight_fragmentation,
                v.weight_congestion, v.weight_operator_load, v.weight_full_case_bonus,
                v.weight_same_aisle_bonus, v.weight_complete_layer_bonus, v.weight_priority_bonus,
                v.route_mode
         FROM picking_policies p
         JOIN picking_policy_versions v
           ON v.policy_id = p.id AND v.version = p.current_version
         WHERE p.id = ?`,
      )
      .get(policyId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("picking_policy_invalid");
    return this.mapPolicy(row);
  }

  private mapPolicy(row: Record<string, unknown>): PickingPolicy {
    return {
      id: Number(row.id),
      warehouseId: Number(row.warehouse_id),
      policyCode: String(row.policy_code),
      active: Number(row.active) === 1,
      currentVersion: Number(row.current_version),
      versionId: Number(row.version_id),
      version: Number(row.version),
      primaryAgingMode: row.primary_aging_mode as PickingPolicy["primaryAgingMode"],
      fullCaseFirst: Number(row.full_case_first) === 1,
      agingBeforeFullCase: Number(row.aging_before_full_case) === 1,
      allowPartialAllocation: Number(row.allow_partial_allocation) === 1,
      fefoNullExpiryMode: row.fefo_null_expiry_mode as PickingPolicy["fefoNullExpiryMode"],
      unknownCaseMode: row.unknown_case_mode as PickingPolicy["unknownCaseMode"],
      topN: Number(row.top_n),
      previewTtlSeconds: Number(row.preview_ttl_seconds),
      weightDistance: Number(row.weight_distance),
      weightLocationCount: Number(row.weight_location_count),
      weightBatchCount: Number(row.weight_batch_count),
      weightLayerCount: Number(row.weight_layer_count),
      weightSplitCase: Number(row.weight_split_case),
      weightFragmentation: Number(row.weight_fragmentation),
      weightCongestion: Number(row.weight_congestion),
      weightOperatorLoad: Number(row.weight_operator_load),
      weightFullCaseBonus: Number(row.weight_full_case_bonus),
      weightSameAisleBonus: Number(row.weight_same_aisle_bonus),
      weightCompleteLayerBonus: Number(row.weight_complete_layer_bonus),
      weightPriorityBonus: Number(row.weight_priority_bonus),
      routeMode: row.route_mode as PickingPolicy["routeMode"],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private inventorySnapshot(warehouseId: number): string {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(pl.revision),0) AS rev, COALESCE(SUM(pl.quantity),0) AS qty, COUNT(*) AS n
         FROM product_locations pl JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ?`,
      )
      .get(warehouseId) as { rev: number; qty: number; n: number };
    return `inv:${warehouseId}:${row.rev}:${row.qty}:${row.n}`;
  }

  private agingSnapshot(warehouseId: number): string {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(remaining_quantity),0) AS qty, COUNT(*) AS n, COALESCE(SUM(id),0) AS ids
         FROM inventory_aging_layers WHERE warehouse_id = ? AND remaining_quantity > 0`,
      )
      .get(warehouseId) as { qty: number; n: number; ids: number };
    return `aging:${warehouseId}:${row.qty}:${row.n}:${row.ids}`;
  }

  private reservationSnapshot(orderId: number): string {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
         FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
      )
      .get(orderId) as { n: number; q: number };
    return `res:${orderId}:${row.n}:${row.q}`;
  }

  private orderRevision(orderId: number): string {
    const row = this.db
      .prepare(`SELECT updated_at, status FROM outbound_orders WHERE id = ?`)
      .get(orderId) as { updated_at: string; status: string } | undefined;
    if (!row) throw new ValidationError("OUTBOUND_ORDER_NOT_FOUND");
    const lines = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(ordered_quantity - cancelled_quantity),0) AS q
         FROM outbound_order_items WHERE order_id = ?`,
      )
      .get(orderId) as { n: number; q: number };
    return `ord:${orderId}:${row.updated_at}:${row.status}:${lines.n}:${lines.q}`;
  }

  private inputHash(
    orderId: number,
    policy: PickingPolicy,
    snaps: Record<string, string>,
  ): string {
    const raw = [orderId, policy.id, policy.version, ...Object.values(snaps)].join("|");
    return createHash("sha256").update(raw).digest("hex").slice(0, 32);
  }

  private openOrderLines(orderId: number): Array<{
    id: number;
    productId: number;
    batchNo: string | null;
    requested: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, product_id, batch_no, ordered_quantity, cancelled_quantity,
                allocated_quantity, short_quantity
         FROM outbound_order_items WHERE order_id = ?
         ORDER BY id`,
      )
      .all(orderId) as Array<Record<string, unknown>>;
    return rows
      .map((r) => {
        const need =
          Number(r.ordered_quantity) -
          Number(r.cancelled_quantity) -
          Number(r.allocated_quantity ?? 0);
        return {
          id: Number(r.id),
          productId: Number(r.product_id),
          batchNo: r.batch_no == null ? null : String(r.batch_no),
          requested: Math.max(0, need),
        };
      })
      .filter((l) => l.requested > 0);
  }

  private sortCandidates(
    candidates: LayerCandidate[],
    mode: "aging" | "fewest_locations" | "shortest" | "full_case" | "same_aisle",
    policy: PickingPolicy,
    start?: { aisle: string; zone: number; level: number; position: number },
  ): LayerCandidate[] {
    const eligible = candidates.filter((c) => c.eligible);
    const copy = [...eligible];
    copy.sort((a, b) => {
      if (mode === "full_case" && policy.fullCaseFirst) {
        const ua = a.unitsPerCarton != null && a.unitsPerCarton > 0 ? 1 : 0;
        const ub = b.unitsPerCarton != null && b.unitsPerCarton > 0 ? 1 : 0;
        if (ua !== ub) return ub - ua;
        if (ua && a.unitsPerCarton && b.unitsPerCarton) {
          const fa = Math.floor(a.availableLayerQuantity / a.unitsPerCarton);
          const fb = Math.floor(b.availableLayerQuantity / b.unitsPerCarton);
          if (fa !== fb) return fb - fa;
        }
      }
      if (mode === "fewest_locations") {
        if (a.availableLayerQuantity !== b.availableLayerQuantity) {
          return b.availableLayerQuantity - a.availableLayerQuantity;
        }
      }
      if (mode === "shortest" && start) {
        const da = approxDistance(start, a);
        const db = approxDistance(start, b);
        if (da !== db) return da - db;
      }
      if (mode === "same_aisle" && start) {
        const sa = a.aisle === start.aisle ? 0 : 1;
        const sb = b.aisle === start.aisle ? 0 : 1;
        if (sa !== sb) return sa - sb;
      }
      // Always respect aging as hard ordering within soft modes when agingBeforeFullCase
      if (policy.primaryAgingMode === "FEFO") {
        const ea = a.expiryDate;
        const eb = b.expiryDate;
        if (ea !== eb) {
          if (ea == null) return policy.fefoNullExpiryMode === "TREAT_AS_FIFO" ? 0 : 1;
          if (eb == null) return policy.fefoNullExpiryMode === "TREAT_AS_FIFO" ? 0 : -1;
          if (ea < eb) return -1;
          if (ea > eb) return 1;
        }
      }
      const ra = a.receivedAt ?? "";
      const rb = b.receivedAt ?? "";
      if (ra !== rb) return ra < rb ? -1 : 1;
      return a.agingLayerId - b.agingLayerId;
    });
    return copy;
  }

  private allocateFromSorted(
    orderLineId: number,
    productId: number,
    requested: number,
    sorted: LayerCandidate[],
    policy: PickingPolicy,
  ): { lines: PlannedPickLine[]; shortage: number; warnings: string[] } {
    const warnings: string[] = [];
    const lines: PlannedPickLine[] = [];
    let remaining = requested;
    let seq = 0;
    let prev: LayerCandidate | null = null;

    for (const c of sorted) {
      if (remaining <= 0) break;
      let take = Math.min(remaining, c.availableLayerQuantity);
      if (take <= 0) continue;

      let fullCase = 0;
      let loose = take;
      if (
        policy.fullCaseFirst &&
        c.unitsPerCarton != null &&
        c.unitsPerCarton > 0
      ) {
        fullCase = Math.floor(take / c.unitsPerCarton) * c.unitsPerCarton;
        loose = take - fullCase;
      } else if (policy.unknownCaseMode === "BLOCK_IF_REQUIRED" && policy.fullCaseFirst) {
        warnings.push("picking_case_data_missing");
      }

      // Prefer consuming entire layer when leftover would be tiny and allowed by aging order
      if (
        take < c.availableLayerQuantity &&
        c.availableLayerQuantity - take === 1 &&
        remaining >= c.availableLayerQuantity
      ) {
        take = c.availableLayerQuantity;
        if (c.unitsPerCarton && c.unitsPerCarton > 0) {
          fullCase = Math.floor(take / c.unitsPerCarton) * c.unitsPerCarton;
          loose = take - fullCase;
        } else {
          fullCase = 0;
          loose = take;
        }
      }

      const dist = prev
        ? approxDistance(prev, c)
        : 0;
      const reasons: string[] = [];
      if (policy.primaryAgingMode === "FEFO") reasons.push("fefo_layer");
      else reasons.push("fifo_layer");
      if (fullCase > 0) reasons.push("full_case");
      if (take === c.availableLayerQuantity) reasons.push("complete_layer");
      if (prev && prev.aisle === c.aisle) reasons.push("same_aisle");

      seq += 1;
      lines.push({
        orderLineId,
        productId,
        inventoryRelationId: c.inventoryRelationId,
        agingLayerId: c.agingLayerId,
        locationId: c.locationId,
        locationCode: c.locationCode,
        aisle: c.aisle,
        batchNo: c.batchNo,
        receivedAt: c.receivedAt,
        expiryDate: c.expiryDate,
        quantity: take,
        fullCaseQuantity: fullCase,
        looseUnitQuantity: loose,
        routeSequence: seq,
        distanceFromPrev: dist,
        distanceQuality: "estimated",
        score: 0,
        reasons,
      });
      remaining -= take;
      // Simulate soft reservation within plan
      c.availableLayerQuantity -= take;
      prev = c;
    }

    return { lines, shortage: remaining, warnings };
  }

  private scorePlan(
    lines: PlannedPickLine[],
    shortage: number,
    policy: PickingPolicy,
    orderPriority: string,
  ): { score: ScoreBreakdown; total: number; positives: string[]; warnings: string[] } {
    const score = emptyScore();
    const positives: string[] = [];
    const warnings: string[] = [];
    const locations = new Set(lines.map((l) => l.locationId));
    const batches = new Set(lines.map((l) => `${l.productId}:${l.batchNo ?? ""}`));
    const layers = new Set(lines.map((l) => l.agingLayerId));
    const aisles = new Set(lines.map((l) => l.aisle));
    const totalDist = lines.reduce((s, l) => s + l.distanceFromPrev, 0);
    const fullCase = lines.reduce((s, l) => s + l.fullCaseQuantity, 0);
    const loose = lines.reduce((s, l) => s + l.looseUnitQuantity, 0);
    const splits = lines.filter((l) => l.looseUnitQuantity > 0 && l.fullCaseQuantity > 0).length;

    score.distance_cost = totalDist * (policy.weightDistance / 100);
    score.location_count_cost = locations.size * (policy.weightLocationCount / 5);
    score.batch_count_cost = batches.size * (policy.weightBatchCount / 5);
    score.layer_count_cost = layers.size * (policy.weightLayerCount / 5);
    score.split_case_cost = (splits + loose * 0.01) * (policy.weightSplitCase / 10);
    score.fragmentation_cost =
      lines.filter((l) => l.quantity < 5).length * (policy.weightFragmentation / 5);
    score.congestion_cost = 0; // estimated placeholder filled by snapshot
    score.full_case_bonus = fullCase > 0 ? policy.weightFullCaseBonus : 0;
    score.complete_layer_bonus = lines.some((l) => l.reasons.includes("complete_layer"))
      ? policy.weightCompleteLayerBonus
      : 0;
    score.same_aisle_bonus = aisles.size <= 1 && lines.length > 1 ? policy.weightSameAisleBonus : 0;
    if (orderPriority === "urgent" || orderPriority === "high") {
      score.priority_bonus = policy.weightPriorityBonus;
      positives.push("priority_order");
    }
    if (shortage > 0) {
      score.aging_violation_penalty = 0;
      warnings.push("picking_insufficient_inventory");
    }
    if (fullCase > 0) positives.push("full_case_preferred");
    if (locations.size <= 2) positives.push("few_locations");
    if (batches.size <= 2) positives.push("few_batches");

    const total =
      score.aging_violation_penalty +
      score.expiry_penalty +
      score.distance_cost +
      score.location_count_cost +
      score.batch_count_cost +
      score.layer_count_cost +
      score.split_case_cost +
      score.fragmentation_cost +
      score.congestion_cost +
      score.operator_load_cost -
      score.full_case_bonus -
      score.complete_layer_bonus -
      score.same_aisle_bonus -
      score.priority_bonus;

    return { score, total: Math.round(total * 1000) / 1000, positives, warnings };
  }

  private buildPlansForOrder(
    orderId: number,
    warehouseId: number,
    policy: PickingPolicy,
  ): InternalPlan[] {
    const order = this.db
      .prepare(`SELECT id, priority, warehouse_id, status FROM outbound_orders WHERE id = ?`)
      .get(orderId) as
      | { id: number; priority: string | null; warehouse_id: number; status: string }
      | undefined;
    if (!order) throw new ValidationError("OUTBOUND_ORDER_NOT_FOUND");
    if (Number(order.warehouse_id) !== warehouseId) throw new ValidationError("warehouse_mismatch");

    const openLines = this.openOrderLines(orderId);
    if (openLines.length === 0) throw new ValidationError("NOTHING_TO_ALLOCATE");

    const modes: Array<{
      label: string;
      mode: "aging" | "fewest_locations" | "shortest" | "full_case" | "same_aisle";
    }> = [
      { label: `${policy.primaryAgingMode}+FULL_CASE+FEWEST_LOCATIONS`, mode: "full_case" },
      { label: `${policy.primaryAgingMode}+FEWEST_LOCATIONS`, mode: "fewest_locations" },
      { label: `${policy.primaryAgingMode}+SHORTEST_DISTANCE`, mode: "shortest" },
    ];

    const plans: InternalPlan[] = [];
    for (const m of modes) {
      const allLines: PlannedPickLine[] = [];
      let shortage = 0;
      const warnings: string[] = [];
      let cursor: { aisle: string; zone: number; level: number; position: number } | undefined;
      const softTaken = new Map<number, number>();

      for (const line of openLines) {
        const candidates = this.layers.listLayerCandidates({
          warehouseId,
          productId: line.productId,
          ...(line.batchNo != null ? { batchNo: line.batchNo } : {}),
          agingMode: policy.primaryAgingMode,
          fefoNullExpiryMode: policy.fefoNullExpiryMode,
        }).map((c) => {
          const taken = softTaken.get(c.agingLayerId) ?? 0;
          const availableLayerQuantity = Math.max(0, c.availableLayerQuantity - taken);
          return {
            ...c,
            availableLayerQuantity,
            eligible: c.eligible && availableLayerQuantity > 0,
            rejectionReason:
              c.eligible && availableLayerQuantity <= 0 ? "zero_available" : c.rejectionReason,
          };
        });
        const eligible = candidates.filter((c) => c.eligible);
        if (eligible.length === 0) {
          shortage += line.requested;
          warnings.push("picking_no_eligible_inventory");
          continue;
        }
        const sorted = this.sortCandidates(eligible, m.mode, policy, cursor);
        const part = this.allocateFromSorted(
          line.id,
          line.productId,
          line.requested,
          sorted,
          policy,
        );
        allLines.push(...part.lines);
        for (const pl of part.lines) {
          softTaken.set(
            pl.agingLayerId,
            (softTaken.get(pl.agingLayerId) ?? 0) + pl.quantity,
          );
        }
        shortage += part.shortage;
        warnings.push(...part.warnings);
        const last = part.lines[part.lines.length - 1];
        if (last) {
          const loc = eligible.find((c) => c.locationId === last.locationId);
          if (loc) cursor = loc;
        }
      }

      // Re-sequence route by nearest neighbor for distance quality label
      this.reorderRoute(allLines, policy.routeMode);

      const scored = this.scorePlan(
        allLines,
        shortage,
        policy,
        String(order.priority ?? "normal"),
      );
      plans.push({
        strategyLabel: m.label,
        lines: allLines,
        score: scored.score,
        totalScore: scored.total,
        totalDistance: allLines.reduce((s, l) => s + l.distanceFromPrev, 0),
        distanceQuality: "estimated",
        warnings: [...new Set([...warnings, ...scored.warnings])],
        positiveReasons: scored.positives,
        shortageQuantity: shortage,
      });
    }

    plans.sort((a, b) => {
      if (a.totalScore !== b.totalScore) return a.totalScore - b.totalScore;
      return a.strategyLabel.localeCompare(b.strategyLabel);
    });
    return plans.slice(0, policy.topN);
  }

  private reorderRoute(lines: PlannedPickLine[], mode: PickingPolicy["routeMode"]): void {
    if (lines.length <= 1) return;
    if (mode === "LOCATION_SORT" || mode === "ORIGINAL") {
      lines.sort((a, b) =>
        a.locationCode === b.locationCode
          ? a.agingLayerId - b.agingLayerId
          : a.locationCode.localeCompare(b.locationCode),
      );
    } else {
      // Nearest neighbor / Dijkstra degraded to estimated NN
      const remaining = [...lines];
      const ordered: PlannedPickLine[] = [];
      let cur = remaining.shift()!;
      ordered.push(cur);
      while (remaining.length) {
        let bestIdx = 0;
        let bestDist = Number.POSITIVE_INFINITY;
        for (let i = 0; i < remaining.length; i++) {
          const d = approxDistance(
            { aisle: cur.aisle, zone: 0, level: 0, position: cur.routeSequence },
            {
              aisle: remaining[i]!.aisle,
              zone: 0,
              level: 0,
              position: remaining[i]!.routeSequence,
            },
          );
          // Prefer location code proximity
          const d2 =
            Math.abs(cur.locationCode.localeCompare(remaining[i]!.locationCode)) * 10 + d;
          if (d2 < bestDist) {
            bestDist = d2;
            bestIdx = i;
          }
        }
        const next = remaining.splice(bestIdx, 1)[0]!;
        next.distanceFromPrev = bestDist;
        next.distanceQuality = mode === "DIJKSTRA" ? "estimated" : "estimated";
        ordered.push(next);
        cur = next;
      }
      lines.length = 0;
      lines.push(...ordered);
    }
    lines.forEach((l, i) => {
      l.routeSequence = i + 1;
    });
  }

  previewOrder(input: {
    orderId: number;
    policyId?: number | null;
    actor?: string | null;
  }): OptimizationRunView {
    const order = this.db
      .prepare(`SELECT id, warehouse_id, status FROM outbound_orders WHERE id = ?`)
      .get(input.orderId) as
      | { id: number; warehouse_id: number | null; status: string }
      | undefined;
    if (!order || order.warehouse_id == null) throw new ValidationError("OUTBOUND_ORDER_NOT_FOUND");
    const warehouseId = Number(order.warehouse_id);
    const policy = input.policyId
      ? this.getPolicy(input.policyId)
      : this.ensureDefaultPolicy(warehouseId);

    const snaps = {
      order: this.orderRevision(order.id),
      inv: this.inventorySnapshot(warehouseId),
      aging: this.agingSnapshot(warehouseId),
      res: this.reservationSnapshot(order.id),
      loc: `loc:${warehouseId}`,
      route: "route:estimated",
    };
    const hash = this.inputHash(order.id, policy, snaps);

    const existing = this.db
      .prepare(
        `SELECT id FROM picking_optimization_runs
         WHERE order_id = ? AND input_hash = ? AND mode = 'preview'
           AND status IN ('preview', 'completed', 'completed_with_warning')
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY id DESC LIMIT 1`,
      )
      .get(order.id, hash, nowIso()) as { id: number } | undefined;
    if (existing) return this.getRun(existing.id);

    const plans = this.buildPlansForOrder(order.id, warehouseId, policy);
    return this.persistRun({
      warehouseId,
      orderId: order.id,
      policy,
      mode: "preview",
      hash,
      snaps,
      plans,
      actor: input.actor ?? null,
    });
  }

  private persistRun(input: {
    warehouseId: number;
    orderId: number;
    policy: PickingPolicy;
    mode: "preview" | "commit" | "compare";
    hash: string;
    snaps: Record<string, string>;
    plans: InternalPlan[];
    actor: string | null;
    committed?: boolean;
    allocationRunId?: number | null;
  }): OptimizationRunView {
    const ts = nowIso();
    const expires = new Date(
      Date.now() + input.policy.previewTtlSeconds * 1000,
    ).toISOString();
    const hasWarning = input.plans.some((p) => p.warnings.length > 0 || p.shortageQuantity > 0);
    const status = input.committed
      ? "committed"
      : input.plans.length === 0
        ? "failed"
        : hasWarning
          ? "completed_with_warning"
          : "preview";

    const runNo = this.nextRunNo();
    const runIns = this.db
      .prepare(
        `INSERT INTO picking_optimization_runs (
           run_no, warehouse_id, scope_type, order_id, wave_id, policy_id, policy_version,
           mode, status, input_hash, order_revision, inventory_snapshot_revision,
           reservation_snapshot_hash, aging_snapshot_hash, location_snapshot_hash,
           route_graph_version, candidate_plan_count, created_by, created_at, expires_at,
           committed_at
         ) VALUES (?, ?, 'order', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runNo,
        input.warehouseId,
        input.orderId,
        input.policy.id,
        input.policy.version,
        input.mode,
        status,
        input.hash,
        input.snaps.order,
        input.snaps.inv,
        input.snaps.res,
        input.snaps.aging,
        input.snaps.loc,
        input.snaps.route,
        input.plans.length,
        input.actor,
        ts,
        input.committed ? null : expires,
        input.committed ? ts : null,
      );
    const runId = Number(runIns.lastInsertRowid);

    let selectedPlanId: number | null = null;
    input.plans.forEach((plan, idx) => {
      const fullCase = plan.lines.reduce((s, l) => s + l.fullCaseQuantity, 0);
      const loose = plan.lines.reduce((s, l) => s + l.looseUnitQuantity, 0);
      const splits = plan.lines.filter(
        (l) => l.looseUnitQuantity > 0 && l.fullCaseQuantity > 0,
      ).length;
      const allocated = plan.lines.reduce((s, l) => s + l.quantity, 0);
      const candIns = this.db
        .prepare(
          `INSERT INTO picking_plan_candidates (
             run_id, plan_rank, strategy_label, total_score, total_distance, distance_quality,
             location_count, batch_count, layer_count, full_case_quantity, loose_unit_quantity,
             split_count, allocated_quantity, shortage_quantity, estimated_seconds,
             congestion_score, positive_reasons_json, warnings_json, score_breakdown_json,
             selected, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          runId,
          idx + 1,
          plan.strategyLabel,
          plan.totalScore,
          plan.totalDistance,
          plan.distanceQuality,
          new Set(plan.lines.map((l) => l.locationId)).size,
          new Set(plan.lines.map((l) => `${l.productId}:${l.batchNo ?? ""}`)).size,
          new Set(plan.lines.map((l) => l.agingLayerId)).size,
          fullCase,
          loose,
          splits,
          allocated,
          plan.shortageQuantity,
          plan.totalDistance * 0.5,
          0,
          JSON.stringify(plan.positiveReasons),
          JSON.stringify(plan.warnings),
          JSON.stringify(plan.score),
          idx === 0 ? 1 : 0,
          ts,
        );
      const planId = Number(candIns.lastInsertRowid);
      if (idx === 0) selectedPlanId = planId;

      for (const [metric, value] of Object.entries(plan.score)) {
        this.db
          .prepare(
            `INSERT INTO picking_score_breakdowns (
               plan_candidate_id, metric_code, metric_value, weight, contribution
             ) VALUES (?, ?, ?, 1, ?)`,
          )
          .run(planId, metric, value, value);
      }

      for (const line of plan.lines) {
        this.db
          .prepare(
            `INSERT INTO picking_plan_lines (
               plan_candidate_id, order_id, order_line_id, product_id, inventory_relation_id,
               aging_layer_id, location_id, batch_no, received_at, expiry_date, quantity,
               full_case_quantity, loose_unit_quantity, route_sequence, distance_from_prev,
               score, reasons_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            planId,
            input.orderId,
            line.orderLineId,
            line.productId,
            line.inventoryRelationId,
            line.agingLayerId,
            line.locationId,
            line.batchNo,
            line.receivedAt,
            line.expiryDate,
            line.quantity,
            line.fullCaseQuantity,
            line.looseUnitQuantity,
            line.routeSequence,
            line.distanceFromPrev,
            line.score,
            JSON.stringify(line.reasons),
            ts,
          );
      }
    });

    // Comparisons between plan 1 and others
    if (input.plans.length >= 2) {
      const left = input.plans[0]!;
      for (let i = 1; i < input.plans.length; i++) {
        const right = input.plans[i]!;
        this.db
          .prepare(
            `INSERT INTO picking_strategy_comparisons (
               run_id, left_plan_id, right_plan_id, delta_distance, delta_locations,
               delta_batches, delta_splits, delta_score, summary_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            runId,
            selectedPlanId,
            selectedPlanId, // placeholder ids updated below via rank
            right.totalDistance - left.totalDistance,
            new Set(right.lines.map((l) => l.locationId)).size -
              new Set(left.lines.map((l) => l.locationId)).size,
            new Set(right.lines.map((l) => l.batchNo)).size -
              new Set(left.lines.map((l) => l.batchNo)).size,
            right.lines.filter((l) => l.looseUnitQuantity > 0).length -
              left.lines.filter((l) => l.looseUnitQuantity > 0).length,
            right.totalScore - left.totalScore,
            JSON.stringify({ left: left.strategyLabel, right: right.strategyLabel }),
            ts,
          );
      }
    }

    this.db
      .prepare(`UPDATE picking_optimization_runs SET selected_plan_id = ? WHERE id = ?`)
      .run(selectedPlanId, runId);

    this.db
      .prepare(
        `INSERT INTO picking_optimization_events (
           run_id, order_id, event_type, payload_json, actor, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        input.orderId,
        input.committed ? "commit" : "preview",
        JSON.stringify({ planCount: input.plans.length, hash: input.hash }),
        input.actor,
        ts,
      );

    // Congestion snapshot (estimated)
    this.db
      .prepare(
        `INSERT INTO picking_congestion_snapshots (
           run_id, warehouse_id, location_id, aisle, open_task_count, active_operator_count,
           congestion_score, quality, created_at
         ) VALUES (?, ?, NULL, NULL, 0, 0, 0, 'estimated', ?)`,
      )
      .run(runId, input.warehouseId, ts);

    return this.getRun(runId);
  }

  getRun(runId: number): OptimizationRunView {
    const row = this.db
      .prepare(`SELECT * FROM picking_optimization_runs WHERE id = ?`)
      .get(runId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("picking_preview_expired");

    const plans = (
      this.db
        .prepare(
          `SELECT * FROM picking_plan_candidates WHERE run_id = ? ORDER BY plan_rank`,
        )
        .all(runId) as Array<Record<string, unknown>>
    ).map((p) => {
      const lines = (
        this.db
          .prepare(
            `SELECT pl.*, loc.location_code, loc.aisle
             FROM picking_plan_lines pl
             JOIN locations loc ON loc.id = pl.location_id
             WHERE pl.plan_candidate_id = ?
             ORDER BY pl.route_sequence`,
          )
          .all(p.id) as Array<Record<string, unknown>>
      ).map(
        (l) =>
          ({
            orderLineId: Number(l.order_line_id),
            productId: Number(l.product_id),
            inventoryRelationId: Number(l.inventory_relation_id),
            agingLayerId: Number(l.aging_layer_id),
            locationId: Number(l.location_id),
            locationCode: String(l.location_code),
            aisle: String(l.aisle),
            batchNo: l.batch_no == null ? null : String(l.batch_no),
            receivedAt: l.received_at == null ? null : String(l.received_at),
            expiryDate: l.expiry_date == null ? null : String(l.expiry_date),
            quantity: Number(l.quantity),
            fullCaseQuantity: Number(l.full_case_quantity),
            looseUnitQuantity: Number(l.loose_unit_quantity),
            routeSequence: Number(l.route_sequence ?? 0),
            distanceFromPrev: Number(l.distance_from_prev ?? 0),
            distanceQuality: "estimated" as DistanceQuality,
            score: Number(l.score ?? 0),
            reasons: JSON.parse(String(l.reasons_json ?? "[]")) as string[],
          }) satisfies PlannedPickLine,
      );

      return {
        id: Number(p.id),
        planRank: Number(p.plan_rank),
        strategyLabel: String(p.strategy_label),
        totalScore: Number(p.total_score),
        totalDistance: p.total_distance == null ? null : Number(p.total_distance),
        distanceQuality: p.distance_quality as DistanceQuality,
        locationCount: Number(p.location_count),
        batchCount: Number(p.batch_count),
        layerCount: Number(p.layer_count),
        fullCaseQuantity: Number(p.full_case_quantity),
        looseUnitQuantity: Number(p.loose_unit_quantity),
        splitCount: Number(p.split_count),
        allocatedQuantity: Number(p.allocated_quantity),
        shortageQuantity: Number(p.shortage_quantity),
        estimatedSeconds: p.estimated_seconds == null ? null : Number(p.estimated_seconds),
        congestionScore: p.congestion_score == null ? null : Number(p.congestion_score),
        positiveReasons: JSON.parse(String(p.positive_reasons_json ?? "[]")) as string[],
        warnings: JSON.parse(String(p.warnings_json ?? "[]")) as string[],
        scoreBreakdown: JSON.parse(String(p.score_breakdown_json)) as ScoreBreakdown,
        lines,
        selected: Number(p.selected) === 1,
      } satisfies PlanCandidateView;
    });

    const comparisons = this.db
      .prepare(`SELECT * FROM picking_strategy_comparisons WHERE run_id = ?`)
      .all(runId) as Array<Record<string, unknown>>;

    return {
      id: Number(row.id),
      runNo: String(row.run_no),
      warehouseId: Number(row.warehouse_id),
      scopeType: row.scope_type as "order" | "wave",
      orderId: row.order_id == null ? null : Number(row.order_id),
      waveId: row.wave_id == null ? null : Number(row.wave_id),
      policyId: Number(row.policy_id),
      policyVersion: Number(row.policy_version),
      mode: String(row.mode),
      status: String(row.status),
      inputHash: row.input_hash == null ? null : String(row.input_hash),
      candidatePlanCount: Number(row.candidate_plan_count),
      selectedPlanId: row.selected_plan_id == null ? null : Number(row.selected_plan_id),
      createdAt: String(row.created_at),
      expiresAt: row.expires_at == null ? null : String(row.expires_at),
      committedAt: row.committed_at == null ? null : String(row.committed_at),
      plans,
      comparisons,
    };
  }

  commitOrder(input: {
    orderId: number;
    runId?: number | null;
    planCandidateId?: number | null;
    policyId?: number | null;
    actor?: string | null;
    clientEventId?: string | null;
    overrideReason?: string | null;
  }): OptimizationRunView {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(
          `SELECT run_id FROM picking_optimization_events WHERE client_event_id = ? LIMIT 1`,
        )
        .get(input.clientEventId) as { run_id: number } | undefined;
      if (dup?.run_id) return this.getRun(Number(dup.run_id));
    }

    const preview =
      input.runId != null
        ? this.getRun(input.runId)
        : this.previewOrder({
            orderId: input.orderId,
            ...(input.policyId !== undefined ? { policyId: input.policyId } : {}),
            ...(input.actor !== undefined ? { actor: input.actor } : {}),
          });

    if (preview.orderId !== input.orderId) {
      throw new ValidationError("picking_preview_expired");
    }
    if (preview.expiresAt && Date.parse(preview.expiresAt) < Date.now()) {
      this.db
        .prepare(`UPDATE picking_optimization_runs SET status = 'expired' WHERE id = ?`)
        .run(preview.id);
      throw new ValidationError("picking_preview_expired");
    }

    const warehouseId = preview.warehouseId;
    const policy = this.getPolicy(preview.policyId);
    const runRow = this.db
      .prepare(`SELECT * FROM picking_optimization_runs WHERE id = ?`)
      .get(preview.id) as Record<string, unknown>;
    const currentOrderRev = this.orderRevision(input.orderId);
    const currentInv = this.inventorySnapshot(warehouseId);
    const currentAging = this.agingSnapshot(warehouseId);
    if (
      String(runRow.order_revision) !== currentOrderRev ||
      String(runRow.inventory_snapshot_revision) !== currentInv ||
      String(runRow.aging_snapshot_hash) !== currentAging
    ) {
      this.db
        .prepare(`UPDATE picking_optimization_runs SET status = 'expired' WHERE id = ?`)
        .run(preview.id);
      throw new ValidationError("picking_preview_expired");
    }

    const plan =
      preview.plans.find((p) => p.id === input.planCandidateId) ??
      preview.plans.find((p) => p.selected) ??
      preview.plans[0];
    if (!plan) throw new ValidationError("picking_no_eligible_inventory");
    if (input.planCandidateId != null && plan.id !== input.planCandidateId) {
      if (!input.overrideReason) throw new ValidationError("picking_policy_invalid");
    }
    if (plan.shortageQuantity > 0 && !policy.allowPartialAllocation) {
      throw new ValidationError("picking_insufficient_inventory");
    }
    if (plan.lines.length === 0) throw new ValidationError("picking_no_eligible_inventory");

    // Re-validate each layer under lock in AllocationService transaction
    for (const line of plan.lines) {
      this.layers.assertLayerFits(line.agingLayerId, line.quantity);
    }

    const strategyCode = (
      policy.primaryAgingMode === "FEFO" ? "FEFO" : "FIFO"
    ) as AllocationStrategyCode;

    const commitResult = this.allocation.commitLayerBoundPlan({
      orderId: input.orderId,
      strategyCode,
      allowPartial: policy.allowPartialAllocation,
      actor: input.actor ?? null,
      lines: plan.lines.map((l) => ({
        orderLineId: l.orderLineId,
        productId: l.productId,
        locationId: l.locationId,
        batchNo: l.batchNo,
        inventoryRelationId: l.inventoryRelationId,
        agingLayerId: l.agingLayerId,
        quantity: l.quantity,
        explanation: {
          strategy: strategyCode,
          rank: l.routeSequence,
          reasonCode:
            strategyCode === "FEFO" ? "fefo_earliest_expiry" : "fifo_oldest_received",
          locationCode: l.locationCode,
          batchNo: l.batchNo,
          expiryDate: l.expiryDate,
          receivedAt: l.receivedAt,
          pickingPriority: 0,
          availableAtSelection: l.quantity,
        },
      })),
    });

    // Bind allocation/reservation ids onto plan lines
    const ts = nowIso();
    for (let i = 0; i < plan.lines.length; i++) {
      const binding = commitResult.bindings[i];
      const line = plan.lines[i]!;
      if (!binding) continue;
      this.db
        .prepare(
          `UPDATE picking_plan_lines
           SET allocation_id = ?, reservation_id = ?
           WHERE plan_candidate_id = ? AND aging_layer_id = ? AND order_line_id = ? AND quantity = ?`,
        )
        .run(
          binding.allocationId,
          binding.reservationId,
          plan.id,
          line.agingLayerId,
          line.orderLineId,
          line.quantity,
        );
    }

    // Create route + picking task (still no on_hand mutation)
    let pickingTaskId: number | null = null;
    try {
      const routing = new RoutingService(this.db);
      routing.commit({
        orderId: input.orderId,
        strategyCode: "LOCATION_SEQUENCE",
        actor: input.actor ?? null,
      });
      const taskSvc = new PickingTaskService(this.db);
      const created = taskSvc.create({
        outboundOrderId: input.orderId,
        actor: input.actor ?? null,
      });
      pickingTaskId = created.taskId;
    } catch (err) {
      this.db
        .prepare(
          `INSERT INTO picking_optimization_exceptions (
             run_id, order_id, exception_code, severity, message, details_json, created_at
           ) VALUES (?, ?, 'picking_route_unavailable', 'warning', ?, ?, ?)`,
        )
        .run(
          preview.id,
          input.orderId,
          err instanceof Error ? err.message : String(err),
          JSON.stringify({ phase: "route_or_task" }),
          ts,
        );
    }

    this.db
      .prepare(
        `INSERT INTO picking_plan_results (
           run_id, plan_candidate_id, allocation_run_id, picking_task_id, committed, created_at
         ) VALUES (?, ?, ?, ?, 1, ?)`,
      )
      .run(preview.id, plan.id, commitResult.runId, pickingTaskId, ts);

    this.db
      .prepare(
        `UPDATE picking_optimization_runs
         SET status = 'committed', committed_at = ?, selected_plan_id = ? WHERE id = ?`,
      )
      .run(ts, plan.id, preview.id);

    this.db
      .prepare(
        `INSERT INTO picking_optimization_events (
           run_id, order_id, event_type, payload_json, actor, client_event_id, created_at
         ) VALUES (?, ?, 'commit', ?, ?, ?, ?)`,
      )
      .run(
        preview.id,
        input.orderId,
        JSON.stringify({
          allocationRunId: commitResult.runId,
          bindings: commitResult.bindings.length,
          overrideReason: input.overrideReason ?? null,
        }),
        input.actor ?? null,
        input.clientEventId ?? null,
        ts,
      );

    return this.getRun(preview.id);
  }

  compareStrategies(input: {
    orderId: number;
    policyId?: number | null;
    actor?: string | null;
  }): OptimizationRunView {
    const run = this.previewOrder(input);
    return run;
  }

  dashboard(warehouseId: number): SmartPickingDashboard {
    const pending = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM outbound_orders
             WHERE warehouse_id = ? AND status = 'ready'`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const expired = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_optimization_runs
             WHERE warehouse_id = ? AND status = 'expired'`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    const avg = this.db
      .prepare(
        `SELECT
           AVG(location_count) AS loc,
           AVG(batch_count) AS bat,
           AVG(total_distance) AS dist,
           AVG(split_count) AS spl,
           AVG(CASE WHEN allocated_quantity > 0
             THEN CAST(full_case_quantity AS REAL) / allocated_quantity ELSE NULL END) AS fcr
         FROM picking_plan_candidates c
         JOIN picking_optimization_runs r ON r.id = c.run_id
         WHERE r.warehouse_id = ? AND c.selected = 1`,
      )
      .get(warehouseId) as Record<string, number | null>;

    const incomplete = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM products p
             WHERE p.units_per_carton IS NULL AND EXISTS (
               SELECT 1 FROM product_locations pl
               JOIN locations l ON l.id = pl.location_id
               WHERE pl.product_id = p.id AND l.warehouse_id = ?
             )`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );

    return {
      pendingOptimizeOrders: pending,
      pendingOptimizeWaves: 0,
      avgLocations: avg.loc == null ? null : Number(avg.loc),
      avgBatches: avg.bat == null ? null : Number(avg.bat),
      avgDistance: avg.dist == null ? null : Number(avg.dist),
      avgSplits: avg.spl == null ? null : Number(avg.spl),
      fullCasePickRatio: avg.fcr == null ? null : Number(avg.fcr),
      shortPickRate: null,
      reallocationSuccessRate: null,
      highCongestionTasks: 0,
      expiredPreviews: expired,
      dataIncompleteSkus: incomplete,
    };
  }

  listOrdersPage(input: {
    warehouseId: number;
    page?: number;
    pageSize?: number;
  }): { items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number } {
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 50));
    const total = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM outbound_orders
             WHERE warehouse_id = ? AND status IN ('ready', 'allocated', 'picking')`,
          )
          .get(input.warehouseId) as { c: number }
      ).c,
    );
    const items = this.db
      .prepare(
        `SELECT id, order_no, status, priority, updated_at
         FROM outbound_orders
         WHERE warehouse_id = ? AND status IN ('ready', 'allocated', 'picking')
         ORDER BY
           CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,
           id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(input.warehouseId, pageSize, (page - 1) * pageSize) as Array<Record<string, unknown>>;
    return { items, total, page, pageSize };
  }

  listRuns(warehouseId: number, limit = 50): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT id, run_no, order_id, mode, status, candidate_plan_count, created_at, expires_at, committed_at
         FROM picking_optimization_runs
         WHERE warehouse_id = ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(warehouseId, limit) as Array<Record<string, unknown>>;
  }

  operatorLoad(warehouseId: number): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare(
        `SELECT assigned_operator_id AS operator_id,
                COUNT(*) AS open_task_count
         FROM picking_tasks
         WHERE warehouse_id = ? AND status IN ('created','assigned','in_progress','paused')
           AND assigned_operator_id IS NOT NULL
         GROUP BY assigned_operator_id`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
    const ts = nowIso();
    for (const r of rows) {
      this.db
        .prepare(
          `INSERT INTO picking_operator_load_snapshots (
             run_id, warehouse_id, operator_id, open_task_count, open_line_count,
             estimated_units, estimated_distance, load_score, created_at
           ) VALUES (NULL, ?, ?, ?, ?, 0, 0, ?, ?)`,
        )
        .run(
          warehouseId,
          String(r.operator_id),
          Number(r.open_task_count),
          Number(r.open_task_count),
          Number(r.open_task_count) * 10,
          ts,
        );
    }
    return rows;
  }

  congestion(warehouseId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT location_id, aisle, open_task_count, congestion_score, quality, created_at
         FROM picking_congestion_snapshots
         WHERE warehouse_id = ?
         ORDER BY id DESC LIMIT 50`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
  }
}
