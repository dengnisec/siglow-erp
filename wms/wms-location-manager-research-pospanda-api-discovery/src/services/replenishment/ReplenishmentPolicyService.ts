import { createHash, randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import type {
  PickingFaceProfile,
  PickingFaceProfileInput,
  ReplenishmentPolicy,
  ReplenishmentPolicyInput,
} from "./replenishmentTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(iso = nowIso()): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

function mapPolicy(row: Record<string, unknown>): ReplenishmentPolicy {
  return {
    id: Number(row.id),
    policyNo: String(row.policy_no),
    warehouseId: Number(row.warehouse_id),
    name: String(row.name),
    version: Number(row.version),
    isActive: Number(row.is_active) === 1,
    defaultMinimum: Number(row.default_minimum),
    defaultMaximum: Number(row.default_maximum),
    defaultSafetyStock: Number(row.default_safety_stock),
    defaultTarget: row.default_target == null ? null : Number(row.default_target),
    abcADaysOfSupply: Number(row.abc_a_days_of_supply),
    abcBDaysOfSupply: Number(row.abc_b_days_of_supply),
    abcCDaysOfSupply: Number(row.abc_c_days_of_supply),
    fullCaseFirst: Number(row.full_case_first) === 1,
    agingStrategy: String(row.aging_strategy) as ReplenishmentPolicy["agingStrategy"],
    sameBatchFirst: Number(row.same_batch_first) === 1,
    preferFewSources: Number(row.prefer_few_sources) === 1,
    weightFifoFefo: Number(row.weight_fifo_fefo),
    weightSameBatch: Number(row.weight_same_batch),
    weightFullCase: Number(row.weight_full_case),
    weightSourceEmpty: Number(row.weight_source_empty),
    weightFewSources: Number(row.weight_few_sources),
    weightDistance: Number(row.weight_distance),
    weightCongestion: Number(row.weight_congestion),
    weightCapacityFit: Number(row.weight_capacity_fit),
    allowReserveDirectPick: Number(row.allow_reserve_direct_pick) === 1,
    waveShortageStrategy: String(
      row.wave_shortage_strategy,
    ) as ReplenishmentPolicy["waveShortageStrategy"],
    unknownCapacityStrategy: String(
      row.unknown_capacity_strategy,
    ) as ReplenishmentPolicy["unknownCapacityStrategy"],
    fallbackMaxUnits:
      row.fallback_max_units == null ? null : Number(row.fallback_max_units),
    topN: Number(row.top_n),
    taskMaxLines: Number(row.task_max_lines),
    recommendationTtlSeconds: Number(row.recommendation_ttl_seconds),
    createdBy: row.created_by == null ? null : String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapProfile(row: Record<string, unknown>): PickingFaceProfile {
  return {
    id: Number(row.id),
    warehouseId: Number(row.warehouse_id),
    productId: Number(row.product_id),
    locationId: Number(row.location_id),
    isPrimary: Number(row.is_primary) === 1,
    minimumQuantity: Number(row.minimum_quantity),
    maximumQuantity: Number(row.maximum_quantity),
    safetyStockQuantity: Number(row.safety_stock_quantity),
    targetQuantity: row.target_quantity == null ? null : Number(row.target_quantity),
    reorderPoint: row.reorder_point == null ? null : Number(row.reorder_point),
    preferredReplenishmentQuantity:
      row.preferred_replenishment_quantity == null
        ? null
        : Number(row.preferred_replenishment_quantity),
    caseQuantity: row.case_quantity == null ? null : Number(row.case_quantity),
    priority: Number(row.priority),
    policyId: row.policy_id == null ? null : Number(row.policy_id),
    active: Number(row.active) === 1,
    batchConstraint:
      row.batch_constraint == null ? null : String(row.batch_constraint),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    productReference:
      row.product_reference == null ? undefined : String(row.product_reference),
    locationCode:
      row.location_code == null ? undefined : String(row.location_code),
  } as PickingFaceProfile;
}

export class ReplenishmentPolicyService {
  constructor(private readonly db: SqliteDatabase) {}

  private nextPolicyNo(): string {
    const day = dayStamp();
    const upsert = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO replenishment_policy_sequences (day, last_seq)
           VALUES (?, 1)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq FROM replenishment_policy_sequences WHERE day = ?`)
        .get(day) as { last_seq: number };
      return `RPOL-${day}-${String(row.last_seq).padStart(4, "0")}`;
    });
    return upsert();
  }

  listPolicies(warehouseId?: number): ReplenishmentPolicy[] {
    const rows =
      warehouseId == null
        ? (this.db
            .prepare(`SELECT * FROM replenishment_policies ORDER BY id DESC`)
            .all() as Record<string, unknown>[])
        : (this.db
            .prepare(
              `SELECT * FROM replenishment_policies WHERE warehouse_id = ? ORDER BY id DESC`,
            )
            .all(warehouseId) as Record<string, unknown>[]);
    return rows.map(mapPolicy);
  }

  getActivePolicy(warehouseId: number): ReplenishmentPolicy {
    const row = this.db
      .prepare(
        `SELECT * FROM replenishment_policies
         WHERE warehouse_id = ? AND is_active = 1
         ORDER BY version DESC, id DESC LIMIT 1`,
      )
      .get(warehouseId) as Record<string, unknown> | undefined;
    if (!row) {
      return this.savePolicy({
        warehouseId,
        name: "Default Replenishment Policy",
        createdBy: "system",
      });
    }
    return mapPolicy(row);
  }

  getPolicy(id: number): ReplenishmentPolicy {
    const row = this.db
      .prepare(`SELECT * FROM replenishment_policies WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("replenishment_policy_not_found");
    return mapPolicy(row);
  }

  savePolicy(input: ReplenishmentPolicyInput): ReplenishmentPolicy {
    const ts = nowIso();
    const warehouseId = Number(input.warehouseId);
    if (!Number.isInteger(warehouseId) || warehouseId < 1) {
      throw new ValidationError("warehouseId must be a positive integer");
    }
    const min = input.defaultMinimum ?? 10;
    const max = input.defaultMaximum ?? 100;
    const safety = input.defaultSafetyStock ?? 5;
    if (max < min) throw new ValidationError("replenishment_invalid_min_max");
    if (safety > max) throw new ValidationError("replenishment_invalid_safety");

    // Versioned: deactivate previous active, insert new version
    const prev = this.db
      .prepare(
        `SELECT * FROM replenishment_policies
         WHERE warehouse_id = ? AND is_active = 1
         ORDER BY version DESC LIMIT 1`,
      )
      .get(warehouseId) as Record<string, unknown> | undefined;

    const version = prev ? Number(prev.version) + 1 : 1;
    if (prev) {
      this.db
        .prepare(
          `UPDATE replenishment_policies SET is_active = 0, updated_at = ? WHERE id = ?`,
        )
        .run(ts, Number(prev.id));
    }

    const policyNo = this.nextPolicyNo();
    const result = this.db
      .prepare(
        `INSERT INTO replenishment_policies (
           policy_no, warehouse_id, name, version, is_active,
           default_minimum, default_maximum, default_safety_stock, default_target,
           abc_a_days_of_supply, abc_b_days_of_supply, abc_c_days_of_supply,
           full_case_first, aging_strategy, same_batch_first, prefer_few_sources,
           weight_fifo_fefo, weight_same_batch, weight_full_case, weight_source_empty,
           weight_few_sources, weight_distance, weight_congestion, weight_capacity_fit,
           allow_reserve_direct_pick, wave_shortage_strategy, unknown_capacity_strategy,
           fallback_max_units, top_n, task_max_lines, recommendation_ttl_seconds,
           created_by, created_at, updated_at
         ) VALUES (
           ?,?,?,?,?,
           ?,?,?,?,
           ?,?,?,
           ?,?,?,?,
           ?,?,?,?,
           ?,?,?,?,
           ?,?,?,
           ?,?,?,?,
           ?,?,?
         )`,
      )
      .run(
        policyNo,
        warehouseId,
        input.name ?? prev?.name ?? "Default Replenishment Policy",
        version,
        input.isActive === false ? 0 : 1,
        min,
        max,
        safety,
        input.defaultTarget ?? (prev ? prev.default_target : max),
        input.abcADaysOfSupply ?? Number(prev?.abc_a_days_of_supply ?? 7),
        input.abcBDaysOfSupply ?? Number(prev?.abc_b_days_of_supply ?? 14),
        input.abcCDaysOfSupply ?? Number(prev?.abc_c_days_of_supply ?? 30),
        (input.fullCaseFirst ?? Number(prev?.full_case_first ?? 1) === 1) ? 1 : 0,
        input.agingStrategy ?? String(prev?.aging_strategy ?? "FIFO"),
        (input.sameBatchFirst ?? Number(prev?.same_batch_first ?? 1) === 1) ? 1 : 0,
        (input.preferFewSources ?? Number(prev?.prefer_few_sources ?? 1) === 1) ? 1 : 0,
        input.weightFifoFefo ?? Number(prev?.weight_fifo_fefo ?? 25),
        input.weightSameBatch ?? Number(prev?.weight_same_batch ?? 15),
        input.weightFullCase ?? Number(prev?.weight_full_case ?? 15),
        input.weightSourceEmpty ?? Number(prev?.weight_source_empty ?? 10),
        input.weightFewSources ?? Number(prev?.weight_few_sources ?? 10),
        input.weightDistance ?? Number(prev?.weight_distance ?? 15),
        input.weightCongestion ?? Number(prev?.weight_congestion ?? 5),
        input.weightCapacityFit ?? Number(prev?.weight_capacity_fit ?? 5),
        (input.allowReserveDirectPick ??
          Number(prev?.allow_reserve_direct_pick ?? 1) === 1)
          ? 1
          : 0,
        input.waveShortageStrategy ??
          String(prev?.wave_shortage_strategy ?? "ALLOW_PARTIAL_WAVE"),
        input.unknownCapacityStrategy ??
          String(prev?.unknown_capacity_strategy ?? "ALLOW_WITH_WARNING"),
        input.fallbackMaxUnits ??
          (prev?.fallback_max_units == null ? null : Number(prev.fallback_max_units)),
        input.topN ?? Number(prev?.top_n ?? 3),
        input.taskMaxLines ?? Number(prev?.task_max_lines ?? 50),
        input.recommendationTtlSeconds ??
          Number(prev?.recommendation_ttl_seconds ?? 900),
        input.createdBy ?? null,
        ts,
        ts,
      );

    return this.getPolicy(Number(result.lastInsertRowid));
  }

  listProfiles(warehouseId: number): PickingFaceProfile[] {
    const rows = this.db
      .prepare(
        `SELECT rlp.*, p.reference AS product_reference, l.location_code AS location_code
         FROM replenishment_location_profiles rlp
         JOIN products p ON p.id = rlp.product_id
         JOIN locations l ON l.id = rlp.location_id
         WHERE rlp.warehouse_id = ?
         ORDER BY rlp.product_id, rlp.is_primary DESC, rlp.id`,
      )
      .all(warehouseId) as Record<string, unknown>[];
    return rows.map(mapProfile);
  }

  getProfile(id: number): PickingFaceProfile {
    const row = this.db
      .prepare(
        `SELECT rlp.*, p.reference AS product_reference, l.location_code AS location_code
         FROM replenishment_location_profiles rlp
         JOIN products p ON p.id = rlp.product_id
         JOIN locations l ON l.id = rlp.location_id
         WHERE rlp.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("replenishment_profile_not_found");
    return mapProfile(row);
  }

  saveProfile(input: PickingFaceProfileInput): PickingFaceProfile {
    const ts = nowIso();
    const loc = this.db
      .prepare(
        `SELECT id, warehouse_id, location_role, status
         FROM locations WHERE id = ?`,
      )
      .get(input.locationId) as Record<string, unknown> | undefined;
    if (!loc) throw new ValidationError("replenishment_location_inactive");
    if (Number(loc.warehouse_id) !== input.warehouseId) {
      throw new ValidationError("replenishment_warehouse_mismatch");
    }
    if (String(loc.location_role) !== "picking") {
      throw new ValidationError("replenishment_target_not_picking_location");
    }
    if (String(loc.status) !== "active") {
      throw new ValidationError("replenishment_location_inactive");
    }
    if (input.maximumQuantity < input.minimumQuantity) {
      throw new ValidationError("replenishment_invalid_min_max");
    }
    const safety = input.safetyStockQuantity ?? 0;
    if (safety > input.maximumQuantity) {
      throw new ValidationError("replenishment_invalid_safety");
    }

    if (input.isPrimary) {
      this.db
        .prepare(
          `UPDATE replenishment_location_profiles
           SET is_primary = 0, updated_at = ?
           WHERE warehouse_id = ? AND product_id = ? AND active = 1`,
        )
        .run(ts, input.warehouseId, input.productId);
    }

    const existing = this.db
      .prepare(
        `SELECT id FROM replenishment_location_profiles
         WHERE warehouse_id = ? AND product_id = ? AND location_id = ?`,
      )
      .get(input.warehouseId, input.productId, input.locationId) as
      | { id: number }
      | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE replenishment_location_profiles SET
             is_primary = ?, minimum_quantity = ?, maximum_quantity = ?,
             safety_stock_quantity = ?, target_quantity = ?, reorder_point = ?,
             preferred_replenishment_quantity = ?, case_quantity = ?, priority = ?,
             policy_id = ?, active = ?, batch_constraint = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.isPrimary ? 1 : 0,
          input.minimumQuantity,
          input.maximumQuantity,
          safety,
          input.targetQuantity ?? input.maximumQuantity,
          input.reorderPoint ?? null,
          input.preferredReplenishmentQuantity ?? null,
          input.caseQuantity ?? null,
          input.priority ?? 50,
          input.policyId ?? null,
          input.active === false ? 0 : 1,
          input.batchConstraint ?? null,
          ts,
          existing.id,
        );
      return this.getProfile(existing.id);
    }

    const result = this.db
      .prepare(
        `INSERT INTO replenishment_location_profiles (
           warehouse_id, product_id, location_id, is_primary,
           minimum_quantity, maximum_quantity, safety_stock_quantity, target_quantity,
           reorder_point, preferred_replenishment_quantity, case_quantity, priority,
           policy_id, active, batch_constraint, created_at, updated_at
         ) VALUES (?,?,?,?, ?,?,?,?, ?,?,?,?, ?,?,?,?,?)`,
      )
      .run(
        input.warehouseId,
        input.productId,
        input.locationId,
        input.isPrimary ? 1 : 0,
        input.minimumQuantity,
        input.maximumQuantity,
        safety,
        input.targetQuantity ?? input.maximumQuantity,
        input.reorderPoint ?? null,
        input.preferredReplenishmentQuantity ?? null,
        input.caseQuantity ?? null,
        input.priority ?? 50,
        input.policyId ?? null,
        input.active === false ? 0 : 1,
        input.batchConstraint ?? null,
        ts,
        ts,
      );
    return this.getProfile(Number(result.lastInsertRowid));
  }
}

export function stableInputHash(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex")
    .slice(0, 32);
}

export function newLeaseToken(): string {
  return randomUUID();
}
