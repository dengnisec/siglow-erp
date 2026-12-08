import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { aisleToNumber } from "../aisleSequence.js";
import { LocationCapacityService } from "./LocationCapacityService.js";
import { PutawayPdaService } from "./PutawayPdaService.js";
import { PutawayTaskService } from "./PutawayTaskService.js";
import {
  BLOCKED_PUTAWAY_ROLES,
  STAGING_ROLES,
  STORAGE_ROLES,
  type BatchRecommendPreviewInput,
  type PutawayCandidateView,
  type PutawayPolicy,
  type PutawayRecommendationRun,
  type PutawayTask,
  type RecommendPreviewInput,
  type ScoreBreakdown,
} from "./putawayTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function emptyBreakdown(): ScoreBreakdown {
  return {
    CAPACITY_FIT: 0,
    SAME_PRODUCT: 0,
    SAME_BATCH: 0,
    EXISTING_HOME: 0,
    ABC_PROXIMITY: 0,
    PICKING_DISTANCE: 0,
    EMPTY_LOCATION: 0,
    LOW_FRAGMENTATION: 0,
    LOW_LEVEL_FOR_HEAVY: 0,
    EXPIRY_ACCESSIBILITY: 0,
    ZONE_PREFERENCE: 0,
    OCCUPANCY_BALANCE: 0,
    REPLENISHMENT_DISTANCE: 0,
  };
}

type OccupantRow = { product_id: number; batch_no: string | null; qty: number };

type BatchScoreContext = {
  locations: Array<Record<string, unknown>>;
  occupantsByLocation: Map<number, OccupantRow[]>;
};

type SimReservation = {
  locationId: number;
  units: number;
  weightG: number;
  volumeCm3: number;
};

type CandidateInternal = {
  locationId: number;
  locationCode: string;
  locationRole: string;
  level: number;
  aisle: string;
  zone: number;
  position: number;
  totalScore: number;
  breakdown: ScoreBreakdown;
  positiveReasons: string[];
  warnings: string[];
  remainingUnits: number | null;
  remainingWeightG: number | null;
  remainingVolumeCm3: number | null;
  distanceEstimated: boolean;
  distanceScore: number;
  rejectionReasons: string[];
  empty: boolean;
};

type BatchFillHint = {
  preferNear: { aisle: string; zone: number; level: number; position: number } | null;
  nearbySimilar: boolean;
  usedLocationIds: Set<number>;
};

