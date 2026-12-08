import { createHash, randomBytes } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { AvailabilityService } from "../allocation/AvailabilityService.js";
import { rankAndAllocate } from "../allocation/AllocationEngine.js";
import type { AllocationStrategyCode } from "../allocation/allocationTypes.js";
import { assertNotLegacyReallocationBypass } from "./legacyReallocationGuard.js";
import type {
  CreateReallocationRequestInput,
  ReallocationPreviewResult,
  ReallocationStrategyCode,
} from "./reallocationTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function mapStrategy(code: ReallocationStrategyCode): Exclude<AllocationStrategyCode, "MANUAL"> {
  if (code === "SAME_BATCH_FIRST" || code === "NEAREST_ROUTE" || code === "MANUAL") return "COMPOSITE";
  if (code === "FEFO") return "FEFO";
  if (code === "FIFO") return "FIFO";
  if (code === "MIN_SPLIT") return "MIN_SPLIT";
  if (code === "LOCATION_PRIORITY") return "LOCATION_PRIORITY";
  return "COMPOSITE";
}

/**
 * Stage 19.6 dynamic reallocation: request → preview → apply with execution patch.
 * Never mutates on_hand / revision / inventory_transactions / shipped_quantity.
 */
export class DynamicReallocationService {
  private readonly availability: AvailabilityService;

  constructor(private readonly db: SqliteDatabase) {
    this.availability = new AvailabilityService(db);
  }

  private nextNo(table: "reallocation_request_sequences" | "reallocation_run_sequences", prefix: string): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO ${table} (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (this.db.prepare(`SELECT last_seq AS s FROM ${table} WHERE day = ?`).get(day) as { s: number }).s;
    return `${prefix}-${day}-${String(seq).padStart(6, "0")}`;
  }

