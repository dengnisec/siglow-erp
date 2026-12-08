import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { LocationCapacityService } from "../putaway/LocationCapacityService.js";
import { ReplenishmentDemandService } from "./ReplenishmentDemandService.js";
import {
  newLeaseToken,
  ReplenishmentPolicyService,
  stableInputHash,
} from "./ReplenishmentPolicyService.js";
import type {
  PickingFaceProfile,
  ReplenishmentAgingStrategy,
  ReplenishmentCommitResult,
  ReplenishmentPolicy,
  ReplenishmentPreviewResult,
  ReplenishmentTriggerType,
  SourceCandidateScore,
} from "./replenishmentTypes.js";
import { EXCLUDED_SOURCE_ROLES } from "./replenishmentTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(iso = nowIso()): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

export class ReplenishmentPlanningService {
  private readonly policies: ReplenishmentPolicyService;
  private readonly demand: ReplenishmentDemandService;
  private readonly capacity: LocationCapacityService;

  constructor(private readonly db: SqliteDatabase) {
    this.policies = new ReplenishmentPolicyService(db);
    this.demand = new ReplenishmentDemandService(db);
    this.capacity = new LocationCapacityService(db);
  }

  private nextRunNo(): string {
    const day = dayStamp();
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO replenishment_run_sequences (day, last_seq)
           VALUES (?, 1)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq FROM replenishment_run_sequences WHERE day = ?`)
        .get(day) as { last_seq: number };
      return `RRUN-${day}-${String(row.last_seq).padStart(6, "0")}`;
    })();
  }

  private nextTaskNo(): string {
    const day = dayStamp();
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO replenishment_task_sequences (day, last_seq)
           VALUES (?, 1)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq FROM replenishment_task_sequences WHERE day = ?`)
        .get(day) as { last_seq: number };
      return `REP-${day}-${String(row.last_seq).padStart(6, "0")}`;
    })();
  }

  private inventorySnapshotRevision(warehouseId: number): string {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(pl.revision), 0) AS rev, COUNT(*) AS c
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ?`,
      )
      .get(warehouseId) as { rev: number; c: number };
    return `${row.rev}:${row.c}`;
  }

  private abcClass(warehouseId: number, productId: number): string | null {
    try {
      const row = this.db
        .prepare(
          `SELECT abc_class FROM abc_classification_results
           WHERE warehouse_id = ? AND product_id = ? AND is_current = 1
           ORDER BY id DESC LIMIT 1`,
        )
        .get(warehouseId, productId) as { abc_class: string } | undefined;
      return row?.abc_class ?? null;
    } catch {
      return null;
    }
  }

  private unitsPerCarton(productId: number): number | null {
    const row = this.db
      .prepare(`SELECT units_per_carton FROM products WHERE id = ?`)
      .get(productId) as { units_per_carton: number | null } | undefined;
    if (row?.units_per_carton == null || Number(row.units_per_carton) <= 0) {
      return null;
    }
    return Number(row.units_per_carton);
  }

  private remainingTargetCapacity(
    locationId: number,
    policy: ReplenishmentPolicy,
    addUnits: number,
  ): { remaining: number | null; warnings: string[] } {
    const snap = this.capacity.snapshot(locationId);
    const warnings: string[] = [];
    if (snap.maxUnits == null) {
      if (policy.unknownCapacityStrategy === "BLOCK_IF_UNKNOWN") {
        throw new ValidationError("replenishment_target_capacity_insufficient");
      }
      if (policy.unknownCapacityStrategy === "USE_FALLBACK") {
        const fb = policy.fallbackMaxUnits;
        if (fb == null || fb <= 0) {
          throw new ValidationError("replenishment_target_capacity_insufficient");
        }
        const used =
          snap.occupancy.currentUnits + snap.occupancy.reservedUnits + addUnits;
        const rem = Math.max(0, fb - used);
        warnings.push("unknown_capacity_using_fallback");
        return { remaining: rem, warnings };
      }
      warnings.push("unknown_capacity_allowed_with_warning");
      return { remaining: null, warnings };
    }
    const rem = Math.max(0, (snap.remainingUnits ?? 0) - addUnits);
    return { remaining: rem, warnings };
  }

  scoreSourceCandidates(input: {
    warehouseId: number;
    productId: number;
    targetLocationId: number;
    need: number;
    policy: ReplenishmentPolicy;
    preferredBatch?: string | null;
    profileBatchConstraint?: string | null;
  }): SourceCandidateScore[] {
    const {
      warehouseId,
      productId,
      targetLocationId,
      need,
      policy,
      preferredBatch,
      profileBatchConstraint,
    } = input;
    if (need <= 0) return [];

    const target = this.db
      .prepare(`SELECT aisle, zone FROM locations WHERE id = ?`)
      .get(targetLocationId) as { aisle: string; zone: number } | undefined;

    const rows = this.db
      .prepare(
        `SELECT
           pl.id AS relation_id,
           pl.location_id AS location_id,
           pl.batch_no AS batch_no,
           pl.quantity AS quantity,
           pl.expiry_date AS expiry_date,
           pl.received_at AS received_at,
           l.location_code AS location_code,
           l.location_role AS location_role,
           l.aisle AS aisle,
           l.zone AS zone,
           l.status AS status
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE pl.product_id = ?
           AND l.warehouse_id = ?
           AND pl.quantity > 0
           AND l.id != ?
         ORDER BY pl.location_id, ifnull(pl.batch_no, '')`,
      )
      .all(productId, warehouseId, targetLocationId) as Array<Record<string, unknown>>;

    const today = nowIso().slice(0, 10);
    const caseQty = this.unitsPerCarton(productId);
    const candidates: SourceCandidateScore[] = [];

    for (const row of rows) {
      const role = String(row.location_role);
      if (EXCLUDED_SOURCE_ROLES.has(role)) continue;
      if (String(row.status) !== "active") continue;

      const batchNo = row.batch_no == null ? null : String(row.batch_no);
      if (profileBatchConstraint && batchNo !== profileBatchConstraint) continue;

      const relationId = Number(row.relation_id);
      const available = this.demand.sourceAvailable(relationId, Number(row.quantity));
      if (available <= 0) continue;

      const layers = this.listLayers(
        relationId,
        policy.agingStrategy,
      ).filter((l) => {
        if (l.expiryDate && l.expiryDate < today) return false;
        return l.remaining > 0;
      });

      if (layers.length === 0) {
        // Relation without layers still usable with synthetic layer
        layers.push({
          id: null,
          remaining: available,
          receivedAt: row.received_at == null ? null : String(row.received_at),
          expiryDate: row.expiry_date == null ? null : String(row.expiry_date),
        });
      }

      let layerAvailBudget = available;
      for (const layer of layers) {
        if (layerAvailBudget <= 0) break;
        const layerQty = Math.min(layer.remaining, layerAvailBudget);
        if (layerQty <= 0) continue;
        layerAvailBudget -= layerQty;

        const qty = Math.min(need, layerQty);
        const breakdown: Record<string, number> = {};
        const reasons: string[] = [];
        const warnings: string[] = [];

        let fifoScore = 50;
        if (policy.agingStrategy === "FEFO" && layer.expiryDate) {
          const days = Math.max(
            0,
            (Date.parse(layer.expiryDate) - Date.parse(today)) / 86400000,
          );
          fifoScore = Math.max(0, 100 - days);
          reasons.push("fefo_layer");
        } else if (layer.receivedAt) {
          const age =
            (Date.now() - Date.parse(layer.receivedAt)) / 86400000;
          fifoScore = Math.min(100, age);
          reasons.push("fifo_layer");
        }
        breakdown.FIFO_FEFO = fifoScore * (policy.weightFifoFefo / 100);

        const sameBatch =
          (preferredBatch && batchNo === preferredBatch) ||
          (profileBatchConstraint && batchNo === profileBatchConstraint);
        breakdown.SAME_BATCH = sameBatch
          ? policy.weightSameBatch
          : policy.sameBatchFirst
            ? 0
            : policy.weightSameBatch * 0.2;
        if (sameBatch) reasons.push("same_batch");

        let fullCase = 0;
        if (policy.fullCaseFirst && caseQty) {
          if (qty >= caseQty && qty % caseQty === 0) {
            fullCase = policy.weightFullCase;
            reasons.push("full_case");
          } else if (qty >= caseQty) {
            fullCase = policy.weightFullCase * 0.5;
            reasons.push("partial_case_ok");
          }
        } else if (policy.fullCaseFirst && !caseQty) {
          warnings.push("case_quantity_unknown_not_guessed");
        }
        breakdown.FULL_CASE = fullCase;

        const sourceEmpty =
          Number(row.quantity) <= qty ? policy.weightSourceEmpty : 0;
        breakdown.SOURCE_EMPTY = sourceEmpty;
        if (sourceEmpty > 0) reasons.push("source_clear");

        breakdown.FEW_SOURCES = policy.preferFewSources
          ? policy.weightFewSources
          : 0;

        const sameAisle =
          target && String(row.aisle) === String(target.aisle) ? 1 : 0;
        const sameZone =
          target && Number(row.zone) === Number(target.zone) ? 0.5 : 0;
        const dist = (sameAisle + sameZone) * policy.weightDistance;
        breakdown.DISTANCE = dist;
        if (sameAisle) reasons.push("same_aisle");

        breakdown.CONGESTION = policy.weightCongestion * 0.5;
        breakdown.CAPACITY_FIT = policy.weightCapacityFit;

        const total = Object.values(breakdown).reduce((a, b) => a + b, 0);
        candidates.push({
          sourceLocationId: Number(row.location_id),
          locationCode: String(row.location_code),
          inventoryRelationId: relationId,
          agingLayerId: layer.id,
          batchNo,
          quantity: qty,
          availableQuantity: layerQty,
          totalScore: total,
          scoreBreakdown: breakdown,
          distanceQuality: sameAisle + sameZone,
          reasons,
          warnings,
        });
      }
    }

    candidates.sort(
      (a, b) =>
        b.totalScore - a.totalScore ||
        a.sourceLocationId - b.sourceLocationId ||
        (a.agingLayerId ?? 0) - (b.agingLayerId ?? 0),
    );
    return candidates.slice(0, policy.topN);
  }

  private listLayers(
    relationId: number,
    strategy: ReplenishmentAgingStrategy,
  ): Array<{
    id: number | null;
    remaining: number;
    receivedAt: string | null;
    expiryDate: string | null;
  }> {
    const order =
      strategy === "FEFO"
        ? `ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, received_at ASC, id ASC`
        : `ORDER BY CASE WHEN received_at IS NULL THEN 1 ELSE 0 END, received_at ASC, id ASC`;
    try {
      const rows = this.db
        .prepare(
          `SELECT id, remaining_quantity, received_at, expiry_date
           FROM inventory_aging_layers
           WHERE inventory_relation_id = ?
             AND remaining_quantity > 0
           ${order}`,
        )
        .all(relationId) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        id: Number(r.id),
        remaining: Number(r.remaining_quantity),
        receivedAt: r.received_at == null ? null : String(r.received_at),
        expiryDate: r.expiry_date == null ? null : String(r.expiry_date),
      }));
    } catch {
      return [];
    }
  }

  private adjustCaseQuantity(
    need: number,
    productId: number,
    profile: PickingFaceProfile,
    policy: ReplenishmentPolicy,
    capacityRemaining: number | null,
    sourceAvailable: number,
  ): number {
    let qty = Math.max(0, Number(need) || 0);
    const caseQty =
      profile.caseQuantity && profile.caseQuantity > 0
        ? profile.caseQuantity
        : this.unitsPerCarton(productId);
    if (policy.fullCaseFirst && caseQty && caseQty > 0 && qty >= caseQty) {
      const rounded = Math.floor(qty / caseQty) * caseQty;
      if (rounded > 0) qty = rounded;
    }
    if (profile.preferredReplenishmentQuantity) {
      qty = Math.min(qty, profile.preferredReplenishmentQuantity);
    }
    const caps = [
      qty,
      Math.max(0, Number(sourceAvailable) || 0),
      Math.max(0, Number(profile.maximumQuantity) || 0),
    ];
    if (capacityRemaining != null && Number.isFinite(capacityRemaining)) {
      caps.push(Math.max(0, capacityRemaining));
    }
    const result = Math.max(0, Math.min(...caps.filter((n) => Number.isFinite(n))));
    return Number.isFinite(result) ? result : 0;
  }

  private buildSuggestions(input: {
    warehouseId: number;
    policy: ReplenishmentPolicy;
    triggerType?: ReplenishmentTriggerType | undefined;
    productId?: number | undefined;
    profileId?: number | undefined;
    zone?: number | undefined;
  }): Array<{
    profile: PickingFaceProfile;
    demand: ReturnType<ReplenishmentDemandService["computeDemand"]>;
    candidates: SourceCandidateScore[];
    suggestedQuantity: number;
    priority: { code: string; score: number };
    capacityWarnings: string[];
  }> {
    let profiles = this.policies.listProfiles(input.warehouseId).filter((p) => p.active);
    if (input.productId) {
      profiles = profiles.filter((p) => p.productId === input.productId);
    }
    if (input.profileId) {
      profiles = profiles.filter((p) => p.id === input.profileId);
    }
    if (input.zone != null) {
      profiles = profiles.filter((p) => {
        const loc = this.db
          .prepare(`SELECT zone FROM locations WHERE id = ?`)
          .get(p.locationId) as { zone: number } | undefined;
        return loc && Number(loc.zone) === input.zone;
      });
    }

    const out: Array<{
      profile: PickingFaceProfile;
      demand: ReturnType<ReplenishmentDemandService["computeDemand"]>;
      candidates: SourceCandidateScore[];
      suggestedQuantity: number;
      priority: { code: string; score: number };
      capacityWarnings: string[];
    }> = [];

    for (const profile of profiles) {
      const demand = this.demand.computeDemand({
        warehouseId: input.warehouseId,
        profile,
        policy: input.policy,
        preferredTrigger: input.triggerType,
      });
      if (demand.replenishmentNeed <= 0) continue;

      const cap = this.remainingTargetCapacity(
        profile.locationId,
        input.policy,
        0,
      );
      const candidates = this.scoreSourceCandidates({
        warehouseId: input.warehouseId,
        productId: profile.productId,
        targetLocationId: profile.locationId,
        need: demand.replenishmentNeed,
        policy: input.policy,
        preferredBatch: profile.batchConstraint,
        profileBatchConstraint: profile.batchConstraint,
      });
      const sourceAvail = candidates.reduce((s, c) => s + c.availableQuantity, 0);
      const suggested = this.adjustCaseQuantity(
        demand.replenishmentNeed,
        profile.productId,
        profile,
        input.policy,
        cap.remaining,
        sourceAvail,
      );
      if (suggested <= 0) continue;

      const abc = this.abcClass(input.warehouseId, profile.productId);
      const priority = this.demand.priorityFor(demand, abc);
      out.push({
        profile,
        demand: { ...demand, replenishmentNeed: suggested },
        candidates: candidates.map((c) => ({
          ...c,
          quantity: Math.min(c.quantity, suggested),
        })),
        suggestedQuantity: suggested,
        priority,
        capacityWarnings: cap.warnings,
      });
    }
    return out;
  }

  preview(input: {
    warehouseId: number;
    triggerType?: ReplenishmentTriggerType | undefined;
    productId?: number | undefined;
    profileId?: number | undefined;
    zone?: number | undefined;
    createdBy?: string | null | undefined;
    clientEventId?: string | null | undefined;
  }): ReplenishmentPreviewResult {
    const policy = this.policies.getActivePolicy(input.warehouseId);
    const hashPayload = {
      warehouseId: input.warehouseId,
      triggerType: input.triggerType ?? "MIN_MAX",
      productId: input.productId ?? null,
      profileId: input.profileId ?? null,
      zone: input.zone ?? null,
      policyId: policy.id,
      policyVersion: policy.version,
    };
    const inputHash = stableInputHash(hashPayload);
    const snapshot = this.inventorySnapshotRevision(input.warehouseId);
    const suggestions = this.buildSuggestions({
      warehouseId: input.warehouseId,
      policy,
      triggerType: input.triggerType,
      productId: input.productId,
      profileId: input.profileId,
      zone: input.zone,
    });

    const ts = nowIso();
    const expiresAt = new Date(
      Date.now() + policy.recommendationTtlSeconds * 1000,
    ).toISOString();
    const runNo = this.nextRunNo();

    const totalNeed = suggestions.reduce(
      (s, x) => s + Number(x.suggestedQuantity || 0),
      0,
    );

    const runId = this.db.transaction(() => {
      const run = this.db
        .prepare(
          `INSERT INTO replenishment_runs (
             run_no, warehouse_id, policy_id, policy_version, mode, status,
             trigger_type, scope_type, scope_json, input_hash,
             inventory_snapshot_revision, suggestion_count, task_count,
             total_need_quantity, client_event_id, created_by, created_at, expires_at
           ) VALUES (
             @runNo, @warehouseId, @policyId, @policyVersion, 'preview', 'preview',
             @triggerType, 'warehouse', @scopeJson, @inputHash,
             @snapshot, @suggestionCount, 0, @totalNeed,
             @clientEventId, @createdBy, @createdAt, @expiresAt
           )`,
        )
        .run({
          runNo,
          warehouseId: input.warehouseId,
          policyId: policy.id,
          policyVersion: policy.version,
          triggerType: input.triggerType ?? "MIN_MAX",
          scopeJson: JSON.stringify(hashPayload),
          inputHash,
          snapshot,
          suggestionCount: suggestions.length,
          totalNeed: Number.isFinite(totalNeed) ? totalNeed : 0,
          clientEventId: input.clientEventId ?? null,
          createdBy: input.createdBy ?? null,
          createdAt: ts,
          expiresAt,
        });
      const id = Number(run.lastInsertRowid);

      for (const s of suggestions) {
        const needVal = [s.suggestedQuantity, s.demand.replenishmentNeed, 0]
          .map((v) => Number(v))
          .find((v) => Number.isFinite(v) && v >= 0) ?? 0;
        const bind = [
          id,
          input.warehouseId,
          s.profile.id,
          s.profile.productId,
          s.profile.locationId,
          s.demand.triggerType,
          s.priority.code,
          s.priority.score,
          s.demand.onHandPicking,
          s.demand.reservedPicking,
          s.demand.availablePicking,
          s.demand.openDemand,
          s.demand.waveDemand,
          s.demand.activeReplenishmentIn,
          s.demand.activeReplenishmentOut,
          s.demand.projectedAvailable,
          needVal,
          s.demand.targetQuantity,
          needVal,
          s.demand.minimumQuantity,
          s.demand.maximumQuantity,
          s.demand.safetyStockQuantity,
          JSON.stringify(s.demand.reasons ?? []),
          JSON.stringify([
            ...(s.demand.warnings ?? []),
            ...(s.capacityWarnings ?? []),
          ]),
          JSON.stringify({
            openDemand: s.demand.openDemand,
            waveDemand: s.demand.waveDemand,
          }),
          ts,
        ];
        if (bind.some((v) => v === undefined || v === null || Number.isNaN(v as number))) {
          throw new ValidationError(
            `replenishment_bind_bad:${JSON.stringify(bind)}`,
          );
        }
        const sug = this.db
          .prepare(
            `INSERT INTO replenishment_suggestions (
               run_id, warehouse_id, profile_id, product_id, target_location_id,
               trigger_type, priority_code, priority_score,
               on_hand_picking, reserved_picking, available_picking,
               open_demand, wave_demand, active_replenishment_in, active_replenishment_out,
               projected_available, replenishment_need, target_quantity, suggested_quantity,
               minimum_quantity, maximum_quantity, safety_stock_quantity,
               reasons_json, warnings_json, demand_breakdown_json, selected, created_at
             ) VALUES (
               ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?
             )`,
          )
          .run(...bind);
        const suggestionId = Number(sug.lastInsertRowid);
        let rank = 1;
        for (const c of s.candidates) {
          this.db
            .prepare(
              `INSERT INTO replenishment_source_candidates (
                 run_id, suggestion_id, rank, source_location_id, inventory_relation_id,
                 aging_layer_id, batch_no, quantity, available_quantity, total_score,
                 score_breakdown_json, distance_quality, reasons_json, warnings_json, created_at
               ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              id,
              suggestionId,
              rank++,
              c.sourceLocationId,
              c.inventoryRelationId,
              c.agingLayerId,
              c.batchNo,
              c.quantity,
              c.availableQuantity,
              c.totalScore,
              JSON.stringify(c.scoreBreakdown),
              c.distanceQuality,
              JSON.stringify(c.reasons),
              JSON.stringify(c.warnings),
              ts,
            );
        }
      }

      this.db
        .prepare(
          `INSERT INTO replenishment_events (
             task_id, run_id, event_type, payload_json, device_id, client_event_id, operator_id, created_at
           ) VALUES (NULL, ?, 'preview', ?, NULL, ?, ?, ?)`,
        )
        .run(
          id,
          JSON.stringify({ suggestionCount: suggestions.length, inputHash }),
          input.clientEventId ?? null,
          input.createdBy ?? null,
          ts,
        );

      return id;
    })();

    const suggestionRows = this.listSuggestionsForRun(runId);
    return {
      runId,
      runNo,
      inputHash,
      mode: "preview",
      status: "preview",
      suggestions: suggestionRows,
      expiresAt,
    };
  }

  listSuggestionsForRun(runId: number): Array<Record<string, unknown>> {
    const suggestions = this.db
      .prepare(
        `SELECT s.*, p.reference AS product_reference, l.location_code AS target_location_code
         FROM replenishment_suggestions s
         JOIN products p ON p.id = s.product_id
         JOIN locations l ON l.id = s.target_location_id
         WHERE s.run_id = ?
         ORDER BY s.priority_score DESC, s.id`,
      )
      .all(runId) as Array<Record<string, unknown>>;

    return suggestions.map((s) => {
      const candidates = this.db
        .prepare(
          `SELECT c.*, loc.location_code AS source_location_code
           FROM replenishment_source_candidates c
           JOIN locations loc ON loc.id = c.source_location_id
           WHERE c.suggestion_id = ?
           ORDER BY c.rank`,
        )
        .all(Number(s.id)) as Array<Record<string, unknown>>;
      return { ...s, candidates };
    });
  }

  commit(input: {
    warehouseId: number;
    runId?: number | undefined;
    triggerType?: ReplenishmentTriggerType | undefined;
    productId?: number | undefined;
    profileId?: number | undefined;
    suggestionIds?: number[] | undefined;
    createdBy?: string | null | undefined;
    clientEventId?: string | null | undefined;
  }): ReplenishmentCommitResult {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(
          `SELECT id, run_no, input_hash, suggestion_count FROM replenishment_runs
           WHERE client_event_id = ? AND mode = 'commit'`,
        )
        .get(input.clientEventId) as
        | { id: number; run_no: string; input_hash: string; suggestion_count: number }
        | undefined;
      if (dup) {
        const tasks = this.db
          .prepare(`SELECT id FROM replenishment_tasks WHERE run_id = ?`)
          .all(dup.id) as Array<{ id: number }>;
        return {
          runId: dup.id,
          runNo: dup.run_no,
          inputHash: String(dup.input_hash),
          taskIds: tasks.map((t) => t.id),
          suggestionCount: dup.suggestion_count,
          duplicate: true,
        };
      }
    }

    const policy = this.policies.getActivePolicy(input.warehouseId);
    let previewSuggestions: Array<Record<string, unknown>>;
    let previewRunId = input.runId ?? null;
    let inputHash: string;
    let snapshot: string;

    if (previewRunId) {
      const run = this.db
        .prepare(`SELECT * FROM replenishment_runs WHERE id = ?`)
        .get(previewRunId) as Record<string, unknown> | undefined;
      if (!run) throw new ValidationError("replenishment_snapshot_expired");
      if (String(run.status) === "expired") {
        throw new ValidationError("replenishment_snapshot_expired");
      }
      if (run.expires_at && String(run.expires_at) < nowIso()) {
        this.db
          .prepare(`UPDATE replenishment_runs SET status = 'expired' WHERE id = ?`)
          .run(previewRunId);
        throw new ValidationError("replenishment_snapshot_expired");
      }
      const currentSnap = this.inventorySnapshotRevision(input.warehouseId);
      if (
        run.inventory_snapshot_revision &&
        String(run.inventory_snapshot_revision) !== currentSnap
      ) {
        throw new ValidationError("replenishment_snapshot_expired");
      }
      inputHash = String(run.input_hash);
      snapshot = currentSnap;
      previewSuggestions = this.listSuggestionsForRun(previewRunId);
      if (input.suggestionIds?.length) {
        const allow = new Set(input.suggestionIds);
        previewSuggestions = previewSuggestions.filter((s) =>
          allow.has(Number(s.id)),
        );
      }
    } else {
      const preview = this.preview({
        warehouseId: input.warehouseId,
        triggerType: input.triggerType,
        productId: input.productId,
        profileId: input.profileId,
        createdBy: input.createdBy,
      });
      previewRunId = preview.runId;
      inputHash = preview.inputHash;
      snapshot = this.inventorySnapshotRevision(input.warehouseId);
      previewSuggestions = preview.suggestions;
    }

    if (previewSuggestions.length === 0) {
      throw new ValidationError("replenishment_no_suggestions");
    }

    const ts = nowIso();
    const expiresHold = new Date(Date.now() + 8 * 3600 * 1000).toISOString();
    const commitRunNo = this.nextRunNo();

    return this.db.transaction(() => {
      const commitRun = this.db
        .prepare(
          `INSERT INTO replenishment_runs (
             run_no, warehouse_id, policy_id, policy_version, mode, status,
             trigger_type, scope_type, scope_json, input_hash,
             inventory_snapshot_revision, suggestion_count, task_count,
             total_need_quantity, client_event_id, created_by, created_at, committed_at
           ) VALUES (?,?,?,?, 'commit', 'committed', ?, 'warehouse', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          commitRunNo,
          input.warehouseId,
          policy.id,
          policy.version,
          String(previewSuggestions[0]?.trigger_type ?? input.triggerType ?? "MIN_MAX"),
          JSON.stringify({ previewRunId, suggestionIds: previewSuggestions.map((s) => s.id) }),
          inputHash,
          snapshot,
          previewSuggestions.length,
          0,
          previewSuggestions.reduce(
            (sum, s) => sum + Number(s.suggested_quantity ?? 0),
            0,
          ),
          input.clientEventId ?? null,
          input.createdBy ?? null,
          ts,
          ts,
        );
      const commitRunId = Number(commitRun.lastInsertRowid);
      const taskIds: number[] = [];

      for (const sug of previewSuggestions) {
        // Recalculate need/source under lock
        const profile = this.policies.getProfile(Number(sug.profile_id));
        const demand = this.demand.computeDemand({
          warehouseId: input.warehouseId,
          profile,
          policy,
          preferredTrigger: String(sug.trigger_type) as ReplenishmentTriggerType,
        });
        if (demand.replenishmentNeed <= 0) continue;

        const activeDup = this.db
          .prepare(
            `SELECT id FROM replenishment_tasks
             WHERE product_id = ? AND target_location_id = ?
               AND status IN ('ready','assigned','in_progress','partially_completed','draft')
             LIMIT 1`,
          )
          .get(profile.productId, profile.locationId) as { id: number } | undefined;
        if (activeDup) {
          this.writeException(
            null,
            commitRunId,
            "replenishment_task_duplicate",
            "warning",
            `Active task ${activeDup.id} exists`,
          );
          continue;
        }

        const cap = this.remainingTargetCapacity(profile.locationId, policy, 0);
        const candidates = this.scoreSourceCandidates({
          warehouseId: input.warehouseId,
          productId: profile.productId,
          targetLocationId: profile.locationId,
          need: demand.replenishmentNeed,
          policy,
          preferredBatch: profile.batchConstraint,
          profileBatchConstraint: profile.batchConstraint,
        });
        if (candidates.length === 0) {
          this.writeException(
            null,
            commitRunId,
            "replenishment_source_inventory_insufficient",
            "error",
            "No eligible source",
          );
          continue;
        }

        const sourceAvail = candidates.reduce((s, c) => s + c.availableQuantity, 0);
        let qty = this.adjustCaseQuantity(
          demand.replenishmentNeed,
          profile.productId,
          profile,
          policy,
          cap.remaining,
          sourceAvail,
        );
        if (qty <= 0) {
          this.writeException(
            null,
            commitRunId,
            "replenishment_target_capacity_insufficient",
            "error",
            "Capacity or source insufficient",
          );
          continue;
        }

        // Cap by maximum including concurrent capacity reservations
        if (cap.remaining != null) qty = Math.min(qty, cap.remaining);
        qty = Math.floor(Number(qty));
        if (!Number.isFinite(qty) || qty <= 0) continue;

        const priority = this.demand.priorityFor(
          demand,
          this.abcClass(input.warehouseId, profile.productId),
        );
        const taskNo = this.nextTaskNo();
        const taskIns = this.db
          .prepare(
            `INSERT INTO replenishment_tasks (
               task_no, warehouse_id, run_id, suggestion_id, profile_id,
               product_id, target_location_id, trigger_type, status,
               priority_code, priority_score, suggested_quantity, completed_quantity,
               remaining_quantity, aging_strategy, preferred_batch_no,
               policy_id, policy_version, created_by, created_at, updated_at
             ) VALUES (?,?,?,?,?, ?,?,?, 'ready', ?,?,?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            taskNo,
            input.warehouseId,
            commitRunId,
            Number(sug.id),
            profile.id,
            profile.productId,
            profile.locationId,
            demand.triggerType,
            priority.code,
            priority.score,
            qty,
            qty,
            policy.agingStrategy,
            profile.batchConstraint,
            policy.id,
            policy.version,
            input.createdBy ?? null,
            ts,
            ts,
          );
        const taskId = Number(taskIns.lastInsertRowid);
        taskIds.push(taskId);

        this.db
          .prepare(
            `UPDATE replenishment_suggestions SET selected = 1, task_id = ? WHERE id = ?`,
          )
          .run(taskId, Number(sug.id));

        // Allocate source holds across top candidates
        let remaining = qty;
        for (const c of candidates) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, c.availableQuantity);
          if (take <= 0) continue;
          // Re-check availability under lock
          const rel = this.db
            .prepare(`SELECT quantity FROM product_locations WHERE id = ?`)
            .get(c.inventoryRelationId) as { quantity: number } | undefined;
          if (!rel) continue;
          const avail = this.demand.sourceAvailable(
            c.inventoryRelationId,
            Number(rel.quantity),
          );
          const holdQty = Math.min(take, avail);
          if (holdQty <= 0) continue;

          this.db
            .prepare(
              `INSERT INTO replenishment_allocations (
                 warehouse_id, task_id, suggestion_id, inventory_relation_id, aging_layer_id,
                 source_location_id, product_id, batch_no, held_quantity, remaining_held_quantity,
                 status, lease_token, expires_at, created_at
               ) VALUES (?,?,?,?,?, ?,?,?,?,?, 'active', ?, ?, ?)`,
            )
            .run(
              input.warehouseId,
              taskId,
              Number(sug.id),
              c.inventoryRelationId,
              c.agingLayerId,
              c.sourceLocationId,
              profile.productId,
              c.batchNo,
              holdQty,
              holdQty,
              newLeaseToken(),
              expiresHold,
              ts,
            );
          remaining -= holdQty;
        }

        if (remaining > 0) {
          // Could not fully hold — shrink task
          const held = qty - remaining;
          if (held <= 0) {
            this.db
              .prepare(
                `UPDATE replenishment_tasks SET status = 'blocked', updated_at = ? WHERE id = ?`,
              )
              .run(ts, taskId);
            this.writeException(
              taskId,
              commitRunId,
              "replenishment_source_inventory_insufficient",
              "error",
              "Could not hold source stock",
            );
            continue;
          }
          this.db
            .prepare(
              `UPDATE replenishment_tasks
               SET suggested_quantity = ?, remaining_quantity = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(held, held, ts, taskId);
          qty = held;
        }

        // Target capacity reservation
        this.db
          .prepare(
            `INSERT INTO replenishment_capacity_reservations (
               warehouse_id, location_id, task_id, run_id,
               reserved_units, reserved_weight_g, reserved_volume_cm3,
               lease_token, expires_at, created_at
             ) VALUES (?,?,?,?, ?, 0, 0, ?, ?, ?)`,
          )
          .run(
            input.warehouseId,
            profile.locationId,
            taskId,
            commitRunId,
            qty,
            newLeaseToken(),
            expiresHold,
            ts,
          );

        this.db
          .prepare(
            `INSERT INTO replenishment_events (
               task_id, run_id, event_type, payload_json, device_id, client_event_id, operator_id, created_at
             ) VALUES (?, ?, 'commit', ?, NULL, ?, ?, ?)`,
          )
          .run(
            taskId,
            commitRunId,
            JSON.stringify({ quantity: qty }),
            input.clientEventId ?? null,
            input.createdBy ?? null,
            ts,
          );
      }

      this.db
        .prepare(
          `UPDATE replenishment_runs SET task_count = ?, total_need_quantity = (
             SELECT COALESCE(SUM(suggested_quantity), 0) FROM replenishment_tasks WHERE run_id = ?
           ) WHERE id = ?`,
        )
        .run(taskIds.length, commitRunId, commitRunId);

      return {
        runId: commitRunId,
        runNo: commitRunNo,
        inputHash,
        taskIds,
        suggestionCount: taskIds.length,
        duplicate: false,
      };
    })();
  }

  private writeException(
    taskId: number | null,
    runId: number | null,
    code: string,
    severity: "info" | "warning" | "error" | "critical",
    message: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO replenishment_exceptions (
           task_id, run_id, exception_code, severity, message, details_json, created_at
         ) VALUES (?,?,?,?,?,NULL,?)`,
      )
      .run(taskId, runId, code, severity, message, nowIso());
  }

  waveShortageCheck(input: {
    warehouseId: number;
    waveId: number;
  }): {
    blocked: boolean;
    strategy: string;
    suggestionsPreview: ReplenishmentPreviewResult | null;
  } {
    const policy = this.policies.getActivePolicy(input.warehouseId);
    const preview = this.preview({
      warehouseId: input.warehouseId,
      triggerType: "WAVE_DRIVEN",
      createdBy: `wave:${input.waveId}`,
    });
    const hasNeed = preview.suggestions.some(
      (s) => Number(s.suggested_quantity) > 0,
    );
    const blocked =
      hasNeed && policy.waveShortageStrategy === "BLOCK_WAVE_UNTIL_REPLENISHED";
    return {
      blocked,
      strategy: policy.waveShortageStrategy,
      suggestionsPreview: hasNeed ? preview : null,
    };
  }

  compareDirectPickVsReplenish(input: {
    warehouseId: number;
    productId: number;
    profileId: number;
  }): Record<string, unknown> {
    const policy = this.policies.getActivePolicy(input.warehouseId);
    const profile = this.policies.getProfile(input.profileId);
    const demand = this.demand.computeDemand({
      warehouseId: input.warehouseId,
      profile,
      policy,
      preferredTrigger: "ORDER_DRIVEN",
    });
    const candidates = this.scoreSourceCandidates({
      warehouseId: input.warehouseId,
      productId: input.productId,
      targetLocationId: profile.locationId,
      need: Math.max(1, demand.replenishmentNeed || demand.openDemand),
      policy,
    });
    return {
      allowReserveDirectPick: policy.allowReserveDirectPick,
      pickingFaceProjected: demand.projectedAvailable,
      openDemand: demand.openDemand,
      replenishOption: {
        need: demand.replenishmentNeed,
        estimatedTasks: demand.replenishmentNeed > 0 ? 1 : 0,
        topSources: candidates.slice(0, 3),
        reasons: ["replenish_then_pick_from_face"],
      },
      directReservePickOption: {
        allowed: policy.allowReserveDirectPick,
        sources: candidates.slice(0, 3),
        reasons: ["pick_from_reserve_without_replenish"],
        note: "Does not force all orders to picking face only",
      },
    };
  }
}