function compareReferences(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

function parseReferenceKey(reference: string): { prefix: string; num: number | null } {
  const trimmed = reference.trim();
  const match = trimmed.match(/^(.*?)(\d+)$/);
  if (!match) return { prefix: trimmed.toUpperCase(), num: null };
  return { prefix: match[1]!.toUpperCase(), num: Number(match[2]) };
}

function referencesAreSimilar(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ka = parseReferenceKey(a);
  const kb = parseReferenceKey(b);
  if (ka.num != null && kb.num != null && ka.prefix === kb.prefix) {
    return Math.abs(ka.num - kb.num) <= 50;
  }
  const left = a.trim().toUpperCase();
  const right = b.trim().toUpperCase();
  const n = Math.min(4, left.length, right.length);
  return n >= 3 && left.slice(0, n) === right.slice(0, n);
}

/**
 * Stage 20.2 recommendation engine.
 * Preview never mutates inventory. Soft capacity reservations are optional leases only.
 */
export class PutawayRecommendationService {
  private readonly capacity: LocationCapacityService;
  private readonly tasks: PutawayTaskService;
  private batchCtx: BatchScoreContext | null = null;

  constructor(private readonly db: SqliteDatabase) {
    this.capacity = new LocationCapacityService(db);
    this.tasks = new PutawayTaskService(db);
  }

  private occupantsFor(locationId: number): OccupantRow[] {
    if (this.batchCtx) return this.batchCtx.occupantsByLocation.get(locationId) ?? [];
    return this.db
      .prepare(
        `SELECT product_id, batch_no, SUM(quantity) AS qty
         FROM product_locations
         WHERE location_id = ? AND quantity > 0
         GROUP BY product_id, batch_no`,
      )
      .all(locationId) as OccupantRow[];
  }

  private loadBatchScoreContext(warehouseId: number): BatchScoreContext {
    const locations = this.db
      .prepare(
        `SELECT id, warehouse_id, location_code, status, location_role, level, aisle, zone, position,
                max_units, max_weight_g, max_volume_cm3
         FROM locations WHERE warehouse_id = ?`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
    const occRows = this.db
      .prepare(
        `SELECT pl.location_id AS location_id, pl.product_id AS product_id, pl.batch_no AS batch_no,
                SUM(pl.quantity) AS qty
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ? AND pl.quantity > 0
         GROUP BY pl.location_id, pl.product_id, pl.batch_no`,
      )
      .all(warehouseId) as Array<{
      location_id: number;
      product_id: number;
      batch_no: string | null;
      qty: number;
    }>;
    const occupantsByLocation = new Map<number, OccupantRow[]>();
    for (const row of occRows) {
      const id = Number(row.location_id);
      const list = occupantsByLocation.get(id) ?? [];
      list.push({
        product_id: Number(row.product_id),
        batch_no: row.batch_no,
        qty: Number(row.qty),
      });
      occupantsByLocation.set(id, list);
    }
    return { locations, occupantsByLocation };
  }

  private nextRunNo(): string {
    const day = dayStamp();
    const existing = this.db
      .prepare(`SELECT last_seq FROM putaway_recommendation_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (existing?.last_seq ?? 0) + 1;
    if (existing) {
      this.db
        .prepare(`UPDATE putaway_recommendation_sequences SET last_seq = ? WHERE day = ?`)
        .run(next, day);
    } else {
      this.db
        .prepare(`INSERT INTO putaway_recommendation_sequences (day, last_seq) VALUES (?, ?)`)
        .run(day, next);
    }
    return `PRUN-${day}-${String(next).padStart(5, "0")}`;
  }

  private getAbc(warehouseId: number, productId: number): { abc: string | null; xyz: string | null } {
    const row = this.db
      .prepare(
        `SELECT abc_class, xyz_class FROM abc_classification_results
         WHERE warehouse_id = ? AND product_id = ? AND is_current = 1`,
      )
      .get(warehouseId, productId) as { abc_class: string; xyz_class: string } | undefined;
    return { abc: row?.abc_class ?? null, xyz: row?.xyz_class ?? null };
  }

  private approximateDistance(
    from: { aisle: string; zone: number; level: number; position: number },
    to: { aisle: string; zone: number; level: number; position: number },
  ): number {
    const aisleDelta = aisleToNumber(from.aisle) - aisleToNumber(to.aisle);
    return (
      Math.abs(aisleDelta) * 100 +
      Math.abs(from.zone - to.zone) * 20 +
      Math.abs(from.level - to.level) * 10 +
      Math.abs(from.position - to.position)
    );
  }

  private hardFilterReasons(
    loc: Record<string, unknown>,
    task: PutawayTask,
    qty: number,
    policy: PutawayPolicy,
    unitWeight: number | null,
    unitVolume: number | null,
    attrs: ReturnType<LocationCapacityService["getProductAttrs"]>,
    simExtra?: SimReservation,
  ): string[] {
    const reasons: string[] = [];
    if (Number(loc.warehouse_id) !== task.warehouseId) reasons.push("warehouse_mismatch");
    if (String(loc.status) !== "active") reasons.push("location_inactive");
    const role = String(loc.location_role);
    if (BLOCKED_PUTAWAY_ROLES.has(role)) reasons.push("location_blocked_or_quarantine");
    if (STAGING_ROLES.has(role)) reasons.push("staging_not_storage");
    if (Number(loc.id) === task.currentLocationId) reasons.push("same_as_source");

    const snap = this.capacity.snapshot(Number(loc.id));
    if (simExtra && simExtra.locationId === snap.locationId) {
      snap.occupancy.reservedUnits += simExtra.units;
      snap.occupancy.reservedWeightG += simExtra.weightG;
      snap.occupancy.reservedVolumeCm3 += simExtra.volumeCm3;
      if (snap.remainingUnits != null) {
        snap.remainingUnits = Math.max(0, snap.remainingUnits - simExtra.units);
      }
      if (snap.remainingWeightG != null) {
        snap.remainingWeightG = Math.max(0, snap.remainingWeightG - simExtra.weightG);
      }
      if (snap.remainingVolumeCm3 != null) {
        snap.remainingVolumeCm3 = Math.max(0, snap.remainingVolumeCm3 - simExtra.volumeCm3);
      }
    }

    try {
      this.capacity.assertFits(
        snap,
        qty,
        unitWeight,
        unitVolume,
        attrs,
        policy.capacitySafetyMarginPercent,
      );
    } catch (e) {
      if (e instanceof ValidationError) reasons.push(e.message);
      else throw e;
    }

    // Mixed SKU / batch rules
    const occupants = this.occupantsFor(Number(loc.id));

    if (!policy.allowMixedSku) {
      const otherSku = occupants.find((o) => o.product_id !== task.productId);
      if (otherSku) reasons.push("mixed_sku_forbidden");
    }
    if (!policy.allowMixedBatch) {
      const otherBatch = occupants.find(
        (o) =>
          o.product_id === task.productId &&
          (o.batch_no ?? null) !== (task.batchNo ?? null) &&
          o.qty > 0,
      );
      if (otherBatch) reasons.push("mixed_batch_forbidden");
    }

    // Expired stock must not enter normal sales storage (picking/storage)
    if (task.expiryDate) {
      const expiry = Date.parse(task.expiryDate);
      if (Number.isFinite(expiry) && expiry < Date.now()) {
        reasons.push("expired_stock_blocked");
      }
    }

    // Hazardous without controlled zone — only block if product flagged and location has no remark/control
    if (attrs.isHazardous && role === "picking") {
      reasons.push("hazardous_not_for_open_picking");
    }

    return reasons;
  }

  private scoreCandidate(
    loc: Record<string, unknown>,
    task: PutawayTask,
    qty: number,
    policy: PutawayPolicy,
    unitWeight: number | null,
    unitVolume: number | null,
    attrs: ReturnType<LocationCapacityService["getProductAttrs"]>,
    sourceLoc: { aisle: string; zone: number; level: number; position: number },
    abcClass: string | null,
    warnings: string[],
  ): CandidateInternal {
    const snap = this.capacity.snapshot(Number(loc.id));
    const breakdown = emptyBreakdown();
    const positive: string[] = [];
    const role = String(loc.location_role);
    const level = Number(loc.level);

    // Capacity fit
    let fit = 50;
    if (snap.maxUnits != null && snap.remainingUnits != null) {
      const after = (snap.remainingUnits - qty) / Math.max(1, snap.maxUnits);
      fit = Math.max(0, Math.min(100, after * 100));
      if (after > 0.2) positive.push("capacity_comfortable");
    }
    breakdown.CAPACITY_FIT = fit * (policy.weightCapacityFit / 100);

    // Same product / batch
    const occupants = this.occupantsFor(Number(loc.id));
    const sameProductQty = occupants
      .filter((o) => o.product_id === task.productId)
      .reduce((sum, o) => sum + o.qty, 0);
    const batchKey = task.batchNo ?? "";
    const sameBatchQty = occupants
      .filter(
        (o) => o.product_id === task.productId && (o.batch_no ?? "") === batchKey,
      )
      .reduce((sum, o) => sum + o.qty, 0);

    if (policy.sameProductFirst && sameProductQty > 0) {
      breakdown.SAME_PRODUCT = policy.weightSameProduct;
      positive.push("same_product_present");
    }
    if (policy.sameBatchFirst && sameBatchQty > 0) {
      breakdown.SAME_BATCH = policy.weightSameBatch;
      positive.push("same_batch_present");
    }

    // Empty location
    if (snap.occupancy.currentUnits === 0) {
      breakdown.EMPTY_LOCATION = policy.weightEmptyLocation;
      positive.push("empty_location");
    }

    // Fragmentation: prefer locations that already hold the SKU over scattering
    if (sameProductQty === 0 && snap.occupancy.currentUnits > 0) {
      breakdown.LOW_FRAGMENTATION = 0;
    } else {
      breakdown.LOW_FRAGMENTATION = policy.weightLowFragmentation;
      if (sameProductQty > 0) positive.push("reduces_fragmentation");
    }

    // ABC proximity (estimated — no invented exact path)
    const dist = this.approximateDistance(sourceLoc, {
      aisle: String(loc.aisle),
      zone: Number(loc.zone),
      level,
      position: Number(loc.position),
    });
    // Prefer picking for A, storage far for C
    let abcScore = 50;
    if (abcClass === "A") {
      abcScore = role === "picking" ? 100 : role === "storage" && level <= 2 ? 70 : 40;
      if (role === "picking") positive.push("abc_a_near_picking");
    } else if (abcClass === "B") {
      abcScore = role === "storage" ? 80 : 60;
    } else if (abcClass === "C") {
      abcScore = role === "storage" && level >= 2 ? 100 : role === "picking" ? 30 : 70;
      if (role === "storage" && level >= 2) positive.push("abc_c_reserve_high");
    } else {
      warnings.push("abc_data_missing_degraded");
      abcScore = 50;
    }
    breakdown.ABC_PROXIMITY = abcScore * (policy.weightAbcProximity / 100);

    // Picking distance (estimated)
    const distScore = Math.max(0, 100 - Math.min(100, dist));
    breakdown.PICKING_DISTANCE = distScore * (policy.weightPickingDistance / 100);
    breakdown.REPLENISHMENT_DISTANCE = distScore * 0.05;

    // Heavy low level
    if (attrs.isHeavy) {
      breakdown.LOW_LEVEL_FOR_HEAVY = level <= 1 ? policy.weightLowLevelHeavy : 0;
      if (level <= 1) positive.push("heavy_low_level");
      else warnings.push("heavy_on_higher_level");
    } else {
      breakdown.LOW_LEVEL_FOR_HEAVY = policy.weightLowLevelHeavy * 0.3;
    }

    // Expiry accessibility — near-expiry prefer lower / picking
    if (task.expiryDate) {
      const daysLeft = (Date.parse(task.expiryDate) - Date.now()) / 86400000;
      if (Number.isFinite(daysLeft) && daysLeft <= 30) {
        breakdown.EXPIRY_ACCESSIBILITY =
          (role === "picking" || level <= 1 ? 100 : 40) * (policy.weightExpiryAccess / 100);
        positive.push("near_expiry_accessible");
      } else {
        breakdown.EXPIRY_ACCESSIBILITY = 50 * (policy.weightExpiryAccess / 100);
      }
    }

    // Zone preference + occupancy balance
    breakdown.ZONE_PREFERENCE = role === "storage" || role === "picking" ? 5 : 0;
    if (snap.maxUnits != null && snap.maxUnits > 0) {
      const fill =
        (snap.occupancy.currentUnits + qty) / snap.maxUnits;
      breakdown.OCCUPANCY_BALANCE = Math.max(0, (1 - Math.abs(fill - 0.6)) * 10);
    }

    if (unitWeight == null) warnings.push("weight_unknown_estimated");
    if (unitVolume == null) warnings.push("volume_unknown_estimated");

    const total =
      breakdown.CAPACITY_FIT +
      breakdown.SAME_PRODUCT +
      breakdown.SAME_BATCH +
      breakdown.EXISTING_HOME +
      breakdown.ABC_PROXIMITY +
      breakdown.PICKING_DISTANCE +
      breakdown.EMPTY_LOCATION +
      breakdown.LOW_FRAGMENTATION +
      breakdown.LOW_LEVEL_FOR_HEAVY +
      breakdown.EXPIRY_ACCESSIBILITY +
      breakdown.ZONE_PREFERENCE +
      breakdown.OCCUPANCY_BALANCE +
      breakdown.REPLENISHMENT_DISTANCE;

    return {
      locationId: Number(loc.id),
      locationCode: String(loc.location_code),
      locationRole: role,
      level,
      aisle: String(loc.aisle),
      zone: Number(loc.zone),
      position: Number(loc.position),
      totalScore: Math.round(total * 1000) / 1000,
      breakdown,
      positiveReasons: positive,
      warnings: [...new Set(warnings)],
      remainingUnits: snap.remainingUnits,
      remainingWeightG: snap.remainingWeightG,
      remainingVolumeCm3: snap.remainingVolumeCm3,
      distanceEstimated: true,
      distanceScore: distScore,
      rejectionReasons: [],
      empty: snap.occupancy.currentUnits === 0,
    };
  }

  private inputHash(
    task: PutawayTask,
    qty: number,
    policy: PutawayPolicy,
    invRev: string,
    locHash: string,
  ): string {
    const raw = [
      task.id,
      qty,
      policy.id,
      policy.version,
      task.productId,
      task.batchNo ?? "",
      task.remainingQuantity,
      invRev,
      locHash,
    ].join("|");
    return createHash("sha256").update(raw).digest("hex").slice(0, 32);
  }

  private persistRun(
    task: PutawayTask,
    policy: PutawayPolicy,
    mode: PutawayRecommendationRun["mode"],
    candidates: CandidateInternal[],
    hash: string,
    invRev: string,
    locHash: string,
    actor: string | null,
    warnings: string[],
  ): PutawayRecommendationRun {
    const ts = nowIso();
    const expires = new Date(Date.now() + policy.recommendationTtlSeconds * 1000).toISOString();
    const status: PutawayRecommendationRun["status"] =
      candidates.length === 0
        ? "failed"
        : warnings.length > 0
          ? "completed_with_warning"
          : "preview";
    const top = candidates[0] ?? null;
    const runNo = this.nextRunNo();
    const result = this.db
      .prepare(
        `INSERT INTO putaway_recommendation_runs (
           run_no, warehouse_id, task_id, policy_id, mode, status,
           input_hash, inventory_snapshot_revision, location_snapshot_hash,
           candidate_count, recommended_location_id, created_by, created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runNo,
        task.warehouseId,
        task.id,
        policy.id,
        mode,
        status,
        hash,
        invRev,
        locHash,
        candidates.length,
        top?.locationId ?? null,
        actor,
        ts,
        expires,
      );
    const runId = Number(result.lastInsertRowid);

    const insertCand = this.db.prepare(
      `INSERT INTO putaway_candidates (
         run_id, task_id, location_id, rank, total_score, score_breakdown_json,
         positive_reasons_json, warnings_json, remaining_units, remaining_weight_g,
         remaining_volume_cm3, distance_estimated, distance_score, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertRec = this.db.prepare(
      `INSERT INTO putaway_recommendations (
         run_id, task_id, location_id, candidate_id, is_primary, selected, created_at
       ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
    );

    const views: PutawayCandidateView[] = [];
    candidates.forEach((c, idx) => {
      const r = insertCand.run(
        runId,
        task.id,
        c.locationId,
        idx + 1,
        c.totalScore,
        JSON.stringify(c.breakdown),
        JSON.stringify(c.positiveReasons),
        JSON.stringify(c.warnings),
        c.remainingUnits,
        c.remainingWeightG,
        c.remainingVolumeCm3,
        1,
        c.distanceScore,
        ts,
      );
      const candId = Number(r.lastInsertRowid);
      insertRec.run(runId, task.id, c.locationId, candId, idx === 0 ? 1 : 0, ts);
      views.push({
        id: candId,
        runId,
        taskId: task.id,
        locationId: c.locationId,
        locationCode: c.locationCode,
        locationRole: c.locationRole,
        level: c.level,
        aisle: c.aisle,
        rank: idx + 1,
        totalScore: c.totalScore,
        scoreBreakdown: c.breakdown,
        positiveReasons: c.positiveReasons,
        warnings: c.warnings,
        remainingUnits: c.remainingUnits,
        remainingWeightG: c.remainingWeightG,
        remainingVolumeCm3: c.remainingVolumeCm3,
        distanceEstimated: true,
        distanceScore: c.distanceScore,
      });
    });

    if (candidates.length > 0 && ["ready", "pending", "recommended"].includes(task.status)) {
      this.tasks.updateStatus(task.id, "recommended");
    }

    this.tasks.writeEvent(task.id, runId, "recommend_preview", {
      candidateCount: candidates.length,
      topLocationId: top?.locationId ?? null,
      hash,
    });

    return {
      id: runId,
      runNo,
      warehouseId: task.warehouseId,
      taskId: task.id,
      policyId: policy.id,
      mode,
      status,
      inputHash: hash,
      inventorySnapshotRevision: invRev,
      locationSnapshotHash: locHash,
      candidateCount: candidates.length,
      recommendedLocationId: top?.locationId ?? null,
      createdBy: actor,
      createdAt: ts,
      expiresAt: expires,
      candidates: views,
      warnings,
    };
  }

  private findIdempotentRun(taskId: number, hash: string): PutawayRecommendationRun | null {
    const row = this.db
      .prepare(
        `SELECT * FROM putaway_recommendation_runs
         WHERE task_id = ? AND input_hash = ? AND status IN ('preview', 'completed_with_warning', 'completed')
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY id DESC LIMIT 1`,
      )
      .get(taskId, hash, nowIso()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.getRun(Number(row.id));
  }

  getRun(runId: number): PutawayRecommendationRun {
    const row = this.db
      .prepare(`SELECT * FROM putaway_recommendation_runs WHERE id = ?`)
      .get(runId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("putaway_recommendation_expired");
    const candidates = (
      this.db
        .prepare(
          `SELECT c.*, l.location_code, l.location_role, l.level, l.aisle
           FROM putaway_candidates c
           JOIN locations l ON l.id = c.location_id
           WHERE c.run_id = ?
           ORDER BY c.rank ASC`,
        )
        .all(runId) as Array<Record<string, unknown>>
    ).map((c) => ({
      id: Number(c.id),
      runId: Number(c.run_id),
      taskId: Number(c.task_id),
      locationId: Number(c.location_id),
      locationCode: String(c.location_code),
      locationRole: String(c.location_role),
      level: Number(c.level),
      aisle: String(c.aisle),
      rank: Number(c.rank),
      totalScore: Number(c.total_score),
      scoreBreakdown: JSON.parse(String(c.score_breakdown_json)) as ScoreBreakdown,
      positiveReasons: JSON.parse(String(c.positive_reasons_json ?? "[]")) as string[],
      warnings: JSON.parse(String(c.warnings_json ?? "[]")) as string[],
      remainingUnits: c.remaining_units == null ? null : Number(c.remaining_units),
      remainingWeightG: c.remaining_weight_g == null ? null : Number(c.remaining_weight_g),
      remainingVolumeCm3: c.remaining_volume_cm3 == null ? null : Number(c.remaining_volume_cm3),
      distanceEstimated: Number(c.distance_estimated) === 1,
      distanceScore: c.distance_score == null ? null : Number(c.distance_score),
    }));

    return {
      id: Number(row.id),
      runNo: String(row.run_no),
      warehouseId: Number(row.warehouse_id),
      taskId: row.task_id == null ? null : Number(row.task_id),
      policyId: Number(row.policy_id),
      mode: row.mode as PutawayRecommendationRun["mode"],
      status: row.status as PutawayRecommendationRun["status"],
      inputHash: row.input_hash == null ? null : String(row.input_hash),
      inventorySnapshotRevision:
        row.inventory_snapshot_revision == null
          ? null
          : String(row.inventory_snapshot_revision),
      locationSnapshotHash:
        row.location_snapshot_hash == null ? null : String(row.location_snapshot_hash),
      candidateCount: Number(row.candidate_count),
      recommendedLocationId:
        row.recommended_location_id == null ? null : Number(row.recommended_location_id),
      createdBy: row.created_by == null ? null : String(row.created_by),
      createdAt: String(row.created_at),
      expiresAt: row.expires_at == null ? null : String(row.expires_at),
      candidates,
    };
  }

  assertRunExecutable(runId: number, task: PutawayTask): PutawayRecommendationRun {
    const run = this.getRun(runId);
    if (run.taskId !== task.id) throw new ValidationError("putaway_recommendation_expired");
    if (run.expiresAt && Date.parse(run.expiresAt) < Date.now()) {
      this.db
        .prepare(`UPDATE putaway_recommendation_runs SET status = 'expired' WHERE id = ?`)
        .run(runId);
      throw new ValidationError("putaway_recommendation_expired");
    }
    // Location master-data only. Warehouse-wide inventory revision is too coarse:
    // confirming one putaway (or any unrelated inbound) would invalidate the rest
    // of a batch. Target capacity is re-checked in PutawayExecutionService.
    const locHash = this.capacity.locationSnapshotHash(task.warehouseId);
    if (run.locationSnapshotHash !== locHash) {
      throw new ValidationError("putaway_snapshot_conflict");
    }
    return run;
  }

  recommendPreview(input: RecommendPreviewInput): PutawayRecommendationRun {
    const task = this.tasks.getTask(input.taskId);
    if (["cancelled", "completed", "blocked"].includes(task.status)) {
      throw new ValidationError("putaway_task_not_ready");
    }
    const qty = input.quantity ?? task.remainingQuantity;
    if (!Number.isInteger(qty) || qty <= 0 || qty > task.remainingQuantity) {
      throw new ValidationError("putaway_quantity_exceeded");
    }

    const policy = input.policyId
      ? this.tasks.getPolicy(input.policyId)
      : task.policyId
        ? this.tasks.getPolicy(task.policyId)
        : this.tasks.ensureDefaultPolicy(task.warehouseId);

    const invRev = this.capacity.inventorySnapshotRevision(task.warehouseId);
    const locHash = this.capacity.locationSnapshotHash(task.warehouseId);
    const hash = this.inputHash(task, qty, policy, invRev, locHash);
    const existing = this.findIdempotentRun(task.id, hash);
    if (existing) return existing;

    return this.computeForTask(task, qty, policy, "preview", input.actor ?? null, null, input.topN);
  }

  private computeForTask(
    task: PutawayTask,
    qty: number,
    policy: PutawayPolicy,
    mode: PutawayRecommendationRun["mode"],
    actor: string | null,
    simMap: Map<number, SimReservation> | null,
    topNOverride?: number | null,
    batchFill?: BatchFillHint | null,
  ): PutawayRecommendationRun {
    const attrs = this.capacity.getProductAttrs(task.productId);
    const warnings: string[] = [];
    let unitWeight: number | null = null;
    let unitVolume: number | null = null;
    try {
      const w = this.capacity.resolveEffectiveWeight(attrs, policy);
      unitWeight = w.value;
      if (w.estimated && w.risk) warnings.push(w.risk);
      const v = this.capacity.resolveEffectiveVolume(attrs, policy);
      unitVolume = v.value;
      if (v.estimated && v.risk) warnings.push(v.risk);
    } catch (e) {
      if (e instanceof ValidationError) {
        this.tasks.writeException(task.id, e.message, "error", e.message);
        const invRev = this.capacity.inventorySnapshotRevision(task.warehouseId);
        const locHash = this.capacity.locationSnapshotHash(task.warehouseId);
        const hash = this.inputHash(task, qty, policy, invRev, locHash);
        return this.persistRun(task, policy, mode, [], hash, invRev, locHash, actor, [e.message]);
      }
      throw e;
    }

    const sourceLoc = this.db
      .prepare(`SELECT aisle, zone, level, position FROM locations WHERE id = ?`)
      .get(task.currentLocationId) as {
      aisle: string;
      zone: number;
      level: number;
      position: number;
    };

    const abc = this.getAbc(task.warehouseId, task.productId);
    const locations =
      this.batchCtx?.locations ??
      (this.db
        .prepare(
          `SELECT id, warehouse_id, location_code, status, location_role, level, aisle, zone, position,
                  max_units, max_weight_g, max_volume_cm3
           FROM locations WHERE warehouse_id = ?`,
        )
        .all(task.warehouseId) as Array<Record<string, unknown>>);

    const scored: CandidateInternal[] = [];
    const ownMemo = this.batchCtx == null;
    if (ownMemo) this.capacity.beginSnapshotMemo();
    try {
    for (const loc of locations) {
      const sim = simMap?.get(Number(loc.id));
      const hard = this.hardFilterReasons(
        loc,
        task,
        qty,
        policy,
        unitWeight,
        unitVolume,
        attrs,
        sim,
      );
      if (hard.length > 0) continue;
      const candidate = this.scoreCandidate(
          loc,
          task,
          qty,
          policy,
          unitWeight,
          unitVolume,
          attrs,
          sourceLoc,
          abc.abc,
          [...warnings],
        );
      if (sim && sim.units > 0) candidate.empty = false;
      scored.push(candidate);
    }
    } finally {
      if (ownMemo) this.capacity.endSnapshotMemo();
    }

    let ranked = this.rankWithExistingHomePreference(task, scored, warnings);
    if (batchFill && !ranked[0]?.positiveReasons.some((r) => r.startsWith("existing_home"))) {
      ranked = this.rankWithSequentialEmptySlots(ranked, batchFill);
    }
    const topN = topNOverride ?? policy.topN;
    const top = ranked.slice(0, topN);
    const invRev = this.capacity.inventorySnapshotRevision(task.warehouseId);
    const locHash = this.capacity.locationSnapshotHash(task.warehouseId);
    const hash = this.inputHash(task, qty, policy, invRev, locHash);
    return this.persistRun(task, policy, mode, top, hash, invRev, locHash, actor, warnings);
  }

  /**
   * Old SKU: pin current storage/picking homes first (same batch, then same product).
   * New SKU (no home outside staging): keep smart ranking.
   * Homes that fail hard filters are skipped; operator can still pick other candidates.
   */
  private listExistingHomeLocations(task: PutawayTask): Array<{
    locationId: number;
    quantity: number;
    sameBatch: boolean;
  }> {
    const roles = [...STORAGE_ROLES];
    const rows = this.db
      .prepare(
        `SELECT pl.location_id AS location_id,
                SUM(pl.quantity) AS quantity,
                SUM(CASE WHEN IFNULL(pl.batch_no, '') = IFNULL(?, '') THEN pl.quantity ELSE 0 END) AS batch_qty
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE pl.product_id = ?
           AND l.warehouse_id = ?
           AND pl.quantity > 0
           AND l.status = 'active'
           AND l.location_role IN (${roles.map(() => "?").join(",")})
           AND pl.location_id <> ?
         GROUP BY pl.location_id`,
      )
      .all(
        task.batchNo,
        task.productId,
        task.warehouseId,
        ...roles,
        task.currentLocationId,
      ) as Array<{ location_id: number; quantity: number; batch_qty: number }>;
    return rows.map((row) => ({
      locationId: Number(row.location_id),
      quantity: Number(row.quantity),
      sameBatch: Number(row.batch_qty) > 0,
    }));
  }

  private rankWithExistingHomePreference(
    task: PutawayTask,
    scored: CandidateInternal[],
    warnings: string[],
  ): CandidateInternal[] {
    const homes = this.listExistingHomeLocations(task);
    const homeById = new Map(homes.map((h) => [h.locationId, h]));
    const homesScored: CandidateInternal[] = [];
    const others: CandidateInternal[] = [];

    for (const candidate of scored) {
      const home = homeById.get(candidate.locationId);
      if (!home) {
        others.push(candidate);
        continue;
      }
      candidate.breakdown.EXISTING_HOME = home.sameBatch ? 100 : 80;
      candidate.totalScore =
        Math.round((candidate.totalScore + candidate.breakdown.EXISTING_HOME) * 1000) / 1000;
      candidate.positiveReasons.unshift(
        home.sameBatch ? "existing_home_same_batch" : "existing_home_location",
      );
      homesScored.push(candidate);
    }

    if (homes.length > 0 && homesScored.length === 0) {
      warnings.push("existing_home_unavailable");
    }

    homesScored.sort((a, b) => {
      const ha = homeById.get(a.locationId)!;
      const hb = homeById.get(b.locationId)!;
      if (ha.sameBatch !== hb.sameBatch) return ha.sameBatch ? -1 : 1;
      if (hb.quantity !== ha.quantity) return hb.quantity - ha.quantity;
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      return a.locationId - b.locationId;
    });
    others.sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      return a.locationId - b.locationId;
    });
    return [...homesScored, ...others];
  }

  private compareWalkOrder(
    a: { aisle: string; zone: number; level: number; position: number },
    b: { aisle: string; zone: number; level: number; position: number },
  ): number {
    const aisle = aisleToNumber(a.aisle) - aisleToNumber(b.aisle);
    if (aisle !== 0) return aisle;
    if (a.zone !== b.zone) return a.zone - b.zone;
    if (a.level !== b.level) return a.level - b.level;
    return a.position - b.position;
  }

  private rankWithSequentialEmptySlots(
    ranked: CandidateInternal[],
    batchFill: BatchFillHint,
  ): CandidateInternal[] {
    const unused = ranked.filter((c) => !batchFill.usedLocationIds.has(c.locationId));
    const empties = unused.filter((c) => c.empty);
    const pool = empties.length > 0 ? empties : unused;
    if (pool.length === 0) return ranked;

    const sorted = [...pool].sort((a, b) => {
      if (batchFill.preferNear) {
        const da = this.approximateDistance(batchFill.preferNear, a);
        const db = this.approximateDistance(batchFill.preferNear, b);
        if (da !== db) return da - db;
      }
      return this.compareWalkOrder(a, b);
    });
    const chosen = sorted[0]!;
    chosen.positiveReasons.unshift("empty_slot_in_sequence");
    if (batchFill.nearbySimilar) {
      chosen.positiveReasons.unshift("nearby_similar_sku");
    }
    return [chosen, ...ranked.filter((c) => c.locationId !== chosen.locationId)];
  }

  private listStockAnchors(warehouseId: number): Array<{
    reference: string;
    aisle: string;
    zone: number;
    level: number;
    position: number;
  }> {
    const roles = [...STORAGE_ROLES];
    return (
      this.db
        .prepare(
          `SELECT p.reference AS reference, l.aisle AS aisle, l.zone AS zone,
                  l.level AS level, l.position AS position
           FROM product_locations pl
           JOIN products p ON p.id = pl.product_id
           JOIN locations l ON l.id = pl.location_id
           WHERE l.warehouse_id = ?
             AND pl.quantity > 0
             AND l.status = 'active'
             AND l.location_role IN (${roles.map(() => "?").join(",")})`,
        )
        .all(warehouseId, ...roles) as Array<{
        reference: string;
        aisle: string;
        zone: number;
        level: number;
        position: number;
      }>
    );
  }

  /**
   * Batch preview with simulation reservations so capacity is not double-booked.
   * Tasks are ordered by SKU; empty locations are filled in warehouse walk order.
   * Similar SKUs prefer nearby empty slots.
   */
  async batchRecommendPreview(input: BatchRecommendPreviewInput): Promise<{
    runs: PutawayRecommendationRun[];
    simulationReservations: SimReservation[];
  }> {
    const policy = input.policyId
      ? this.tasks.getPolicy(input.policyId)
      : this.tasks.ensureDefaultPolicy(input.warehouseId);

    const tasks = input.taskIds.map((id) => this.tasks.getTask(id));
    for (const t of tasks) {
      if (t.warehouseId !== input.warehouseId) throw new ValidationError("warehouse_mismatch");
    }

    tasks.sort((a, b) => {
      const ref = compareReferences(a.productReference ?? "", b.productReference ?? "");
      if (ref !== 0) return ref;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.id - b.id;
    });

    const total = tasks.length;
    input.onProgress?.(0, total);
    if (input.onProgress) await yieldToUi();

    this.capacity.beginSnapshotMemo();
    this.batchCtx = this.loadBatchScoreContext(input.warehouseId);
    this.capacity.preloadWarehouseSnapshots(input.warehouseId);
    if (input.onProgress) await yieldToUi();

    try {
    const simMap = new Map<number, SimReservation>();
    const usedLocationIds = new Set<number>();
    const assignedAnchors: Array<{
      reference: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
    }> = [...this.listStockAnchors(input.warehouseId)];
    const runs: PutawayRecommendationRun[] = [];
    const pdaItems: Array<{
      taskId: number;
      locationId: number;
      quantity: number;
      runId: number | null;
    }> = [];

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i]!;
      const qty = task.remainingQuantity;
      if (qty <= 0) {
        input.onProgress?.(i + 1, total);
        if (input.onProgress) await yieldToUi();
        continue;
      }
      const ref = task.productReference ?? "";
      const similar = assignedAnchors.filter((a) => referencesAreSimilar(ref, a.reference));
      const preferNear = similar.length > 0 ? similar[similar.length - 1]! : null;
      const run = this.computeForTask(
        task,
        qty,
        policy,
        "batch_preview",
        input.actor ?? null,
        simMap,
        null,
        {
          preferNear,
          nearbySimilar: similar.length > 0,
          usedLocationIds,
        },
      );
      runs.push(run);
      const top = run.candidates?.[0];
      if (top) {
        const attrs = this.capacity.getProductAttrs(task.productId);
        let w = 0;
        let v = 0;
        try {
          w = this.capacity.resolveEffectiveWeight(attrs, policy).value ?? 0;
          v = this.capacity.resolveEffectiveVolume(attrs, policy).value ?? 0;
        } catch {
          /* ignore for sim */
        }
        const prev = simMap.get(top.locationId) ?? {
          locationId: top.locationId,
          units: 0,
          weightG: 0,
          volumeCm3: 0,
        };
        prev.units += qty;
        prev.weightG += w * qty;
        prev.volumeCm3 += v * qty;
        simMap.set(top.locationId, prev);
        usedLocationIds.add(top.locationId);
        const coords = this.db
          .prepare(`SELECT aisle, zone, level, position FROM locations WHERE id = ?`)
          .get(top.locationId) as {
          aisle: string;
          zone: number;
          level: number;
          position: number;
        };
        assignedAnchors.push({
          reference: task.productReference ?? "",
          aisle: coords.aisle,
          zone: coords.zone,
          level: coords.level,
          position: coords.position,
        });
        pdaItems.push({
          taskId: task.id,
          locationId: top.locationId,
          quantity: qty,
          runId: run.id ?? null,
        });
      }
      input.onProgress?.(i + 1, total);
      if (input.onProgress) await yieldToUi();
    }

    if (pdaItems.length > 0) {
      new PutawayPdaService(this.db).publish({
        warehouseId: input.warehouseId,
        items: pdaItems,
        actor: input.actor ?? "batch_recommend",
      });
    }

    return { runs, simulationReservations: [...simMap.values()] };
    } finally {
      this.batchCtx = null;
      this.capacity.endSnapshotMemo();
    }
  }

  /** Soft lease for execute window — not inventory. */
  createCapacityLease(input: {
    warehouseId: number;
    locationId: number;
    taskId: number;
    runId?: number | null;
    units: number;
    weightG?: number;
    volumeCm3?: number;
    ttlSeconds?: number;
  }): { leaseToken: string; expiresAt: string } {
    const token = createHash("sha256")
      .update(`${input.taskId}:${input.locationId}:${Date.now()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 24);
    const expiresAt = new Date(
      Date.now() + (input.ttlSeconds ?? 120) * 1000,
    ).toISOString();
    this.db
      .prepare(
        `INSERT INTO putaway_capacity_reservations (
           warehouse_id, location_id, task_id, run_id,
           reserved_units, reserved_weight_g, reserved_volume_cm3,
           lease_token, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.warehouseId,
        input.locationId,
        input.taskId,
        input.runId ?? null,
        input.units,
        input.weightG ?? 0,
        input.volumeCm3 ?? 0,
        token,
        expiresAt,
        nowIso(),
      );
    return { leaseToken: token, expiresAt };
  }

  releaseLease(leaseToken: string): void {
    this.db
      .prepare(
        `UPDATE putaway_capacity_reservations SET released_at = ? WHERE lease_token = ? AND released_at IS NULL`,
      )
      .run(nowIso(), leaseToken);
  }
}