  private writeEvent(
    requestId: number,
    eventType: string,
    actor: string | null,
    message: string | null,
    metadata?: Record<string, unknown>,
    runId?: number | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO reallocation_events (request_id, run_id, event_type, actor, message, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(requestId, runId ?? null, eventType, actor, message, metadata ? JSON.stringify(metadata) : null, nowIso());
  }

  /**
   * recovery_required = item_required - valid_picked - accepted_short_effective - existing_replacement
   * For short recovery: typically = short_quantity - recovered_quantity (effective short).
   */
  computeRecoveryRequired(input: {
    pickingTaskItemId?: number | null;
    waveItemId?: number | null;
    originalAllocationId: number;
  }): number {
    let required = 0;
    let picked = 0;
    let short = 0;
    let recovered = 0;

    if (input.pickingTaskItemId != null) {
      const item = this.db
        .prepare(`SELECT * FROM picking_task_items WHERE id = ?`)
        .get(input.pickingTaskItemId) as Record<string, unknown> | undefined;
      if (!item) throw new NotFoundError("PICKING_TASK_ITEM_NOT_FOUND");
      required = Number(item.required_quantity);
      picked = Number(item.picked_quantity);
      short = Number(item.short_quantity);
      recovered = Number(item.recovered_quantity ?? 0);
    } else if (input.waveItemId != null) {
      const item = this.db
        .prepare(`SELECT * FROM picking_wave_task_items WHERE id = ?`)
        .get(input.waveItemId) as Record<string, unknown> | undefined;
      if (!item) throw new NotFoundError("WAVE_ITEM_NOT_FOUND");
      required = Number(item.required_quantity);
      picked = Number(item.picked_quantity);
      short = Number(item.short_quantity);
      recovered = Number(item.recovered_quantity ?? 0);
    } else {
      const alloc = this.db
        .prepare(`SELECT quantity FROM outbound_allocations WHERE id = ?`)
        .get(input.originalAllocationId) as { quantity: number } | undefined;
      if (!alloc) throw new NotFoundError("ALLOCATION_NOT_FOUND");
      required = Number(alloc.quantity);
    }

    const existingReplacement = this.db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) AS q FROM outbound_allocations
         WHERE replacement_of_allocation_id = ? AND status = 'active'`,
      )
      .get(input.originalAllocationId) as { q: number };

    // Prefer effective short as recovery target when short was reported.
    const effectiveShort = Math.max(0, short - recovered);
    if (effectiveShort > 0) {
      return Math.max(0, effectiveShort - existingReplacement.q);
    }

    const remainingUnpicked = Math.max(0, required - picked - short);
    return Math.max(0, remainingUnpicked - existingReplacement.q);
  }

  createRequest(input: CreateReallocationRequestInput): { requestId: number; requestNo: string } {
    assertNotLegacyReallocationBypass(input.source ?? "reallocation_request");
    const orderId = validatePositiveInt("outboundOrderId", input.outboundOrderId);
    const lineId = validatePositiveInt("outboundOrderLineId", input.outboundOrderLineId);
    const allocationId = validatePositiveInt("originalAllocationId", input.originalAllocationId);

    const allowedSources = new Set([
      "short_pick",
      "location_empty",
      "stock_damaged",
      "batch_mismatch",
      "location_blocked",
      "reservation_invalid",
      "allocation_conflict",
      "inventory_revision_changed",
      "manual_supervisor_request",
      "wave_shortage",
    ]);
    if (!allowedSources.has(input.sourceType)) {
      throw new ValidationError("INVALID_SOURCE_TYPE");
    }
    // Wrong-scan style sources are not accepted as auto triggers from scanner errors.
    if (input.sourceType === "short_pick" && input.pickingTaskItemId == null && input.waveItemId == null) {
      throw new ValidationError("SHORT_PICK_REQUIRES_ITEM");
    }
    if (input.sourceType === "wave_shortage" && input.waveItemId == null) {
      throw new ValidationError("WAVE_SHORTAGE_REQUIRES_ITEM");
    }

    const run = this.db.transaction(() => {
      // Idempotent: return existing open request for same item
      if (input.pickingTaskItemId != null) {
        const existing = this.db
          .prepare(
            `SELECT id, request_no FROM reallocation_requests
             WHERE picking_task_item_id = ?
               AND status IN ('open','searching','candidate_ready','awaiting_decision','approved','partially_approved')
             LIMIT 1`,
          )
          .get(input.pickingTaskItemId) as { id: number; request_no: string } | undefined;
        if (existing) return { requestId: existing.id, requestNo: existing.request_no };
      }
      if (input.waveItemId != null) {
        const existing = this.db
          .prepare(
            `SELECT id, request_no FROM reallocation_requests
             WHERE wave_item_id = ?
               AND status IN ('open','searching','candidate_ready','awaiting_decision','approved','partially_approved')
             LIMIT 1`,
          )
          .get(input.waveItemId) as { id: number; request_no: string } | undefined;
        if (existing) return { requestId: existing.id, requestNo: existing.request_no };
      }

      const alloc = this.db
        .prepare(`SELECT * FROM outbound_allocations WHERE id = ?`)
        .get(allocationId) as Record<string, unknown> | undefined;
      if (!alloc) throw new NotFoundError("ALLOCATION_NOT_FOUND");
      if (Number(alloc.order_id) !== orderId || Number(alloc.order_line_id) !== lineId) {
        throw new ValidationError("ALLOCATION_ORDER_MISMATCH");
      }

      const recovery = this.computeRecoveryRequired({
        pickingTaskItemId: input.pickingTaskItemId ?? null,
        waveItemId: input.waveItemId ?? null,
        originalAllocationId: allocationId,
      });
      if (recovery <= 0) throw new ValidationError("recovery_quantity_mismatch");

      const order = this.db
        .prepare(`SELECT warehouse_id, status FROM outbound_orders WHERE id = ?`)
        .get(orderId) as { warehouse_id: number | null; status: string } | undefined;
      if (!order?.warehouse_id) throw new ValidationError("ORDER_MISSING_WAREHOUSE");

      const ts = nowIso();
      const requestNo = this.nextNo("reallocation_request_sequences", "REALLOC");
      const res = this.db
        .prepare(
          `INSERT INTO reallocation_requests (
             request_no, source_type, source_id, outbound_order_id, outbound_order_line_id,
             picking_task_id, picking_task_item_id, wave_id, wave_item_id,
             original_allocation_id, original_reservation_id, product_id, warehouse_id,
             original_location_id, original_batch_no, required_recovery_quantity,
             allow_batch_substitution, status, reason_code, strategy_code,
             requested_by, requested_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          requestNo,
          input.sourceType,
          input.sourceId ?? null,
          orderId,
          lineId,
          input.pickingTaskId ?? null,
          input.pickingTaskItemId ?? null,
          input.waveId ?? null,
          input.waveItemId ?? null,
          allocationId,
          alloc.reservation_id != null ? Number(alloc.reservation_id) : null,
          Number(alloc.product_id),
          order.warehouse_id,
          alloc.location_id != null ? Number(alloc.location_id) : null,
          alloc.batch_no != null ? String(alloc.batch_no) : null,
          recovery,
          input.allowBatchSubstitution ? 1 : 0,
          input.reasonCode ?? null,
          input.strategyCode ?? "SAME_BATCH_FIRST",
          input.actor ?? null,
          ts,
          ts,
          ts,
        );
      const requestId = Number(res.lastInsertRowid);
      this.writeEvent(requestId, "reallocation_requested", input.actor ?? null, "Request created", {
        recovery,
        sourceType: input.sourceType,
      });
      return { requestId, requestNo };
    });
    return run();
  }

  getRequest(requestId: number): Record<string, unknown> {
    const row = this.db
      .prepare(`SELECT * FROM reallocation_requests WHERE id = ?`)
      .get(validatePositiveInt("requestId", requestId)) as Record<string, unknown> | undefined;
    if (!row) throw new NotFoundError("REALLOCATION_REQUEST_NOT_FOUND");
    return row;
  }

  getDetail(requestId: number): Record<string, unknown> {
    const request = this.getRequest(requestId);
    const runs = this.db
      .prepare(`SELECT * FROM reallocation_runs WHERE request_id = ? ORDER BY id DESC`)
      .all(requestId) as Array<Record<string, unknown>>;
    const latestRun = runs[0] ?? null;
    const candidates = latestRun
      ? (this.db
          .prepare(`SELECT * FROM reallocation_candidates WHERE run_id = ? ORDER BY candidate_rank, id`)
          .all(Number(latestRun.id)) as Array<Record<string, unknown>>)
      : [];
    const decisions = this.db
      .prepare(`SELECT * FROM reallocation_decisions WHERE request_id = ? ORDER BY id DESC`)
      .all(requestId) as Array<Record<string, unknown>>;
    const links = this.db
      .prepare(`SELECT * FROM reallocation_links WHERE request_id = ? ORDER BY id`)
      .all(requestId) as Array<Record<string, unknown>>;
    const patches = this.db
      .prepare(`SELECT * FROM execution_patch_sets WHERE request_id = ? ORDER BY id DESC`)
      .all(requestId) as Array<Record<string, unknown>>;
    const events = this.db
      .prepare(`SELECT * FROM reallocation_events WHERE request_id = ? ORDER BY id DESC LIMIT 200`)
      .all(requestId) as Array<Record<string, unknown>>;
    const recoveryRequired = this.computeRecoveryRequired({
      pickingTaskItemId: request.picking_task_item_id != null ? Number(request.picking_task_item_id) : null,
      waveItemId: request.wave_item_id != null ? Number(request.wave_item_id) : null,
      originalAllocationId: Number(request.original_allocation_id),
    });
    return {
      request,
      recoveryRequired,
      runs,
      candidates,
      decisions,
      links,
      patches,
      events,
    };
  }

  page(input: {
    warehouseId?: number | null;
    status?: string | null;
    limit?: number;
    cursor?: number | null;
  }): { rows: Array<Record<string, unknown>>; nextCursor: number | null } {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const params: unknown[] = [];
    let sql = `SELECT * FROM reallocation_requests WHERE 1=1`;
    if (input.warehouseId != null) {
      sql += ` AND warehouse_id = ?`;
      params.push(validatePositiveInt("warehouseId", input.warehouseId));
    }
    if (input.status) {
      sql += ` AND status = ?`;
      params.push(input.status);
    }
    if (input.cursor != null) {
      sql += ` AND id < ?`;
      params.push(validatePositiveInt("cursor", input.cursor));
    }
    sql += ` ORDER BY id DESC LIMIT ?`;
    params.push(limit + 1);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      rows: page,
      nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null,
    };
  }

  eventsPage(requestId: number, cursor?: number | null, limit = 50) {
    this.getRequest(requestId);
    const lim = Math.min(Math.max(limit, 1), 200);
    const params: unknown[] = [requestId];
    let sql = `SELECT * FROM reallocation_events WHERE request_id = ?`;
    if (cursor != null) {
      sql += ` AND id < ?`;
      params.push(validatePositiveInt("cursor", cursor));
    }
    sql += ` ORDER BY id DESC LIMIT ?`;
    params.push(lim + 1);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > lim;
    const page = hasMore ? rows.slice(0, lim) : rows;
    return {
      rows: page,
      nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null,
    };
  }

  preview(input: {
    requestId: number;
    strategyCode?: ReallocationStrategyCode;
    allowBatchSubstitution?: boolean;
    actor?: string | null;
  }): ReallocationPreviewResult {
    const requestId = validatePositiveInt("requestId", input.requestId);
    const run = this.db.transaction(() => {
      const request = this.getRequest(requestId);
      if (["applied", "rejected", "cancelled"].includes(String(request.status))) {
        throw new ValidationError("REQUEST_NOT_PREVIEWABLE");
      }

      const recoveryRequired = this.computeRecoveryRequired({
        pickingTaskItemId: request.picking_task_item_id != null ? Number(request.picking_task_item_id) : null,
        waveItemId: request.wave_item_id != null ? Number(request.wave_item_id) : null,
        originalAllocationId: Number(request.original_allocation_id),
      });
      if (recoveryRequired <= 0) throw new ValidationError("recovery_quantity_mismatch");

      const strategy = (input.strategyCode ??
        String(request.strategy_code)) as ReallocationStrategyCode;
      const allowBatch =
        input.allowBatchSubstitution === true || Number(request.allow_batch_substitution) === 1;

      this.db
        .prepare(
          `UPDATE reallocation_requests
           SET status = 'searching', strategy_code = ?, allow_batch_substitution = ?,
               required_recovery_quantity = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(strategy, allowBatch ? 1 : 0, recoveryRequired, nowIso(), requestId);
      this.writeEvent(requestId, "candidate_search_started", input.actor ?? null, "Search started", {
        strategy,
      });

      const originalBatch = request.original_batch_no != null ? String(request.original_batch_no) : null;
      const productId = Number(request.product_id);
      const warehouseId = Number(request.warehouse_id);

      const originalAlloc = this.db
        .prepare(`SELECT inventory_relation_id FROM outbound_allocations WHERE id = ?`)
        .get(Number(request.original_allocation_id)) as { inventory_relation_id: number };

      const sameBatchCandidates = this.availability
        .listEligibleCandidates({
          warehouseId,
          productId,
          ...(originalBatch != null ? { batchNo: originalBatch } : {}),
        })
        .filter((c) => c.inventoryRelationId !== originalAlloc.inventory_relation_id);

      let otherCandidates: typeof sameBatchCandidates = [];
      if (allowBatch) {
        otherCandidates = this.availability
          .listEligibleCandidates({ warehouseId, productId })
          .filter(
            (c) =>
              c.inventoryRelationId !== originalAlloc.inventory_relation_id &&
              (c.batchNo ?? null) !== (originalBatch ?? null),
          );
      }

      const engineStrategy = mapStrategy(strategy);
      const rankedSame = rankAndAllocate(sameBatchCandidates, engineStrategy, recoveryRequired);
      const sameAllocated = rankedSame
        .filter((r) => r.selected)
        .reduce((s, r) => s + r.allocatedQuantity, 0);
      const stillNeeded = Math.max(0, recoveryRequired - sameAllocated);
      const rankedOther =
        stillNeeded > 0 && otherCandidates.length > 0
          ? rankAndAllocate(otherCandidates, engineStrategy, stillNeeded)
          : [];
      const ranked = [...rankedSame, ...rankedOther];

      if (!allowBatch && sameBatchCandidates.length === 0 && originalBatch) {
        this.writeEvent(
          requestId,
          "candidate_search_completed",
          input.actor ?? null,
          "No same-batch candidates",
          { batch_substitution_not_allowed: true },
        );
      }

      const selected = ranked.filter((r) => r.selected && r.allocatedQuantity > 0);
      const allocatedQuantity = selected.reduce((s, r) => s + r.allocatedQuantity, 0);
      const unmetQuantity = Math.max(0, recoveryRequired - allocatedQuantity);

      const snapshotToken = createHash("sha256")
        .update(
          JSON.stringify({
            requestId,
            recoveryRequired,
            strategy,
            selected: selected.map((s) => ({
              id: s.inventoryRelationId,
              qty: s.allocatedQuantity,
              avail: s.availableQuantity,
            })),
            nonce: randomBytes(8).toString("hex"),
          }),
        )
        .digest("hex")
        .slice(0, 32);

      const ts = nowIso();
      const runNo = this.nextNo("reallocation_run_sequences", "RRUN");
      const runRes = this.db
        .prepare(
          `INSERT INTO reallocation_runs (
             run_no, request_id, strategy_code, status, snapshot_token,
             recovery_required, allocated_quantity, unmet_quantity, actor, created_at
           ) VALUES (?, ?, ?, 'preview', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          runNo,
          requestId,
          strategy,
          snapshotToken,
          recoveryRequired,
          allocatedQuantity,
          unmetQuantity,
          input.actor ?? null,
          ts,
        );
      const runId = Number(runRes.lastInsertRowid);

      const insertCand = this.db.prepare(
        `INSERT INTO reallocation_candidates (
           run_id, request_id, inventory_relation_id, product_id, location_id, location_code,
           batch_no, available_quantity, suggested_quantity, candidate_rank, score, same_batch,
           selected, rejection_reason, explanation_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      let rank = 1;
      for (const r of ranked) {
        const sameBatch = (r.batchNo ?? null) === (originalBatch ?? null) ? 1 : 0;
        insertCand.run(
          runId,
          requestId,
          r.inventoryRelationId,
          productId,
          r.locationId,
          r.locationCode,
          r.batchNo,
          r.availableQuantity,
          r.allocatedQuantity,
          rank++,
          sameBatch ? 100 - (rank - 1) : 50 - (rank - 1),
          sameBatch,
          r.selected && r.allocatedQuantity > 0 ? 1 : 0,
          r.rejectionReason,
          JSON.stringify(r.explanation ?? {}),
          ts,
        );
      }

      const nextStatus = selected.length > 0 ? "candidate_ready" : "awaiting_decision";
      this.db
        .prepare(`UPDATE reallocation_requests SET status = ?, updated_at = ? WHERE id = ?`)
        .run(nextStatus, ts, requestId);
      this.writeEvent(requestId, "candidate_search_completed", input.actor ?? null, "Search completed", {
        allocatedQuantity,
        unmetQuantity,
        candidateCount: ranked.length,
      }, runId);

      // Preview must NOT release reservations / create allocations — runs are status=preview only.
      return {
        requestId,
        runId,
        runNo,
        snapshotToken,
        recoveryRequired,
        allocatedQuantity,
        unmetQuantity,
        strategyCode: strategy,
        candidates: this.db
          .prepare(`SELECT * FROM reallocation_candidates WHERE run_id = ? ORDER BY candidate_rank`)
          .all(runId) as Array<Record<string, unknown>>,
        impact: {
          pickingTaskId: request.picking_task_id,
          waveId: request.wave_id,
          originalAllocationId: request.original_allocation_id,
          willPartialReleaseReservation: true,
          willCreateReplacementAllocation: allocatedQuantity > 0,
          batchSubstitution: allowBatch,
          nearestRouteDegraded: strategy === "NEAREST_ROUTE",
        },
        explanation: {
          strategy,
          engineStrategy,
          hardRules: ["same_warehouse", "same_product", "availability_minus_active_reservations"],
          softRules: ["same_batch_first", "fefo_fifo", "min_split"],
        },
      } satisfies ReallocationPreviewResult;
    });
    return run();
  }

  /** Record supervisor decision (does not apply yet unless apply follows). */
  decide(input: {
    requestId: number;
    decisionType: import("./reallocationTypes.js").ReallocationDecisionType;
    runId?: number | null;
    selectedCandidateIds?: number[];
    approvedQuantity?: number | null;
    permanentShortageQuantity?: number | null;
    allowBatchSubstitution?: boolean;
    reason?: string | null;
    actor: string;
    role?: string | null;
  }): { decisionId: number } {
    const requestId = validatePositiveInt("requestId", input.requestId);
    if (!input.actor?.trim()) throw new ValidationError("ACTOR_REQUIRED");

    const run = this.db.transaction(() => {
      const request = this.getRequest(requestId);
      if (["applied", "cancelled"].includes(String(request.status))) {
        throw new ValidationError("REQUEST_NOT_DECIDABLE");
      }

      if (input.decisionType === "reject") {
        const ts = nowIso();
        const d = this.db
          .prepare(
            `INSERT INTO reallocation_decisions (
               request_id, run_id, decision_type, actor, role, reason,
               allow_batch_substitution, approved_quantity, permanent_shortage_quantity,
               selected_candidate_ids_json, created_at
             ) VALUES (?, ?, 'reject', ?, ?, ?, 0, 0, 0, NULL, ?)`,
          )
          .run(
            requestId,
            input.runId ?? null,
            input.actor,
            input.role ?? null,
            input.reason ?? null,
            ts,
          );
        this.db
          .prepare(
            `UPDATE reallocation_requests SET status = 'rejected', resolved_by = ?, resolved_at = ?, updated_at = ? WHERE id = ?`,
          )
          .run(input.actor, ts, ts, requestId);
        this.writeEvent(requestId, "supervisor_rejected", input.actor, input.reason ?? "rejected");
        return { decisionId: Number(d.lastInsertRowid) };
      }

      if (input.decisionType === "accept_permanent_shortage") {
        if (!input.reason?.trim()) throw new ValidationError("REASON_REQUIRED");
        const recovery = this.computeRecoveryRequired({
          pickingTaskItemId: request.picking_task_item_id != null ? Number(request.picking_task_item_id) : null,
          waveItemId: request.wave_item_id != null ? Number(request.wave_item_id) : null,
          originalAllocationId: Number(request.original_allocation_id),
        });
        const shortageQty = input.permanentShortageQuantity ?? recovery;
        const ts = nowIso();
        const d = this.db
          .prepare(
            `INSERT INTO reallocation_decisions (
               request_id, run_id, decision_type, actor, role, reason,
               allow_batch_substitution, approved_quantity, permanent_shortage_quantity,
               selected_candidate_ids_json, created_at
             ) VALUES (?, ?, 'accept_permanent_shortage', ?, ?, ?, 0, 0, ?, NULL, ?)`,
          )
          .run(
            requestId,
            input.runId ?? null,
            input.actor,
            input.role ?? "supervisor",
            input.reason,
            shortageQty,
            ts,
          );
        this.db
          .prepare(
            `UPDATE reallocation_requests
             SET status = 'applied', permanent_shortage_quantity = ?, resolved_by = ?, resolved_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(shortageQty, input.actor, ts, ts, requestId);
        // Do NOT change ordered_quantity
        this.db
          .prepare(
            `INSERT INTO outbound_order_events (outbound_order_id, event_type, actor, message, metadata_json, created_at)
             VALUES (?, 'permanent_shortage_accepted', ?, ?, ?, ?)`,
          )
          .run(
            Number(request.outbound_order_id),
            input.actor,
            "Permanent shortage accepted",
            JSON.stringify({ requestId, shortageQty }),
            ts,
          );
        this.writeEvent(requestId, "permanent_shortage_accepted", input.actor, input.reason, {
          shortageQty,
        });
        return { decisionId: Number(d.lastInsertRowid) };
      }

      // Approvals
      const latestRun = input.runId
        ? (this.db.prepare(`SELECT * FROM reallocation_runs WHERE id = ? AND request_id = ?`).get(
            input.runId,
            requestId,
          ) as Record<string, unknown> | undefined)
        : (this.db
            .prepare(
              `SELECT * FROM reallocation_runs WHERE request_id = ? AND status = 'preview' ORDER BY id DESC LIMIT 1`,
            )
            .get(requestId) as Record<string, unknown> | undefined);
      if (!latestRun) throw new ValidationError("PREVIEW_REQUIRED");

      let selectedIds = input.selectedCandidateIds ?? [];
      if (
        input.decisionType === "approve_recommended" ||
        (input.decisionType === "approve_selected" && selectedIds.length === 0)
      ) {
        selectedIds = (
          this.db
            .prepare(
              `SELECT id FROM reallocation_candidates WHERE run_id = ? AND selected = 1 ORDER BY candidate_rank`,
            )
            .all(Number(latestRun.id)) as Array<{ id: number }>
        ).map((r) => r.id);
      }
      if (selectedIds.length === 0 && input.decisionType !== "approve_partial") {
        throw new ValidationError("NO_CANDIDATES_SELECTED");
      }

      // Cross-batch check
      const allowBatch =
        input.allowBatchSubstitution === true || Number(request.allow_batch_substitution) === 1;
      if (!allowBatch && selectedIds.length > 0) {
        const origBatch = request.original_batch_no != null ? String(request.original_batch_no) : null;
        for (const cid of selectedIds) {
          const c = this.db
            .prepare(`SELECT batch_no FROM reallocation_candidates WHERE id = ? AND request_id = ?`)
            .get(cid, requestId) as { batch_no: string | null } | undefined;
          if (!c) throw new ValidationError("CANDIDATE_NOT_FOUND");
          if ((c.batch_no ?? null) !== (origBatch ?? null)) {
            throw new ValidationError("batch_substitution_not_allowed");
          }
        }
      }

      const approvedQty =
        input.approvedQuantity ??
        (
          this.db
            .prepare(
              `SELECT COALESCE(SUM(suggested_quantity),0) AS q FROM reallocation_candidates
               WHERE id IN (${selectedIds.map(() => "?").join(",") || "NULL"})`,
            )
            .get(...selectedIds) as { q: number }
        ).q;

      const ts = nowIso();
      const d = this.db
        .prepare(
          `INSERT INTO reallocation_decisions (
             request_id, run_id, decision_type, actor, role, reason,
             allow_batch_substitution, approved_quantity, permanent_shortage_quantity,
             selected_candidate_ids_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          requestId,
          Number(latestRun.id),
          input.decisionType,
          input.actor,
          input.role ?? "supervisor",
          input.reason ?? null,
          allowBatch ? 1 : 0,
          approvedQty,
          JSON.stringify(selectedIds),
          ts,
        );

      const status =
        input.decisionType === "approve_partial" ||
        approvedQty < Number(latestRun.recovery_required)
          ? "partially_approved"
          : "approved";
      this.db
        .prepare(`UPDATE reallocation_requests SET status = ?, updated_at = ? WHERE id = ?`)
        .run(status, ts, requestId);
      this.writeEvent(requestId, "supervisor_approved", input.actor, input.decisionType, {
        selectedIds,
        approvedQty,
      }, Number(latestRun.id));
      return { decisionId: Number(d.lastInsertRowid) };
    });
    return run();
  }
}
