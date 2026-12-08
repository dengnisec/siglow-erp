import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { LocationCapacityService } from "./LocationCapacityService.js";
import { PutawayRecommendationService } from "./PutawayRecommendationService.js";
import { PutawayTaskService } from "./PutawayTaskService.js";
import { recordPutawayLegacyBypassAttempt } from "./legacyPutawayGuard.js";
import {
  BLOCKED_PUTAWAY_ROLES,
  STAGING_ROLES,
  type ExecutePutawayInput,
  type PutawayOverrideReason,
} from "./putawayTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

const OVERRIDE_REASONS = new Set<PutawayOverrideReason>([
  "physical_obstruction",
  "temporary_location_issue",
  "operator_efficiency",
  "location_label_problem",
  "capacity_data_incorrect",
  "supervisor_instruction",
  "other",
]);

/**
 * Formal putaway execution. Stock moves only via InventoryService.transferInventory.
 */
export class PutawayExecutionService {
  private readonly inventory: InventoryService;
  private readonly tasks: PutawayTaskService;
  private readonly recommend: PutawayRecommendationService;
  private readonly capacity: LocationCapacityService;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
    this.tasks = new PutawayTaskService(db);
    this.recommend = new PutawayRecommendationService(db);
    this.capacity = new LocationCapacityService(db);
  }

  private findDuplicateItem(deviceId: string, clientEventId: string) {
    return this.db
      .prepare(
        `SELECT * FROM putaway_task_items WHERE device_id = ? AND client_event_id = ?`,
      )
      .get(deviceId, clientEventId) as Record<string, unknown> | undefined;
  }

  private findDuplicateEvent(deviceId: string, clientEventId: string) {
    return this.db
      .prepare(
        `SELECT * FROM putaway_events WHERE device_id = ? AND client_event_id = ?`,
      )
      .get(deviceId, clientEventId) as Record<string, unknown> | undefined;
  }

  recordScanEvent(input: {
    taskId: number;
    eventType:
      | "task_start"
      | "scan_source"
      | "scan_product"
      | "scan_batch"
      | "scan_target"
      | "quantity_confirm"
      | "override";
    deviceId: string;
    clientEventId: string;
    operatorId?: string | null;
    payload?: Record<string, unknown>;
  }): { duplicate: boolean; eventId: number } {
    if (!input.deviceId?.trim() || !input.clientEventId?.trim()) {
      throw new ValidationError("putaway_duplicate_client_event");
    }
    const dup = this.findDuplicateEvent(input.deviceId, input.clientEventId);
    if (dup) {
      return { duplicate: true, eventId: Number(dup.id) };
    }

    const task = this.tasks.getTask(input.taskId);
    if (input.eventType === "scan_source") {
      const scanned = Number(input.payload?.locationId);
      if (scanned !== task.currentLocationId) {
        this.tasks.writeException(
          task.id,
          "putaway_source_mismatch",
          "error",
          "Source location scan mismatch",
        );
        throw new ValidationError("putaway_source_mismatch");
      }
    }
    if (input.eventType === "scan_product") {
      const scanned = Number(input.payload?.productId);
      if (scanned !== task.productId) {
        throw new ValidationError("putaway_product_mismatch");
      }
    }
    if (input.eventType === "scan_batch") {
      const scanned =
        input.payload?.batchNo == null ? null : String(input.payload.batchNo);
      if ((scanned ?? null) !== (task.batchNo ?? null)) {
        throw new ValidationError("putaway_batch_mismatch");
      }
    }

    try {
      this.db
        .prepare(
          `INSERT INTO putaway_events (
             task_id, run_id, event_type, payload_json, device_id, client_event_id, operator_id, created_at
           ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.taskId,
          input.eventType,
          JSON.stringify(input.payload ?? {}),
          input.deviceId,
          input.clientEventId,
          input.operatorId ?? null,
          nowIso(),
        );
    } catch (e) {
      const again = this.findDuplicateEvent(input.deviceId, input.clientEventId);
      if (again) return { duplicate: true, eventId: Number(again.id) };
      throw e;
    }

    if (input.eventType === "task_start" && task.status === "ready") {
      this.tasks.updateStatus(task.id, "in_progress");
    }

    const row = this.findDuplicateEvent(input.deviceId, input.clientEventId)!;
    return { duplicate: false, eventId: Number(row.id) };
  }

  /**
   * Hard-validate a target location for putaway (used for non-candidate overrides).
   */
  hardValidateTarget(
    taskId: number,
    targetLocationId: number,
    quantity: number,
  ): void {
    const task = this.tasks.getTask(taskId);
    if (quantity <= 0 || quantity > task.remainingQuantity) {
      throw new ValidationError("putaway_quantity_exceeded");
    }
    const loc = this.db
      .prepare(
        `SELECT * FROM locations WHERE id = ?`,
      )
      .get(targetLocationId) as Record<string, unknown> | undefined;
    if (!loc) throw new ValidationError("putaway_location_inactive");
    if (Number(loc.warehouse_id) !== task.warehouseId) {
      throw new ValidationError("putaway_source_mismatch");
    }
    if (String(loc.status) !== "active") {
      throw new ValidationError("putaway_location_inactive");
    }
    const role = String(loc.location_role);
    if (BLOCKED_PUTAWAY_ROLES.has(role)) {
      throw new ValidationError("putaway_location_blocked");
    }
    if (STAGING_ROLES.has(role)) {
      throw new ValidationError("putaway_location_type_incompatible");
    }

    const policy = task.policyId
      ? this.tasks.getPolicy(task.policyId)
      : this.tasks.ensureDefaultPolicy(task.warehouseId);
    const attrs = this.capacity.getProductAttrs(task.productId);
    const unitWeight = this.capacity.resolveEffectiveWeight(attrs, policy).value;
    const unitVolume = this.capacity.resolveEffectiveVolume(attrs, policy).value;
    const snap = this.capacity.snapshot(targetLocationId);
    this.capacity.assertFits(
      snap,
      quantity,
      unitWeight,
      unitVolume,
      attrs,
      policy.capacitySafetyMarginPercent,
    );

    if (!policy.allowMixedSku) {
      const other = this.db
        .prepare(
          `SELECT 1 AS x FROM product_locations
           WHERE location_id = ? AND product_id <> ? AND quantity > 0 LIMIT 1`,
        )
        .get(targetLocationId, task.productId);
      if (other) throw new ValidationError("putaway_product_incompatible");
    }
    if (!policy.allowMixedBatch) {
      const other = this.db
        .prepare(
          `SELECT 1 AS x FROM product_locations
           WHERE location_id = ? AND product_id = ?
             AND IFNULL(batch_no,'') <> IFNULL(?, '') AND quantity > 0 LIMIT 1`,
        )
        .get(targetLocationId, task.productId, task.batchNo);
      if (other) throw new ValidationError("putaway_product_incompatible");
    }
  }

  execute(input: ExecutePutawayInput): {
    duplicate: boolean;
    task: ReturnType<PutawayTaskService["getTask"]>;
    item: Record<string, unknown> | null;
    transfer: { outTxId: number; inTxId: number; correlationId: string } | null;
  } {
    if (!input.deviceId?.trim() || !input.clientEventId?.trim()) {
      throw new ValidationError("putaway_duplicate_client_event");
    }

    const dup = this.findDuplicateItem(input.deviceId, input.clientEventId);
    if (dup) {
      return {
        duplicate: true,
        task: this.tasks.getTask(Number(dup.task_id)),
        item: dup,
        transfer: null,
      };
    }

    return this.db.transaction(() => {
      const again = this.findDuplicateItem(input.deviceId, input.clientEventId);
      if (again) {
        return {
          duplicate: true,
          task: this.tasks.getTask(Number(again.task_id)),
          item: again,
          transfer: null,
        };
      }

      const task = this.tasks.getTask(input.taskId);
      if (["cancelled", "completed", "blocked"].includes(task.status)) {
        throw new ValidationError("putaway_task_not_ready");
      }
      if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
        throw new ValidationError("putaway_quantity_exceeded");
      }
      if (input.quantity > task.remainingQuantity) {
        throw new ValidationError("putaway_quantity_exceeded");
      }

      // Optional scan confirmations
      if (
        input.scannedSourceLocationId != null &&
        input.scannedSourceLocationId !== task.currentLocationId
      ) {
        throw new ValidationError("putaway_source_mismatch");
      }
      if (input.scannedProductId != null && input.scannedProductId !== task.productId) {
        throw new ValidationError("putaway_product_mismatch");
      }
      if (
        input.scannedBatchNo !== undefined &&
        input.scannedBatchNo !== null &&
        (input.scannedBatchNo ?? null) !== (task.batchNo ?? null)
      ) {
        throw new ValidationError("putaway_batch_mismatch");
      }

      let isOverride = false;
      let originalRecommended: number | null = null;
      let recommendationId: number | null = null;

      if (input.recommendationRunId != null) {
        const run = this.recommend.assertRunExecutable(input.recommendationRunId, task);
        originalRecommended = run.recommendedLocationId;
        const candidates = run.candidates ?? [];
        const match = candidates.find((c) => c.locationId === input.targetLocationId);
        if (match) {
          recommendationId = match.id;
          if (match.rank !== 1) {
            isOverride = true;
          }
        } else {
          isOverride = true;
          // Non-candidate: full hard re-validation
          this.hardValidateTarget(task.id, input.targetLocationId, input.quantity);
        }
      } else {
        // No recommendation binding — still hard validate
        this.hardValidateTarget(task.id, input.targetLocationId, input.quantity);
        isOverride = true;
      }

      if (isOverride) {
        if (!input.overrideReasonCode || !OVERRIDE_REASONS.has(input.overrideReasonCode)) {
          throw new ValidationError("putaway_override_reason_required");
        }
        const role = (input.role ?? "supervisor").toLowerCase();
        if (role === "operator") {
          // operators may override with reason (permission putaway.override)
        }
        this.db
          .prepare(
            `INSERT INTO putaway_overrides (
               task_id, run_id, original_location_id, selected_location_id,
               reason_code, reason_note, operator_id, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            task.id,
            input.recommendationRunId ?? null,
            originalRecommended,
            input.targetLocationId,
            input.overrideReasonCode,
            input.overrideReasonNote ?? null,
            input.operatorId ?? null,
            nowIso(),
          );
      } else {
        // Still re-check capacity in transaction even for primary recommendation
        this.hardValidateTarget(task.id, input.targetLocationId, input.quantity);
      }

      const lease = this.recommend.createCapacityLease({
        warehouseId: task.warehouseId,
        locationId: input.targetLocationId,
        taskId: task.id,
        runId: input.recommendationRunId ?? null,
        units: input.quantity,
        ttlSeconds: 60,
      });

      let transferResult: {
        outTransactionId: number;
        inTransactionId: number;
        correlationId: string;
      };
      try {
        const transferred = this.inventory.transferInventory({
          productId: task.productId,
          sourceLocationId: task.currentLocationId,
          targetLocationId: input.targetLocationId,
          batchNo: task.batchNo,
          quantity: input.quantity,
          sourceRef: task.taskNo,
          sourceId: task.id,
          correlationId: `putaway:${task.id}:${input.clientEventId}`,
          operatorId: input.operatorId ?? null,
          operatorNameSnapshot: input.operatorName ?? null,
          deviceRef: input.deviceId,
          remark: `putaway_task:${task.taskNo}`,
        });
        transferResult = {
          outTransactionId: transferred.outTransactionId,
          inTransactionId: transferred.inTransactionId,
          correlationId: transferred.correlationId,
        };
      } catch (e) {
        this.recommend.releaseLease(lease.leaseToken);
        this.tasks.writeException(
          task.id,
          "putaway_inventory_transfer_failed",
          "critical",
          e instanceof Error ? e.message : "transfer_failed",
        );
        throw e instanceof ValidationError
          ? e
          : new ValidationError("putaway_inventory_transfer_failed");
      }

      this.recommend.releaseLease(lease.leaseToken);

      const execNo =
        Number(
          (
            this.db
              .prepare(
                `SELECT COALESCE(MAX(execution_no), 0) AS n FROM putaway_task_items WHERE task_id = ?`,
              )
              .get(task.id) as { n: number }
          ).n,
        ) + 1;

      const itemResult = this.db
        .prepare(
          `INSERT INTO putaway_task_items (
             task_id, execution_no, target_location_id, quantity,
             recommendation_run_id, recommendation_id,
             inventory_transaction_out_id, inventory_transaction_in_id,
             correlation_id, operator_id, device_id, client_event_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          task.id,
          execNo,
          input.targetLocationId,
          input.quantity,
          input.recommendationRunId ?? null,
          recommendationId,
          transferResult.outTransactionId,
          transferResult.inTransactionId,
          transferResult.correlationId,
          input.operatorId ?? null,
          input.deviceId,
          input.clientEventId,
          nowIso(),
        );

      const newPutaway = task.quantityPutaway + input.quantity;
      let newStatus: string;
      if (newPutaway >= task.quantityToPutaway) newStatus = "completed";
      else if (newPutaway > 0) newStatus = "partially_completed";
      else newStatus = "in_progress";

      this.db
        .prepare(
          `UPDATE putaway_tasks
           SET quantity_putaway = ?, status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(newPutaway, newStatus, nowIso(), task.id);

      this.tasks.writeEvent(
        task.id,
        input.recommendationRunId ?? null,
        "transfer_commit",
        {
          quantity: input.quantity,
          targetLocationId: input.targetLocationId,
          outTx: transferResult.outTransactionId,
          inTx: transferResult.inTransactionId,
        },
        {
          deviceId: input.deviceId,
          clientEventId: `${input.clientEventId}:evt`,
          operatorId: input.operatorId ?? null,
        },
      );

      const item = this.db
        .prepare(`SELECT * FROM putaway_task_items WHERE id = ?`)
        .get(itemResult.lastInsertRowid) as Record<string, unknown>;

      return {
        duplicate: false,
        task: this.tasks.getTask(task.id),
        item,
        transfer: {
          outTxId: transferResult.outTransactionId,
          inTxId: transferResult.inTransactionId,
          correlationId: transferResult.correlationId,
        },
      };
    })();
  }

  /** Reject legacy direct location assignment attempts. */
  rejectLegacyBypass(details: {
    source: string;
    actor?: string | null;
    warehouseId?: number | null;
    productId?: number | null;
    locationId?: number | null;
  }): never {
    recordPutawayLegacyBypassAttempt(this.db, details);
    throw new ValidationError("putaway_legacy_bypass_attempt");
  }
}
