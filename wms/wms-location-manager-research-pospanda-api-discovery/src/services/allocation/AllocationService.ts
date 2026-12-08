import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { OutboundOrderCoreService } from "../outbound/OutboundOrderCoreService.js";
import { RoutingService } from "../routing/RoutingService.js";
import { AvailabilityService } from "./AvailabilityService.js";
import { rankAndAllocate } from "./AllocationEngine.js";
import {
  assertPrePickingReallocateAllowed,
} from "../reallocation/legacyReallocationGuard.js";
import type {
  AllocationLineCandidateResult,
  AllocationLineOutcome,
  AllocationLinePlan,
  AllocationPreviewResult,
  AllocationStrategyCode,
  CandidateExplanation,
  CommitAllocationInput,
  CommitAllocationResult,
  ManualAllocationOverride,
  OrderAllocationDetail,
  OutboundAllocationRow,
  OutboundAllocationRunRow,
  ReallocateInput,
  ReleaseAllocationInput,
  ReleaseAllocationResult,
} from "./allocationTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

interface OrderRow {
  id: number;
  status: string;
  warehouse_id: number | null;
  updated_at: string;
}

interface LineRow {
  id: number;
  order_id: number;
  product_id: number;
  batch_no: string | null;
  ordered_quantity: number;
  cancelled_quantity: number;
  line_status: string;
}

/** Order statuses from which a fresh (first-time) allocation commit may start. */
const FRESH_COMMIT_STATUSES: ReadonlySet<string> = new Set(["ready"]);
/** Order statuses from which a reallocate/recalculate may start. */
const REALLOCATABLE_STATUSES: ReadonlySet<string> = new Set(["ready", "planning", "allocated", "on_hold", "conflict"]);

/**
 * Stage 19.2 explainable allocation/reservation engine. Never calls InventoryService and
 * never touches product_locations.quantity/revision or inventory_transactions — allocation
 * only ever creates/releases `inventory_reservations` rows. All writes happen inside a single
 * IMMEDIATE db transaction that re-reads availability/order state, so two competing commits
 * (even from separate connections) can never jointly reserve more than on_hand.
 */
export class AllocationService {
  private readonly availability: AvailabilityService;
  private readonly outboundCore: OutboundOrderCoreService;

  constructor(private readonly db: SqliteDatabase) {
    this.availability = new AvailabilityService(db);
    this.outboundCore = new OutboundOrderCoreService(db);
  }

  // ------------------------------------------------------------- sequences

  private nextSequence(table: string, prefix: string, digits: number): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO ${table} (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (this.db.prepare(`SELECT last_seq AS s FROM ${table} WHERE day = ?`).get(day) as { s: number }).s;
    return `${prefix}-${day}-${String(seq).padStart(digits, "0")}`;
  }

  private allocateRunNo(): string {
    return this.nextSequence("outbound_allocation_run_sequences", "ALRUN", 6);
  }

  private allocateAllocationNo(): string {
    return this.nextSequence("outbound_allocation_sequences", "ALLOC", 6);
  }

  private allocateReservationNo(): string {
    return this.nextSequence("inventory_reservation_sequences", "RES", 6);
  }

  // ----------------------------------------------------------------- reads

  private requireOrder(orderId: number): OrderRow {
    const row = this.db
      .prepare(`SELECT id, status, warehouse_id, updated_at FROM outbound_orders WHERE id = ?`)
      .get(orderId) as OrderRow | undefined;
    if (!row) throw new NotFoundError("OUTBOUND_ORDER_NOT_FOUND");
    return row;
  }

  private openLines(orderId: number): LineRow[] {
    return this.db
      .prepare(
        `SELECT id, order_id, product_id, batch_no, ordered_quantity, cancelled_quantity, line_status
         FROM outbound_order_items
         WHERE order_id = ? AND line_status = 'open'
         ORDER BY ifnull(line_no, 999999999), id`,
      )
      .all(orderId) as LineRow[];
  }

