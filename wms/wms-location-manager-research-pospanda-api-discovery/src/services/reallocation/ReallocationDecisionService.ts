import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { AvailabilityService } from "../allocation/AvailabilityService.js";
import { DynamicReallocationService } from "./DynamicReallocationService.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

/**
 * Applies approved reallocation: partial reservation release, replacement alloc/res,
 * execution patch for task/wave. Single IMMEDIATE transaction.
 */
export class ReallocationDecisionService {
  private readonly realloc: DynamicReallocationService;
  private readonly availability: AvailabilityService;

  constructor(private readonly db: SqliteDatabase) {
    this.realloc = new DynamicReallocationService(db);
    this.availability = new AvailabilityService(db);
  }

  private nextAllocNo(): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO outbound_allocation_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db.prepare(`SELECT last_seq AS s FROM outbound_allocation_sequences WHERE day = ?`).get(day) as {
        s: number;
      }
    ).s;
    return `ALLOC-${day}-${String(seq).padStart(6, "0")}`;
  }

  private nextResNo(): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO inventory_reservation_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db.prepare(`SELECT last_seq AS s FROM inventory_reservation_sequences WHERE day = ?`).get(day) as {
        s: number;
      }
    ).s;
    return `RES-${day}-${String(seq).padStart(6, "0")}`;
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

  apply(input: {
    requestId: number;
    snapshotToken?: string | null;
    actor?: string | null;
    clientApplyId?: string | null;
  }): { requestId: number; patchSetId: number; appliedQuantity: number } {
    const requestId = validatePositiveInt("requestId", input.requestId);

    // Idempotent: already applied
    const existing = this.db
      .prepare(`SELECT status FROM reallocation_requests WHERE id = ?`)
      .get(requestId) as { status: string } | undefined;
    if (!existing) throw new NotFoundError("REALLOCATION_REQUEST_NOT_FOUND");
    if (existing.status === "applied" || existing.status === "partially_applied") {
      const patch = this.db
        .prepare(`SELECT id FROM execution_patch_sets WHERE request_id = ? ORDER BY id DESC LIMIT 1`)
        .get(requestId) as { id: number } | undefined;
      const links = this.db
        .prepare(
          `SELECT COALESCE(SUM(quantity),0) AS q FROM reallocation_links
           WHERE request_id = ? AND link_type = 'replacement_allocation'`,
        )
        .get(requestId) as { q: number };
      return { requestId, patchSetId: patch?.id ?? 0, appliedQuantity: links.q };
    }

    const runTx = this.db.transaction(() => {
      const request = this.realloc.getRequest(requestId);
      if (!["approved", "partially_approved"].includes(String(request.status))) {
        throw new ValidationError("REQUEST_NOT_APPROVED");
      }

      // Guard completed task/wave
      if (request.picking_task_id != null) {
        const task = this.db
          .prepare(`SELECT status FROM picking_tasks WHERE id = ?`)
          .get(Number(request.picking_task_id)) as { status: string } | undefined;
        if (task && ["completed", "completed_with_shortage", "cancelled"].includes(task.status)) {
          throw new ValidationError("task_completed_before_patch");
        }
      }
      if (request.wave_id != null) {
        const wave = this.db
          .prepare(`SELECT status FROM picking_waves WHERE id = ?`)
          .get(Number(request.wave_id)) as { status: string } | undefined;
        if (!wave) throw new ValidationError("WAVE_NOT_FOUND");
        if (["completed", "completed_with_shortage", "cancelled"].includes(wave.status)) {
          throw new ValidationError("wave_completed_before_patch");
        }
        if (wave.status === "conflict") {
          throw new ValidationError("execution_patch_conflict");
        }
        if (wave.status === "stale") {
          throw new ValidationError("wave_stale");
        }
      }

      const decision = this.db
        .prepare(
          `SELECT * FROM reallocation_decisions
           WHERE request_id = ? AND decision_type IN ('approve_recommended','approve_selected','approve_partial')
           ORDER BY id DESC LIMIT 1`,
        )
        .get(requestId) as Record<string, unknown> | undefined;
      if (!decision) throw new ValidationError("DECISION_REQUIRED");

      const runId = decision.run_id != null ? Number(decision.run_id) : null;
      const runRow = runId
        ? (this.db.prepare(`SELECT * FROM reallocation_runs WHERE id = ?`).get(runId) as
            | Record<string, unknown>
            | undefined)
        : undefined;
      if (input.snapshotToken && runRow && String(runRow.snapshot_token) !== input.snapshotToken) {
        throw new ValidationError("replacement_revision_changed");
      }

      const recoveryRequired = this.realloc.computeRecoveryRequired({
        pickingTaskItemId: request.picking_task_item_id != null ? Number(request.picking_task_item_id) : null,
        waveItemId: request.wave_item_id != null ? Number(request.wave_item_id) : null,
        originalAllocationId: Number(request.original_allocation_id),
      });
      if (recoveryRequired <= 0) throw new ValidationError("recovery_quantity_mismatch");

      const selectedIds: number[] = decision.selected_candidate_ids_json
        ? (JSON.parse(String(decision.selected_candidate_ids_json)) as number[])
        : [];
      if (selectedIds.length === 0) throw new ValidationError("NO_CANDIDATES_SELECTED");

      const originalAlloc = this.db
        .prepare(`SELECT * FROM outbound_allocations WHERE id = ?`)
        .get(Number(request.original_allocation_id)) as Record<string, unknown> | undefined;
      if (!originalAlloc) throw new ValidationError("original_allocation_missing");

      const originalResId =
        request.original_reservation_id != null
          ? Number(request.original_reservation_id)
          : originalAlloc.reservation_id != null
            ? Number(originalAlloc.reservation_id)
            : null;
      if (originalResId == null) throw new ValidationError("original_reservation_missing");

      const originalRes = this.db
        .prepare(`SELECT * FROM inventory_reservations WHERE id = ?`)
        .get(originalResId) as Record<string, unknown> | undefined;
      if (!originalRes || String(originalRes.status) !== "active") {
        throw new ValidationError("original_reservation_missing");
      }

      const approvedCap = Number(decision.approved_quantity) || recoveryRequired;
      let toApply = Math.min(recoveryRequired, approvedCap);

      const selections: Array<{
        candidateId: number;
        inventoryRelationId: number;
        locationId: number;
        batchNo: string | null;
        quantity: number;
      }> = [];

      for (const cid of selectedIds) {
        if (toApply <= 0) break;
        const cand = this.db
          .prepare(`SELECT * FROM reallocation_candidates WHERE id = ? AND request_id = ?`)
          .get(cid, requestId) as Record<string, unknown> | undefined;
        if (!cand) throw new ValidationError("CANDIDATE_NOT_FOUND");

        const relationId = Number(cand.inventory_relation_id);
        const pl = this.db
          .prepare(`SELECT quantity, revision FROM product_locations WHERE id = ?`)
          .get(relationId) as { quantity: number; revision: number } | undefined;
        if (!pl) throw new ValidationError("replacement_candidate_unavailable");

        const available = this.availability.available(relationId, pl.quantity);
        const want = Math.min(toApply, Number(cand.suggested_quantity), available);
        if (want <= 0) {
          throw new ValidationError("replacement_candidate_unavailable");
        }
        selections.push({
          candidateId: cid,
          inventoryRelationId: relationId,
          locationId: Number(cand.location_id),
          batchNo: cand.batch_no != null ? String(cand.batch_no) : null,
          quantity: want,
        });
        toApply -= want;
      }

      const appliedQuantity = selections.reduce((s, x) => s + x.quantity, 0);
      if (appliedQuantity <= 0) throw new ValidationError("replacement_candidate_unavailable");

      const ts = nowIso();
      const actor = input.actor ?? null;

      // Partial release original reservation (only unpicked recovery portion)
      const currentActive = Number(
        originalRes.active_quantity != null ? originalRes.active_quantity : originalRes.quantity,
      );
      const releaseQty = Math.min(appliedQuantity, currentActive);
      const newActive = currentActive - releaseQty;
      if (newActive < 0) throw new ValidationError("replacement_overreserved");

      if (newActive === 0) {
        this.db
          .prepare(
            `UPDATE inventory_reservations
             SET status = 'released', active_quantity = 0, released_at = ?, released_by = ?,
                 released_reason = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(ts, actor, "reallocation_partial_release", ts, originalResId);
      } else {
        this.db
          .prepare(
            `UPDATE inventory_reservations
             SET active_quantity = ?, released_reason = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(newActive, "reallocation_partial_release", ts, originalResId);
      }

      this.db
        .prepare(
          `INSERT INTO reallocation_links (
             request_id, run_id, link_type, original_allocation_id, original_reservation_id,
             released_quantity, quantity, metadata_json, created_at
           ) VALUES (?, ?, 'reservation_partial_release', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          requestId,
          runId,
          Number(originalAlloc.id),
          originalResId,
          releaseQty,
          releaseQty,
          JSON.stringify({ previousActive: currentActive, newActive }),
          ts,
        );
      this.writeEvent(
        requestId,
        "original_reservation_partially_released",
        actor,
        `Released ${releaseQty}`,
        { releaseQty, newActive },
        runId,
      );

      // Mark original allocation lifecycle (immutable location/batch/qty)
      const lifecycle =
        newActive === 0 && releaseQty >= Number(originalAlloc.quantity) ? "replaced" : "partially_replaced";
      this.db
        .prepare(
          `UPDATE outbound_allocations
           SET lifecycle_status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(lifecycle, ts, Number(originalAlloc.id));
      if (lifecycle === "replaced") {
        this.db
          .prepare(
            `UPDATE outbound_allocations SET status = 'superseded', updated_at = ? WHERE id = ?`,
          )
          .run(ts, Number(originalAlloc.id));
      }

      // Create dummy run for allocation FK (reuse allocation run table)
      const allocRunNo = (() => {
        const day = dayKey();
        this.db
          .prepare(
            `INSERT INTO outbound_allocation_run_sequences (day, last_seq) VALUES (?, 1)
             ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
          )
          .run(day);
        const seq = (
          this.db
            .prepare(`SELECT last_seq AS s FROM outbound_allocation_run_sequences WHERE day = ?`)
            .get(day) as { s: number }
        ).s;
        return `ARUN-${day}-${String(seq).padStart(6, "0")}`;
      })();
      const allocRunRes = this.db
        .prepare(
          `INSERT INTO outbound_allocation_runs (
             run_no, order_id, strategy_code, status, allow_partial,
             requested_quantity_total, allocated_quantity_total, shortage_quantity_total,
             actor, metadata_json, created_at, completed_at
           ) VALUES (?, ?, 'COMPOSITE', 'completed', 1, ?, ?, 0, ?, ?, ?, ?)`,
        )
        .run(
          allocRunNo,
          Number(request.outbound_order_id),
          appliedQuantity,
          appliedQuantity,
          actor,
          JSON.stringify({ reallocationRequestId: requestId }),
          ts,
          ts,
        );
      const allocRunId = Number(allocRunRes.lastInsertRowid);

      const replacementAllocIds: number[] = [];
      const replacementResIds: number[] = [];

      for (const sel of selections) {
        // Re-check available inside loop (concurrency)
        const pl = this.db
          .prepare(`SELECT quantity FROM product_locations WHERE id = ?`)
          .get(sel.inventoryRelationId) as { quantity: number };
        const available = this.availability.available(sel.inventoryRelationId, pl.quantity);
        if (available < sel.quantity) {
          throw new ValidationError("replacement_overreserved");
        }

        const allocationNo = this.nextAllocNo();
        const explanation = JSON.stringify({
          reasonCode: "dynamic_reallocation_replacement",
          reallocationRequestId: requestId,
          replacementOf: Number(originalAlloc.id),
        });
        const aRes = this.db
          .prepare(
            `INSERT INTO outbound_allocations (
               allocation_no, run_id, order_id, order_line_id, inventory_relation_id, product_id,
               location_id, batch_no, quantity, status, strategy_code, explanation_json,
               replacement_of_allocation_id, reallocation_request_id, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'COMPOSITE', ?, ?, ?, ?, ?)`,
          )
          .run(
            allocationNo,
            allocRunId,
            Number(request.outbound_order_id),
            Number(request.outbound_order_line_id),
            sel.inventoryRelationId,
            Number(request.product_id),
            sel.locationId,
            sel.batchNo,
            sel.quantity,
            explanation,
            Number(originalAlloc.id),
            requestId,
            ts,
            ts,
          );
        const newAllocId = Number(aRes.lastInsertRowid);
        replacementAllocIds.push(newAllocId);

        const reservationNo = this.nextResNo();
        const rRes = this.db
          .prepare(
            `INSERT INTO inventory_reservations (
               reservation_no, inventory_relation_id, product_id, location_id, batch_no,
               order_id, order_line_id, allocation_id, run_id, quantity, status,
               active_quantity, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
          )
          .run(
            reservationNo,
            sel.inventoryRelationId,
            Number(request.product_id),
            sel.locationId,
            sel.batchNo,
            Number(request.outbound_order_id),
            Number(request.outbound_order_line_id),
            newAllocId,
            allocRunId,
            sel.quantity,
            sel.quantity,
            ts,
            ts,
          );
        const newResId = Number(rRes.lastInsertRowid);
        replacementResIds.push(newResId);
        this.db
          .prepare(`UPDATE outbound_allocations SET reservation_id = ? WHERE id = ?`)
          .run(newResId, newAllocId);

        this.db
          .prepare(
            `INSERT INTO reallocation_links (
               request_id, run_id, link_type, original_allocation_id, original_reservation_id,
               replacement_allocation_id, replacement_reservation_id, quantity, created_at
             ) VALUES (?, ?, 'replacement_allocation', ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            requestId,
            runId,
            Number(originalAlloc.id),
            originalResId,
            newAllocId,
            newResId,
            sel.quantity,
            ts,
          );
        this.db
          .prepare(
            `INSERT INTO reallocation_links (
               request_id, run_id, link_type, original_allocation_id, original_reservation_id,
               replacement_allocation_id, replacement_reservation_id, quantity, created_at
             ) VALUES (?, ?, 'replacement_reservation', ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            requestId,
            runId,
            Number(originalAlloc.id),
            originalResId,
            newAllocId,
            newResId,
            sel.quantity,
            ts,
          );

        this.writeEvent(
          requestId,
          "replacement_allocation_created",
          actor,
          allocationNo,
          { newAllocId, quantity: sel.quantity, locationId: sel.locationId, batchNo: sel.batchNo },
          runId,
        );
        this.writeEvent(
          requestId,
          "replacement_reservation_created",
          actor,
          reservationNo,
          { newResId, quantity: sel.quantity },
          runId,
        );
      }

      // Update recovered_quantity on item (do not erase short history)
      if (request.picking_task_item_id != null) {
        this.db
          .prepare(
            `UPDATE picking_task_items
             SET recovered_quantity = recovered_quantity + ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(appliedQuantity, ts, Number(request.picking_task_item_id));
      }
      if (request.wave_item_id != null) {
        this.db
          .prepare(
            `UPDATE picking_wave_task_items
             SET recovered_quantity = recovered_quantity + ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(appliedQuantity, ts, Number(request.wave_item_id));
      }

      // Recompute line allocated aggregates from active reservations
      const lineId = Number(request.outbound_order_line_id);
      const activeAllocated = (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS q
             FROM inventory_reservations WHERE order_line_id = ? AND status = 'active'`,
          )
          .get(lineId) as { q: number }
      ).q;
      const line = this.db
        .prepare(`SELECT ordered_quantity, cancelled_quantity FROM outbound_order_items WHERE id = ?`)
        .get(lineId) as { ordered_quantity: number; cancelled_quantity: number };
      const shortAlloc = Math.max(0, line.ordered_quantity - line.cancelled_quantity - activeAllocated);
      this.db
        .prepare(
          `UPDATE outbound_order_items
           SET planned_quantity = ?, allocated_quantity = ?, short_quantity = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(activeAllocated, activeAllocated, shortAlloc, ts, lineId);

      // Execution patch
      const patchSetId = new ExecutionPatchService(this.db).applyPatch({
        requestId,
        orderId: Number(request.outbound_order_id),
        pickingTaskId: request.picking_task_id != null ? Number(request.picking_task_id) : null,
        waveId: request.wave_id != null ? Number(request.wave_id) : null,
        waveItemId: request.wave_item_id != null ? Number(request.wave_item_id) : null,
        pickingTaskItemId:
          request.picking_task_item_id != null ? Number(request.picking_task_item_id) : null,
        productId: Number(request.product_id),
        lineId,
        replacements: selections.map((s, i) => ({
          allocationId: replacementAllocIds[i]!,
          reservationId: replacementResIds[i]!,
          locationId: s.locationId,
          batchNo: s.batchNo,
          quantity: s.quantity,
          inventoryRelationId: s.inventoryRelationId,
        })),
        actor,
      });

      this.db
        .prepare(
          `INSERT INTO reallocation_links (
             request_id, run_id, link_type, quantity, metadata_json, created_at
           ) VALUES (?, ?, 'execution_patch', ?, ?, ?)`,
        )
        .run(requestId, runId, appliedQuantity, JSON.stringify({ patchSetId }), ts);

      if (runId != null) {
        this.db
          .prepare(
            `UPDATE reallocation_runs
             SET status = 'committed', allocated_quantity = ?, unmet_quantity = ?, completed_at = ?
             WHERE id = ?`,
          )
          .run(appliedQuantity, Math.max(0, recoveryRequired - appliedQuantity), ts, runId);
      }

      const finalStatus =
        appliedQuantity < recoveryRequired ? "partially_applied" : "applied";
      this.db
        .prepare(
          `UPDATE reallocation_requests
           SET status = ?, resolved_by = ?, resolved_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(finalStatus, actor, ts, ts, requestId);

      this.db
        .prepare(
          `INSERT INTO outbound_order_events (outbound_order_id, event_type, actor, message, metadata_json, created_at)
           VALUES (?, 'reallocation_applied', ?, ?, ?, ?)`,
        )
        .run(
          Number(request.outbound_order_id),
          actor,
          `Reallocation ${finalStatus}`,
          JSON.stringify({ requestId, appliedQuantity, patchSetId }),
          ts,
        );

      this.writeEvent(
        requestId,
        finalStatus === "applied" ? "reallocation_applied" : "reallocation_partially_applied",
        actor,
        finalStatus,
        { appliedQuantity, patchSetId },
        runId,
      );

      return { requestId, patchSetId, appliedQuantity };
    });

    return runTx.immediate();
  }
}

export class ExecutionPatchService {
  constructor(private readonly db: SqliteDatabase) {}

  applyPatch(input: {
    requestId: number;
    orderId: number;
    pickingTaskId: number | null;
    waveId: number | null;
    waveItemId: number | null;
    pickingTaskItemId: number | null;
    productId: number;
    lineId: number;
    replacements: Array<{
      allocationId: number;
      reservationId: number;
      locationId: number;
      batchNo: string | null;
      quantity: number;
      inventoryRelationId: number;
    }>;
    actor: string | null;
  }): number {
    const ts = nowIso();
    const patchRes = this.db
      .prepare(
        `INSERT INTO execution_patch_sets (
           request_id, outbound_order_id, picking_task_id, wave_id, route_id, status,
           summary_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, NULL, 'applied', ?, ?, ?)`,
      )
      .run(
        input.requestId,
        input.orderId,
        input.pickingTaskId,
        input.waveId,
        JSON.stringify({
          replacementCount: input.replacements.length,
          totalQty: input.replacements.reduce((s, r) => s + r.quantity, 0),
        }),
        ts,
        ts,
      );
    const patchSetId = Number(patchRes.lastInsertRowid);

    const insertItem = this.db.prepare(
      `INSERT INTO execution_patch_items (
         patch_set_id, patch_kind, target_table, target_id, sequence_no,
         allocation_id, reservation_id, quantity, metadata_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    if (input.pickingTaskId != null) {
      this.patchPickingTask(input, patchSetId, insertItem, ts);
    } else if (input.waveId != null) {
      this.patchWave(input, patchSetId, insertItem, ts);
    }

    this.db
      .prepare(
        `INSERT INTO reallocation_events (request_id, event_type, actor, message, metadata_json, created_at)
         VALUES (?, 'execution_patch_created', ?, ?, ?, ?)`,
      )
      .run(
        input.requestId,
        input.actor,
        "Execution patch applied",
        JSON.stringify({ patchSetId }),
        ts,
      );

    return patchSetId;
  }

  private patchPickingTask(
    input: {
      requestId: number;
      pickingTaskId: number | null;
      productId: number;
      lineId: number;
      replacements: Array<{
        allocationId: number;
        reservationId: number;
        locationId: number;
        batchNo: string | null;
        quantity: number;
      }>;
    },
    patchSetId: number,
    insertItem: { run: (...args: unknown[]) => unknown },
    ts: string,
  ): void {
    const taskId = input.pickingTaskId!;
    const task = this.db.prepare(`SELECT * FROM picking_tasks WHERE id = ?`).get(taskId) as Record<
      string,
      unknown
    >;
    if (!task) throw new ValidationError("TASK_NOT_FOUND");
    const routeId = Number(task.route_id);

    const product = this.db
      .prepare(`SELECT reference, barcode FROM products WHERE id = ?`)
      .get(input.productId) as { reference: string; barcode: string | null };

    for (const rep of input.replacements) {
      const loc = this.db
        .prepare(`SELECT location_code FROM locations WHERE id = ?`)
        .get(rep.locationId) as { location_code: string };

      const maxRouteSeq = (
        this.db
          .prepare(`SELECT COALESCE(MAX(sequence_no), 0) AS s FROM outbound_route_stops WHERE route_id = ?`)
          .get(routeId) as { s: number }
      ).s;
      const routeStopRes = this.db
        .prepare(
          `INSERT INTO outbound_route_stops (
             route_id, sequence_no, location_id, location_code_snapshot, stop_type,
             allocation_count, total_quantity, instruction, explanation_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'pick', 1, ?, 'recovery_patch', ?, ?, ?)`,
        )
        .run(
          routeId,
          maxRouteSeq + 1,
          rep.locationId,
          loc.location_code,
          rep.quantity,
          JSON.stringify({ recovery: true, requestId: input.requestId }),
          ts,
          ts,
        );
      const routeStopId = Number(routeStopRes.lastInsertRowid);

      this.db
        .prepare(
          `INSERT INTO outbound_route_stop_allocations (
             route_stop_id, allocation_id, reservation_id, outbound_order_line_id,
             product_id, batch_no, quantity, sequence_within_stop, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          routeStopId,
          rep.allocationId,
          rep.reservationId,
          input.lineId,
          input.productId,
          rep.batchNo,
          rep.quantity,
          ts,
        );

      insertItem.run(
        patchSetId,
        "route_stop_added",
        "outbound_route_stops",
        routeStopId,
        maxRouteSeq + 1,
        rep.allocationId,
        rep.reservationId,
        rep.quantity,
        JSON.stringify({ recovery: true }),
        ts,
      );

      const maxSeq = (
        this.db
          .prepare(`SELECT COALESCE(MAX(sequence_no), 0) AS s FROM picking_task_stops WHERE picking_task_id = ?`)
          .get(taskId) as { s: number }
      ).s;
      const seq = maxSeq + 1;

      const stopRes = this.db
        .prepare(
          `INSERT INTO picking_task_stops (
             picking_task_id, route_stop_id, sequence_no, location_id, location_code_snapshot,
             status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(taskId, routeStopId, seq, rep.locationId, loc.location_code, ts, ts);
      const stopId = Number(stopRes.lastInsertRowid);

      const itemRes = this.db
        .prepare(
          `INSERT INTO picking_task_items (
             picking_task_stop_id, picking_task_id, allocation_id, reservation_id,
             outbound_order_line_id, product_id, product_reference_snapshot, barcode_snapshot,
             batch_no, required_quantity, picked_quantity, short_quantity, recovered_quantity,
             status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 'pending', ?, ?)`,
        )
        .run(
          stopId,
          taskId,
          rep.allocationId,
          rep.reservationId,
          input.lineId,
          input.productId,
          product.reference,
          product.barcode,
          rep.batchNo,
          rep.quantity,
          ts,
          ts,
        );
      const itemId = Number(itemRes.lastInsertRowid);

      insertItem.run(
        patchSetId,
        "task_stop_added",
        "picking_task_stops",
        stopId,
        seq,
        rep.allocationId,
        rep.reservationId,
        rep.quantity,
        JSON.stringify({ recovery: true, originalLocationKept: true }),
        ts,
      );
      insertItem.run(
        patchSetId,
        "task_item_added",
        "picking_task_items",
        itemId,
        seq,
        rep.allocationId,
        rep.reservationId,
        rep.quantity,
        JSON.stringify({ recovery: true }),
        ts,
      );

      this.db
        .prepare(
          `INSERT INTO picking_task_events (
             picking_task_id, outbound_order_id, event_type, actor, message, metadata_json, created_at
           ) VALUES (?, ?, 'task_patch_created', ?, ?, ?, ?)`,
        )
        .run(
          taskId,
          Number(task.outbound_order_id),
          null,
          "Recovery stop added",
          JSON.stringify({ stopId, itemId, requestId: input.requestId }),
          ts,
        );
    }
  }

  private patchWave(
    input: {
      requestId: number;
      waveId: number | null;
      productId: number;
      lineId: number;
      orderId: number;
      replacements: Array<{
        allocationId: number;
        reservationId: number;
        locationId: number;
        batchNo: string | null;
        quantity: number;
      }>;
    },
    patchSetId: number,
    insertItem: { run: (...args: unknown[]) => unknown },
    ts: string,
  ): void {
    const waveId = input.waveId!;
    const wave = this.db.prepare(`SELECT * FROM picking_waves WHERE id = ?`).get(waveId) as Record<
      string,
      unknown
    >;
    if (!wave) throw new ValidationError("WAVE_NOT_FOUND");
    if (["completed", "completed_with_shortage", "cancelled"].includes(String(wave.status))) {
      throw new ValidationError("wave_completed_before_patch");
    }
    if (String(wave.status) === "conflict") {
      throw new ValidationError("execution_patch_conflict");
    }
    if (String(wave.status) === "stale") {
      throw new ValidationError("wave_stale");
    }

    const product = this.db
      .prepare(`SELECT reference, barcode FROM products WHERE id = ?`)
      .get(input.productId) as { reference: string; barcode: string | null };

    const wo = this.db
      .prepare(
        `SELECT route_id FROM picking_wave_orders WHERE wave_id = ? AND outbound_order_id = ? LIMIT 1`,
      )
      .get(waveId, input.orderId) as { route_id: number } | undefined;
    if (!wo?.route_id) throw new ValidationError("WAVE_ORDER_ROUTE_MISSING");

    // Prefer Wave Recovery Task when the original main route has no remaining open stops.
    // Never rewrite completed / historical stops — only append recovery stops for this order.
    const openMainStops = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM picking_wave_stops
           WHERE wave_id = ? AND status NOT IN ('completed','partially_completed','skipped')
             AND id NOT IN (
               SELECT target_id FROM execution_patch_items
               WHERE patch_kind IN ('wave_stop_added','recovery_task_created')
                 AND target_table = 'picking_wave_stops' AND target_id IS NOT NULL
             )`,
        )
        .get(waveId) as { c: number }
    ).c;
    const mainRouteCompleted = openMainStops === 0;
    const stopPatchKind = mainRouteCompleted ? "recovery_task_created" : "wave_stop_added";

    for (const rep of input.replacements) {
      const loc = this.db
        .prepare(`SELECT location_code FROM locations WHERE id = ?`)
        .get(rep.locationId) as { location_code: string };

      const maxSeq = (
        this.db
          .prepare(`SELECT COALESCE(MAX(sequence_no), 0) AS s FROM picking_wave_stops WHERE wave_id = ?`)
          .get(waveId) as { s: number }
      ).s;
      const seq = maxSeq + 1;

      const stopRes = this.db
        .prepare(
          `INSERT INTO picking_wave_stops (
             wave_id, sequence_no, location_id, location_code_snapshot, zone_id, status,
             order_count, item_count, total_quantity, created_at, updated_at
           ) VALUES (?, ?, ?, ?, NULL, 'pending', 1, 1, ?, ?, ?)`,
        )
        .run(waveId, seq, rep.locationId, loc.location_code, rep.quantity, ts, ts);
      const stopId = Number(stopRes.lastInsertRowid);

      const itemRes = this.db
        .prepare(
          `INSERT INTO picking_wave_task_items (
             wave_id, wave_stop_id, outbound_order_id, outbound_order_line_id,
             allocation_id, reservation_id, route_id, route_stop_id, product_id,
             product_reference_snapshot, barcode_snapshot, batch_no,
             required_quantity, picked_quantity, short_quantity, recovered_quantity,
             status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 0, 0, 0, 'pending', ?, ?)`,
        )
        .run(
          waveId,
          stopId,
          input.orderId,
          input.lineId,
          rep.allocationId,
          rep.reservationId,
          wo.route_id,
          input.productId,
          product.reference,
          product.barcode,
          rep.batchNo,
          rep.quantity,
          ts,
          ts,
        );
      const itemId = Number(itemRes.lastInsertRowid);

      insertItem.run(
        patchSetId,
        stopPatchKind,
        "picking_wave_stops",
        stopId,
        seq,
        rep.allocationId,
        rep.reservationId,
        rep.quantity,
        JSON.stringify({
          recovery: true,
          recoveryTask: mainRouteCompleted,
          orderId: input.orderId,
          originalStopsPreserved: true,
        }),
        ts,
      );
      insertItem.run(
        patchSetId,
        "wave_item_added",
        "picking_wave_task_items",
        itemId,
        seq,
        rep.allocationId,
        rep.reservationId,
        rep.quantity,
        JSON.stringify({
          recovery: true,
          recoveryTask: mainRouteCompleted,
          orderId: input.orderId,
        }),
        ts,
      );

      this.db
        .prepare(
          `INSERT INTO picking_wave_events (wave_id, event_type, actor, message, metadata_json, created_at)
           VALUES (?, 'wave_recovery_created', ?, ?, ?, ?)`,
        )
        .run(
          waveId,
          null,
          mainRouteCompleted
            ? "Wave recovery task created for single order (main route complete)"
            : "Wave recovery stop for single order",
          JSON.stringify({
            stopId,
            itemId,
            orderId: input.orderId,
            requestId: input.requestId,
            recoveryTask: mainRouteCompleted,
          }),
          ts,
        );
    }

    this.db
      .prepare(
        `UPDATE picking_waves
         SET stop_count = (SELECT COUNT(*) FROM picking_wave_stops WHERE wave_id = ?),
             line_count = (SELECT COUNT(*) FROM picking_wave_task_items WHERE wave_id = ?),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(waveId, waveId, ts, waveId);
  }

  getPatchDetail(patchSetId: number): Record<string, unknown> {
    const id = validatePositiveInt("patchSetId", patchSetId);
    const set = this.db.prepare(`SELECT * FROM execution_patch_sets WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!set) throw new NotFoundError("PATCH_SET_NOT_FOUND");
    const items = this.db
      .prepare(`SELECT * FROM execution_patch_items WHERE patch_set_id = ? ORDER BY id`)
      .all(id) as Array<Record<string, unknown>>;
    return { patch: set, items };
  }
}