  private activeAllocatedForLine(lineId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS q FROM inventory_reservations
         WHERE order_line_id = ? AND status = 'active'`,
      )
      .get(lineId) as { q: number };
    return row.q;
  }

  private remainingForLine(line: LineRow): number {
    const already = this.activeAllocatedForLine(line.id);
    return Math.max(0, line.ordered_quantity - line.cancelled_quantity - already);
  }

  getOrderAllocationDetail(orderId: number): OrderAllocationDetail {
    const id = validatePositiveInt("orderId", orderId);
    const allocations = this.db
      .prepare(
        `SELECT a.*, l.location_code AS location_code
         FROM outbound_allocations a
         JOIN locations l ON l.id = a.location_id
         WHERE a.order_id = ?
         ORDER BY a.id`,
      )
      .all(id) as Array<Record<string, unknown>>;
    const runs = this.db
      .prepare(`SELECT * FROM outbound_allocation_runs WHERE order_id = ? ORDER BY id DESC`)
      .all(id) as Array<Record<string, unknown>>;
    return {
      order_id: id,
      allocations: allocations.map(mapAllocationRow),
      runs: runs.map(mapRunRow),
    };
  }

  // -------------------------------------------------------------- preview

  /** Read-only. Never writes to the database. */
  preview(
    orderId: number,
    strategyCode: AllocationStrategyCode,
    allowPartial: boolean,
    manualOverrides?: ManualAllocationOverride[],
  ): AllocationPreviewResult {
    const id = validatePositiveInt("orderId", orderId);
    const order = this.requireOrder(id);
    if (order.warehouse_id == null) throw new ValidationError("ORDER_MISSING_WAREHOUSE");

    const lines = this.openLines(id);
    const linePlans: AllocationLinePlan[] = [];
    let totalRequested = 0;
    let totalPlanned = 0;
    let totalShort = 0;

    for (const line of lines) {
      const requested = this.remainingForLine(line);
      const overridesForLine = (manualOverrides ?? []).filter((o) => o.orderLineId === line.id);
      const { candidates, planned } = this.planLine(order.warehouse_id, line, strategyCode, requested, overridesForLine);
      const short = Math.max(0, requested - planned);
      totalRequested += requested;
      totalPlanned += planned;
      totalShort += short;
      linePlans.push({
        orderLineId: line.id,
        productId: line.product_id,
        requestedQuantity: requested,
        plannedQuantity: planned,
        shortQuantity: short,
        candidates,
      });
    }

    return {
      orderId: id,
      strategyCode,
      allowPartial,
      lines: linePlans,
      totals: { requestedQuantity: totalRequested, plannedQuantity: totalPlanned, shortQuantity: totalShort },
      wouldFullyAllocate: totalShort === 0,
    };
  }

  private planLine(
    warehouseId: number,
    line: LineRow,
    strategyCode: AllocationStrategyCode,
    requested: number,
    manualOverridesForLine: ManualAllocationOverride[],
  ): { candidates: AllocationLineCandidateResult[]; planned: number } {
    const allCandidates = this.availability.listCandidates({
      warehouseId,
      productId: line.product_id,
      ...(line.batch_no != null ? { batchNo: line.batch_no } : {}),
    });

    if (strategyCode === "MANUAL") {
      const results: AllocationLineCandidateResult[] = [];
      let planned = 0;
      const overrideByRelation = new Map(manualOverridesForLine.map((o) => [o.inventoryRelationId, o.quantity]));
      for (const candidate of allCandidates) {
        const overrideQty = overrideByRelation.get(candidate.inventoryRelationId);
        if (overrideQty === undefined) {
          results.push({
            inventoryRelationId: candidate.inventoryRelationId,
            locationId: candidate.locationId,
            locationCode: candidate.locationCode,
            batchNo: candidate.batchNo,
            availableQuantity: candidate.available,
            candidateRank: null,
            selected: false,
            allocatedQuantity: 0,
            rejectionReason: candidate.eligible ? "not_needed" : candidate.rejectionReason,
            explanation: null,
          });
          continue;
        }
        if (!candidate.eligible) {
          throw new ValidationError(`MANUAL_OVERRIDE_INELIGIBLE:${candidate.rejectionReason}`);
        }
        if (!Number.isInteger(overrideQty) || overrideQty <= 0) {
          throw new ValidationError("MANUAL_OVERRIDE_INVALID_QUANTITY");
        }
        if (overrideQty > candidate.available) {
          throw new ValidationError("MANUAL_OVERRIDE_INSUFFICIENT_AVAILABLE");
        }
        planned += overrideQty;
        const explanation: CandidateExplanation = {
          strategy: "MANUAL",
          rank: 0,
          reasonCode: "manual_override",
          locationCode: candidate.locationCode,
          batchNo: candidate.batchNo,
          expiryDate: candidate.expiryDate,
          receivedAt: candidate.receivedAt,
          pickingPriority: candidate.pickingPriority,
          availableAtSelection: candidate.available,
        };
        results.push({
          inventoryRelationId: candidate.inventoryRelationId,
          locationId: candidate.locationId,
          locationCode: candidate.locationCode,
          batchNo: candidate.batchNo,
          availableQuantity: candidate.available,
          candidateRank: 0,
          selected: true,
          allocatedQuantity: overrideQty,
          rejectionReason: null,
          explanation,
        });
      }
      const unmatchedRelationIds = [...overrideByRelation.keys()].filter(
        (relId) => !allCandidates.some((c) => c.inventoryRelationId === relId),
      );
      if (unmatchedRelationIds.length > 0) {
        throw new ValidationError("MANUAL_OVERRIDE_INVALID_RELATION");
      }
      return { candidates: results, planned: Math.min(planned, requested === 0 ? planned : planned) };
    }

    const ranked = rankAndAllocate(allCandidates, strategyCode, requested);
    const planned = ranked.reduce((sum, c) => sum + c.allocatedQuantity, 0);
    return { candidates: ranked, planned };
  }

  // --------------------------------------------------------------- commit

  commit(input: CommitAllocationInput): CommitAllocationResult {
    const orderId = validatePositiveInt("orderId", input.orderId);
    const run = this.db.transaction(() => {
      const order = this.requireOrder(orderId);
      if (!FRESH_COMMIT_STATUSES.has(order.status)) {
        throw new ValidationError("ORDER_NOT_READY_FOR_ALLOCATION");
      }
      return this.commitInternal(order, input, null);
    });
    return run.immediate();
  }

  private commitInternal(
    order: OrderRow,
    input: CommitAllocationInput,
    previousRunId: number | null,
  ): CommitAllocationResult {
    if (input.expectedOrderUpdatedAt != null && input.expectedOrderUpdatedAt !== order.updated_at) {
      throw new ValidationError("ORDER_CHANGED");
    }
    if (order.warehouse_id == null) throw new ValidationError("ORDER_MISSING_WAREHOUSE");
    if (input.strategyCode === "MANUAL" && (!input.manualOverrides || input.manualOverrides.length === 0)) {
      throw new ValidationError("MANUAL_OVERRIDES_REQUIRED");
    }

    const lines = this.openLines(order.id);
    const linesNeedingWork = lines
      .map((line) => ({ line, requested: this.remainingForLine(line) }))
      .filter((entry) => entry.requested > 0);
    if (linesNeedingWork.length === 0) {
      throw new ValidationError("NOTHING_TO_ALLOCATE");
    }

    const now = nowIso();
    const outcomes: AllocationLineOutcome[] = [];
    const perLinePlans: Array<{
      line: LineRow;
      requested: number;
      candidates: AllocationLineCandidateResult[];
      planned: number;
    }> = [];

    let totalRequested = 0;
    let totalPlanned = 0;

    for (const { line, requested } of linesNeedingWork) {
      const overridesForLine = (input.manualOverrides ?? []).filter((o) => o.orderLineId === line.id);
      const { candidates, planned } = this.planLine(order.warehouse_id, line, input.strategyCode, requested, overridesForLine);
      perLinePlans.push({ line, requested, candidates, planned });
      totalRequested += requested;
      totalPlanned += planned;
    }

    const totalShort = totalRequested - totalPlanned;
    const willPersistReservations = totalShort === 0 || input.allowPartial;
    const runStatus: OutboundAllocationRunRow["status"] = totalShort === 0 ? "completed" : willPersistReservations ? "partial" : "shortage";

    const runNo = this.allocateRunNo();
    const runResult = this.db
      .prepare(
        `INSERT INTO outbound_allocation_runs (
           run_no, order_id, strategy_code, status, allow_partial,
           requested_quantity_total, allocated_quantity_total, shortage_quantity_total,
           previous_run_id, actor, created_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runNo,
        order.id,
        input.strategyCode,
        runStatus,
        input.allowPartial ? 1 : 0,
        totalRequested,
        willPersistReservations ? totalPlanned : 0,
        willPersistReservations ? totalShort : totalRequested,
        previousRunId,
        input.actor ?? null,
        now,
        now,
      );
    const runId = Number(runResult.lastInsertRowid);

    for (const { line, candidates } of perLinePlans) {
      for (const candidate of candidates) {
        this.db
          .prepare(
            `INSERT INTO outbound_allocation_candidates (
               run_id, order_line_id, inventory_relation_id, product_id, location_id, batch_no,
               available_quantity, candidate_rank, selected, allocated_quantity, rejection_reason,
               explanation_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            runId,
            line.id,
            candidate.inventoryRelationId,
            line.product_id,
            candidate.locationId,
            candidate.batchNo,
            candidate.availableQuantity,
            candidate.candidateRank,
            candidate.selected ? 1 : 0,
            candidate.allocatedQuantity,
            candidate.rejectionReason,
            candidate.explanation ? JSON.stringify(candidate.explanation) : null,
            now,
          );
      }
    }

    if (willPersistReservations) {
      for (const { line, candidates } of perLinePlans) {
        for (const candidate of candidates) {
          if (!candidate.selected || candidate.allocatedQuantity <= 0 || candidate.inventoryRelationId == null) continue;
          this.createAllocationAndReservation({
            runId,
            orderId: order.id,
            lineId: line.id,
            productId: line.product_id,
            locationId: candidate.locationId!,
            batchNo: candidate.batchNo,
            inventoryRelationId: candidate.inventoryRelationId,
            quantity: candidate.allocatedQuantity,
            strategyCode: input.strategyCode,
            explanation: candidate.explanation,
            now,
          });
        }
      }
    }

    for (const { line, requested, planned } of perLinePlans) {
      this.recomputeLineAggregates(line.id);
      outcomes.push({
        orderLineId: line.id,
        requestedQuantity: requested,
        allocatedQuantity: willPersistReservations ? planned : 0,
        shortQuantity: willPersistReservations ? Math.max(0, requested - planned) : requested,
      });
    }

    const outcome: CommitAllocationResult["outcome"] = willPersistReservations ? "allocated" : "shortage";
    const newStatus = willPersistReservations ? "allocated" : "on_hold";
    if (newStatus === "allocated") {
      this.db
        .prepare(
          `UPDATE outbound_orders SET status = 'allocated', on_hold_at = NULL, on_hold_by = NULL,
             on_hold_reason = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(now, order.id);
    } else {
      this.db
        .prepare(
          `UPDATE outbound_orders SET status = 'on_hold', on_hold_at = ?, on_hold_by = ?,
             on_hold_reason = 'insufficient_stock', updated_at = ? WHERE id = ?`,
        )
        .run(now, input.actor ?? null, now, order.id);
    }

    this.appendAllocationEvent({
      orderId: order.id,
      runId,
      eventType: outcome === "allocated" ? (totalShort === 0 ? "run_completed" : "run_partial") : "run_shortage",
      actor: input.actor ?? null,
      message: `strategy=${input.strategyCode} requested=${totalRequested} allocated=${
        willPersistReservations ? totalPlanned : 0
      } short=${willPersistReservations ? totalShort : totalRequested}`,
    });
    this.outboundCore.appendEvent(order.id, {
      eventType: outcome === "allocated" ? "allocation_committed" : "allocation_shortage",
      fromStatus: order.status,
      toStatus: newStatus,
      actor: input.actor ?? null,
      message: `run ${runNo}: requested=${totalRequested} allocated=${willPersistReservations ? totalPlanned : 0} short=${
        willPersistReservations ? totalShort : totalRequested
      }`,
    });

    return {
      outcome,
      runId,
      runNo,
      orderId: order.id,
      orderStatus: newStatus,
      lines: outcomes,
      totals: {
        requestedQuantity: totalRequested,
        allocatedQuantity: willPersistReservations ? totalPlanned : 0,
        shortageQuantity: willPersistReservations ? totalShort : totalRequested,
      },
    };
  }

  private createAllocationAndReservation(input: {
    runId: number;
    orderId: number;
    lineId: number;
    productId: number;
    locationId: number;
    batchNo: string | null;
    inventoryRelationId: number;
    quantity: number;
    strategyCode: AllocationStrategyCode;
    explanation: CandidateExplanation | null;
    now: string;
    agingLayerId?: number | null;
  }): { allocationId: number; reservationId: number } {
    const allocationNo = this.allocateAllocationNo();
    const explanationJson = JSON.stringify(
      input.explanation ?? {
        strategy: input.strategyCode,
        rank: 0,
        reasonCode: "manual_override",
        locationCode: "",
        batchNo: input.batchNo,
        expiryDate: null,
        receivedAt: null,
        pickingPriority: 0,
        availableAtSelection: input.quantity,
      },
    );
    const allocResult = this.db
      .prepare(
        `INSERT INTO outbound_allocations (
           allocation_no, run_id, order_id, order_line_id, inventory_relation_id, product_id,
           location_id, batch_no, quantity, status, strategy_code, explanation_json,
           created_at, updated_at, aging_layer_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
      )
      .run(
        allocationNo,
        input.runId,
        input.orderId,
        input.lineId,
        input.inventoryRelationId,
        input.productId,
        input.locationId,
        input.batchNo,
        input.quantity,
        input.strategyCode,
        explanationJson,
        input.now,
        input.now,
        input.agingLayerId ?? null,
      );
    const allocationId = Number(allocResult.lastInsertRowid);

    const reservationNo = this.allocateReservationNo();
    const resResult = this.db
      .prepare(
        `INSERT INTO inventory_reservations (
           reservation_no, inventory_relation_id, product_id, location_id, batch_no,
           order_id, order_line_id, allocation_id, run_id, quantity, status,
           active_quantity, consumed_quantity, created_at, updated_at, aging_layer_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, ?, ?, ?)`,
      )
      .run(
        reservationNo,
        input.inventoryRelationId,
        input.productId,
        input.locationId,
        input.batchNo,
        input.orderId,
        input.lineId,
        allocationId,
        input.runId,
        input.quantity,
        input.quantity,
        input.now,
        input.now,
        input.agingLayerId ?? null,
      );
    const reservationId = Number(resResult.lastInsertRowid);

    this.db
      .prepare(`UPDATE outbound_allocations SET reservation_id = ? WHERE id = ?`)
      .run(reservationId, allocationId);

    return { allocationId, reservationId };
  }

  private recomputeLineAggregates(lineId: number): void {
    const activeAllocated = this.activeAllocatedForLine(lineId);
    const line = this.db
      .prepare(`SELECT ordered_quantity, cancelled_quantity FROM outbound_order_items WHERE id = ?`)
      .get(lineId) as { ordered_quantity: number; cancelled_quantity: number };
    const short = Math.max(0, line.ordered_quantity - line.cancelled_quantity - activeAllocated);
    this.db
      .prepare(
        `UPDATE outbound_order_items
         SET planned_quantity = ?, allocated_quantity = ?, short_quantity = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(activeAllocated, activeAllocated, short, nowIso(), lineId);
  }

  private appendAllocationEvent(input: {
    orderId: number;
    orderLineId?: number | null;
    runId?: number | null;
    eventType: string;
    actor?: string | null;
    message?: string | null;
    metadata?: Record<string, unknown> | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO outbound_allocation_events (
           order_id, order_line_id, run_id, event_type, actor, message, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.orderId,
        input.orderLineId ?? null,
        input.runId ?? null,
        input.eventType,
        input.actor ?? null,
        input.message ?? null,
        input.metadata ? JSON.stringify(input.metadata) : null,
        nowIso(),
      );
  }

  // --------------------------------------------------------------- release

  release(input: ReleaseAllocationInput): ReleaseAllocationResult {
    const run = this.db.transaction(() => this.releaseInternal(input));
    return run.immediate();
  }

  private releaseInternal(input: ReleaseAllocationInput): ReleaseAllocationResult {
    const orderId = validatePositiveInt("orderId", input.orderId);
    const order = this.requireOrder(orderId);
    const clauses = ["order_id = ?", "status = 'active'"];
      const params: unknown[] = [orderId];
      if (input.orderLineId != null) {
        clauses.push("order_line_id = ?");
        params.push(validatePositiveInt("orderLineId", input.orderLineId));
      }
      const activeReservations = this.db
        .prepare(`SELECT id, order_line_id, quantity FROM inventory_reservations WHERE ${clauses.join(" AND ")}`)
        .all(...params) as Array<{ id: number; order_line_id: number; quantity: number }>;

      if (activeReservations.length === 0) {
        return { orderId, releasedReservations: 0, releasedQuantity: 0 };
      }

      this.markRelatedRoutesStale(orderId, input.actor ?? null);

      const now = nowIso();
      const affectedLines = new Set<number>();
      let releasedQuantity = 0;
      for (const reservation of activeReservations) {
        this.db
          .prepare(
            `UPDATE inventory_reservations
             SET status = 'released', released_at = ?, released_by = ?, released_reason = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(now, input.actor ?? null, input.reason ?? null, now, reservation.id);
        this.db
          .prepare(
            `UPDATE outbound_allocations
             SET status = 'released', released_at = ?, released_reason = ?, updated_at = ?
             WHERE reservation_id = ?`,
          )
          .run(now, input.reason ?? null, now, reservation.id);
        affectedLines.add(reservation.order_line_id);
        releasedQuantity += reservation.quantity;
      }

      for (const lineId of affectedLines) {
        this.recomputeLineAggregates(lineId);
      }

      this.appendAllocationEvent({
        orderId,
        orderLineId: input.orderLineId ?? null,
        eventType: "reservation_released",
        actor: input.actor ?? null,
        message: input.reason ?? null,
        metadata: { releasedCount: activeReservations.length, releasedQuantity },
      });

      // Full-order release (not line-scoped) reverts the order to `ready` so it can be
      // edited/re-allocated, mirroring the ready->planning->allocated forward flow.
      if (input.orderLineId == null && (order.status === "allocated" || order.status === "on_hold")) {
        this.db
          .prepare(
            `UPDATE outbound_orders
             SET status = 'ready', on_hold_at = NULL, on_hold_by = NULL, on_hold_reason = NULL, updated_at = ?
             WHERE id = ?`,
          )
          .run(now, orderId);
        this.outboundCore.appendEvent(orderId, {
          eventType: "allocation_released",
          fromStatus: order.status,
          toStatus: "ready",
          actor: input.actor ?? null,
          message: input.reason ?? "manual release",
        });
      } else {
        this.outboundCore.appendEvent(orderId, {
          eventType: "allocation_released",
          fromStatus: order.status,
          toStatus: order.status,
          actor: input.actor ?? null,
          message: input.reason ?? "manual release",
        });
      }

    return { orderId, releasedReservations: activeReservations.length, releasedQuantity };
  }

  // ------------------------------------------------------------ pre-picking reallocate

  /**
   * Pre-picking order-level release + recommit only.
   * Forbidden once picking/wave execution has started — use DynamicReallocationService instead.
   * Alias: {@link reallocate} (kept for IPC / callers; same guard applies).
   */
  prePickingReallocate(input: ReallocateInput): CommitAllocationResult {
    const orderId = validatePositiveInt("orderId", input.orderId);
    assertPrePickingReallocateAllowed(this.db, orderId, input.actor ?? null);
    const run = this.db.transaction(() => {
      const orderBefore = this.requireOrder(orderId);
      if (!REALLOCATABLE_STATUSES.has(orderBefore.status)) {
        throw new ValidationError("ORDER_NOT_REALLOCATABLE");
      }
      if (input.expectedOrderUpdatedAt != null && input.expectedOrderUpdatedAt !== orderBefore.updated_at) {
        throw new ValidationError("ORDER_CHANGED");
      }
      // Re-check inside txn so concurrent pick start cannot slip through.
      assertPrePickingReallocateAllowed(this.db, orderId, input.actor ?? null);
      const previousRun = this.db
        .prepare(`SELECT id FROM outbound_allocation_runs WHERE order_id = ? ORDER BY id DESC LIMIT 1`)
        .get(orderId) as { id: number } | undefined;

      this.releaseInternal({
        orderId,
        actor: input.actor ?? null,
        reason: input.reason ?? "pre_picking_reallocate",
      });

      const orderAfterRelease = this.requireOrder(orderId);
      const commitInput: CommitAllocationInput = {
        orderId,
        strategyCode: input.strategyCode,
        allowPartial: input.allowPartial,
        actor: input.actor ?? null,
      };
      if (input.manualOverrides !== undefined) {
        commitInput.manualOverrides = input.manualOverrides;
      }
      return this.commitInternal(orderAfterRelease, commitInput, previousRun?.id ?? null);
    });
    return run.immediate();
  }

  /**
   * @deprecated Prefer {@link prePickingReallocate}. Same pre-picking-only semantics and guards.
   * Must not be used for short-pick / wave-short / in-execution recovery.
   */
  reallocate(input: ReallocateInput): CommitAllocationResult {
    return this.prePickingReallocate(input);
  }

  /** Reallocate using the most recent run's strategy/allow_partial (defaults if no prior run). */
  recalculate(orderId: number, actor?: string | null, reason?: string | null): CommitAllocationResult {
    const id = validatePositiveInt("orderId", orderId);
    const lastRun = this.db
      .prepare(`SELECT strategy_code, allow_partial FROM outbound_allocation_runs WHERE order_id = ? ORDER BY id DESC LIMIT 1`)
      .get(id) as { strategy_code: AllocationStrategyCode; allow_partial: number } | undefined;
    return this.prePickingReallocate({
      orderId: id,
      strategyCode: lastRun?.strategy_code ?? "COMPOSITE",
      allowPartial: lastRun ? lastRun.allow_partial === 1 : false,
      actor: actor ?? null,
      reason: reason ?? "recalculate",
    });
  }

  /** Stage 19.3: allocation/reservation changes invalidate ready routes. */
  private markRelatedRoutesStale(orderId: number, actor: string | null): void {
    const table = this.db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'outbound_routes'`)
      .get() as { ok: number } | undefined;
    if (table) {
      new RoutingService(this.db).markRoutesStale(orderId, "allocation_changed", actor, "Allocation or reservation changed");
    }
    const pickTable = this.db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'picking_tasks'`)
      .get() as { ok: number } | undefined;
    if (pickTable) {
      // Lazy import avoided — inline stale update to prevent circular deps at module load.
      const ts = new Date().toISOString();
      const tasks = this.db
        .prepare(
          `SELECT id FROM picking_tasks
           WHERE outbound_order_id = ? AND status IN ('created','assigned','in_progress','paused')`,
        )
        .all(orderId) as Array<{ id: number }>;
      for (const t of tasks) {
        this.db.prepare(`UPDATE picking_tasks SET status = 'stale', updated_at = ? WHERE id = ?`).run(ts, t.id);
        this.db
          .prepare(
            `INSERT INTO picking_task_events (
               picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
             ) VALUES (?, ?, 'task_stale', ?, ?, ?, ?)`,
          )
          .run(
            t.id,
            orderId,
            actor,
            "allocation_changed",
            JSON.stringify({ reason: "allocation_changed" }),
            ts,
          );
      }
    }
    const waveTable = this.db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'picking_waves'`)
      .get() as { ok: number } | undefined;
    if (waveTable) {
      // Inline to avoid circular import at module load; mirrors WaveTaskService.markWavesStaleForOrder.
      const ts = new Date().toISOString();
      const memberships = this.db
        .prepare(
          `SELECT wo.wave_id, w.status
           FROM picking_wave_orders wo
           JOIN picking_waves w ON w.id = wo.wave_id
           WHERE wo.outbound_order_id = ?
             AND wo.status IN ('included','picking')
             AND w.status IN ('draft','planned','released','in_progress','paused')`,
        )
        .all(orderId) as Array<{ wave_id: number; status: string }>;
      for (const m of memberships) {
        const anyProgress =
          (
            this.db
              .prepare(
                `SELECT COUNT(*) AS c FROM picking_wave_task_items
                 WHERE wave_id = ? AND (picked_quantity > 0 OR short_quantity > 0)`,
              )
              .get(m.wave_id) as { c: number }
          ).c > 0 ||
          (
            this.db
              .prepare(
                `SELECT COUNT(*) AS c FROM picking_wave_picked_pools WHERE wave_id = ? AND picked_total > 0`,
              )
              .get(m.wave_id) as { c: number }
          ).c > 0;
        const next =
          anyProgress || m.status === "in_progress" || m.status === "paused" ? "conflict" : "stale";
        this.db
          .prepare(`UPDATE picking_waves SET status = ?, updated_at = ? WHERE id = ?`)
          .run(next, ts, m.wave_id);
        this.db
          .prepare(
            `UPDATE picking_wave_orders SET status = 'conflict', updated_at = ?
             WHERE wave_id = ? AND outbound_order_id = ?`,
          )
          .run(ts, m.wave_id, orderId);
        this.db
          .prepare(
            `INSERT INTO picking_wave_events (wave_id, event_type, actor, message, metadata_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            m.wave_id,
            next === "conflict" ? "wave_conflict" : "wave_stale",
            actor,
            "allocation_changed",
            JSON.stringify({ orderId, reason: "allocation_changed" }),
            ts,
          );
      }
    }
  }

  /**
   * Stage 20.3: commit a pre-planned aging-layer allocation.
   * Writes Allocation + Reservation with aging_layer_id. Does not decrease on_hand.
   */
  commitLayerBoundPlan(input: {
    orderId: number;
    strategyCode: AllocationStrategyCode;
    allowPartial: boolean;
    actor?: string | null;
    lines: Array<{
      orderLineId: number;
      productId: number;
      locationId: number;
      batchNo: string | null;
      inventoryRelationId: number;
      agingLayerId: number;
      quantity: number;
      explanation?: CandidateExplanation | null;
    }>;
  }): CommitAllocationResult & {
    bindings: Array<{ allocationId: number; reservationId: number; agingLayerId: number; quantity: number }>;
  } {
    const orderId = validatePositiveInt("orderId", input.orderId);
    const run = this.db.transaction(() => {
      const order = this.requireOrder(orderId);
      if (!FRESH_COMMIT_STATUSES.has(order.status) && order.status !== "allocated") {
        // Allow re-commit only from ready; if allocated, caller must release first.
        if (order.status !== "ready") {
          throw new ValidationError("ORDER_NOT_READY_FOR_ALLOCATION");
        }
      }
      if (order.status === "allocated") {
        throw new ValidationError("ORDER_ALREADY_ALLOCATED");
      }
      if (order.warehouse_id == null) throw new ValidationError("ORDER_MISSING_WAREHOUSE");
      if (input.lines.length === 0) throw new ValidationError("NOTHING_TO_ALLOCATE");

      const now = nowIso();
      const totalPlanned = input.lines.reduce((s, l) => s + l.quantity, 0);
      const lineNeed = new Map<number, number>();
      for (const line of this.openLines(order.id)) {
        lineNeed.set(line.id, this.remainingForLine(line));
      }
      let totalRequested = 0;
      for (const need of lineNeed.values()) totalRequested += need;

      const allocatedByLine = new Map<number, number>();
      for (const l of input.lines) {
        allocatedByLine.set(l.orderLineId, (allocatedByLine.get(l.orderLineId) ?? 0) + l.quantity);
        // Live layer availability check
        const layer = this.db
          .prepare(
            `SELECT remaining_quantity, inventory_relation_id, product_id, location_id
             FROM inventory_aging_layers WHERE id = ?`,
          )
          .get(l.agingLayerId) as
          | {
              remaining_quantity: number;
              inventory_relation_id: number;
              product_id: number;
              location_id: number;
            }
          | undefined;
        if (!layer) throw new ValidationError("picking_aging_layer_mismatch");
        if (Number(layer.inventory_relation_id) !== l.inventoryRelationId) {
          throw new ValidationError("picking_aging_layer_mismatch");
        }
        const layerReserved = Number(
          (
            this.db
              .prepare(
                `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS q
                 FROM inventory_reservations
                 WHERE aging_layer_id = ? AND status = 'active'`,
              )
              .get(l.agingLayerId) as { q: number }
          ).q,
        );
        if (Number(layer.remaining_quantity) - layerReserved < l.quantity) {
          throw new ValidationError("picking_layer_quantity_conflict");
        }
      }

      const totalShort = Math.max(0, totalRequested - totalPlanned);
      if (totalShort > 0 && !input.allowPartial) {
        throw new ValidationError("picking_insufficient_inventory");
      }

      const runStatus: OutboundAllocationRunRow["status"] =
        totalShort === 0 ? "completed" : "partial";
      const runNo = this.allocateRunNo();
      const runResult = this.db
        .prepare(
          `INSERT INTO outbound_allocation_runs (
             run_no, order_id, strategy_code, status, allow_partial,
             requested_quantity_total, allocated_quantity_total, shortage_quantity_total,
             previous_run_id, actor, metadata_json, created_at, completed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
        )
        .run(
          runNo,
          order.id,
          input.strategyCode === "MANUAL" ? "COMPOSITE" : input.strategyCode,
          runStatus,
          input.allowPartial ? 1 : 0,
          totalRequested,
          totalPlanned,
          totalShort,
          input.actor ?? null,
          JSON.stringify({ source: "smart_picking_layer_bound" }),
          now,
          now,
        );
      const runId = Number(runResult.lastInsertRowid);

      const bindings: Array<{
        allocationId: number;
        reservationId: number;
        agingLayerId: number;
        quantity: number;
      }> = [];

      for (const line of input.lines) {
        const created = this.createAllocationAndReservation({
          runId,
          orderId: order.id,
          lineId: line.orderLineId,
          productId: line.productId,
          locationId: line.locationId,
          batchNo: line.batchNo,
          inventoryRelationId: line.inventoryRelationId,
          quantity: line.quantity,
          strategyCode: input.strategyCode === "MANUAL" ? "COMPOSITE" : input.strategyCode,
          explanation: line.explanation ?? null,
          now,
          agingLayerId: line.agingLayerId,
        });
        bindings.push({
          allocationId: created.allocationId,
          reservationId: created.reservationId,
          agingLayerId: line.agingLayerId,
          quantity: line.quantity,
        });
      }

      for (const lineId of lineNeed.keys()) {
        this.recomputeLineAggregates(lineId);
      }

      this.db
        .prepare(
          `UPDATE outbound_orders SET status = 'allocated', on_hold_at = NULL, on_hold_by = NULL,
             on_hold_reason = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(now, order.id);

      this.appendAllocationEvent({
        orderId: order.id,
        runId,
        eventType: totalShort === 0 ? "run_completed" : "run_partial",
        actor: input.actor ?? null,
        message: `smart_picking layer-bound allocated=${totalPlanned} short=${totalShort}`,
      });

      const outcomes: AllocationLineOutcome[] = [];
      for (const [lineId, requested] of lineNeed) {
        const allocated = allocatedByLine.get(lineId) ?? 0;
        outcomes.push({
          orderLineId: lineId,
          requestedQuantity: requested,
          allocatedQuantity: allocated,
          shortQuantity: Math.max(0, requested - allocated),
        });
      }

      return {
        outcome: "allocated" as const,
        runId,
        runNo,
        orderId: order.id,
        orderStatus: "allocated",
        lines: outcomes,
        totals: {
          requestedQuantity: totalRequested,
          allocatedQuantity: totalPlanned,
          shortageQuantity: totalShort,
        },
        bindings,
      };
    });
    return run.immediate();
  }
}

function mapAllocationRow(row: Record<string, unknown>): OutboundAllocationRow {
  return {
    id: Number(row.id),
    allocation_no: String(row.allocation_no),
    run_id: Number(row.run_id),
    order_id: Number(row.order_id),
    order_line_id: Number(row.order_line_id),
    inventory_relation_id: Number(row.inventory_relation_id),
    product_id: Number(row.product_id),
    location_id: Number(row.location_id),
    location_code: String(row.location_code),
    batch_no: (row.batch_no as string | null) ?? null,
    quantity: Number(row.quantity),
    status: row.status as OutboundAllocationRow["status"],
    reservation_id: row.reservation_id == null ? null : Number(row.reservation_id),
    strategy_code: row.strategy_code as AllocationStrategyCode,
    explanation: row.explanation_json ? (JSON.parse(String(row.explanation_json)) as CandidateExplanation) : null,
    released_at: (row.released_at as string | null) ?? null,
    released_reason: (row.released_reason as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapRunRow(row: Record<string, unknown>): OutboundAllocationRunRow {
  return {
    id: Number(row.id),
    run_no: String(row.run_no),
    order_id: Number(row.order_id),
    strategy_code: row.strategy_code as AllocationStrategyCode,
    status: row.status as OutboundAllocationRunRow["status"],
    allow_partial: Number(row.allow_partial) === 1,
    requested_quantity_total: Number(row.requested_quantity_total),
    allocated_quantity_total: Number(row.allocated_quantity_total),
    shortage_quantity_total: Number(row.shortage_quantity_total),
    previous_run_id: row.previous_run_id == null ? null : Number(row.previous_run_id),
    actor: (row.actor as string | null) ?? null,
    created_at: String(row.created_at),
    completed_at: (row.completed_at as string | null) ?? null,
  };
}
