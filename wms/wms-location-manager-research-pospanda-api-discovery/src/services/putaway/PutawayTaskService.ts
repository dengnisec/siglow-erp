import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import type {
  CreatePutawayTaskInput,
  PutawayPolicy,
  PutawayPolicyInput,
  PutawayTask,
  PutawayTaskItem,
  PutawayTaskStatus,
  UnknownDataStrategy,
} from "./putawayTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function mapPolicy(row: Record<string, unknown>): PutawayPolicy {
  return {
    id: Number(row.id),
    warehouseId: Number(row.warehouse_id),
    policyCode: String(row.policy_code),
    topN: Number(row.top_n),
    capacitySafetyMarginPercent: Number(row.capacity_safety_margin_percent),
    weightSameProduct: Number(row.weight_same_product),
    weightSameBatch: Number(row.weight_same_batch),
    weightAbcProximity: Number(row.weight_abc_proximity),
    weightPickingDistance: Number(row.weight_picking_distance),
    weightCapacityFit: Number(row.weight_capacity_fit),
    weightEmptyLocation: Number(row.weight_empty_location),
    weightLowFragmentation: Number(row.weight_low_fragmentation),
    weightLowLevelHeavy: Number(row.weight_low_level_heavy),
    weightExpiryAccess: Number(row.weight_expiry_access),
    unknownDimensionStrategy: row.unknown_dimension_strategy as UnknownDataStrategy,
    unknownWeightStrategy: row.unknown_weight_strategy as UnknownDataStrategy,
    fallbackWeightG: row.fallback_weight_g == null ? null : Number(row.fallback_weight_g),
    fallbackVolumeCm3: row.fallback_volume_cm3 == null ? null : Number(row.fallback_volume_cm3),
    allowMixedSku: Number(row.allow_mixed_sku) === 1,
    allowMixedBatch: Number(row.allow_mixed_batch) === 1,
    sameProductFirst: Number(row.same_product_first) === 1,
    sameBatchFirst: Number(row.same_batch_first) === 1,
    recommendationTtlSeconds: Number(row.recommendation_ttl_seconds),
    active: Number(row.active) === 1,
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTask(row: Record<string, unknown>): PutawayTask {
  const qtyTo = Number(row.quantity_to_putaway);
  const qtyDone = Number(row.quantity_putaway);
  const task: PutawayTask = {
    id: Number(row.id),
    taskNo: String(row.task_no),
    warehouseId: Number(row.warehouse_id),
    sourceType: row.source_type as PutawayTask["sourceType"],
    sourceId: row.source_id == null ? null : String(row.source_id),
    sourceLineId: row.source_line_id == null ? null : String(row.source_line_id),
    inventoryRelationId:
      row.inventory_relation_id == null ? null : Number(row.inventory_relation_id),
    productId: Number(row.product_id),
    batchNo: row.batch_no == null ? null : String(row.batch_no),
    expiryDate: row.expiry_date == null ? null : String(row.expiry_date),
    quantityToPutaway: qtyTo,
    quantityPutaway: qtyDone,
    remainingQuantity: qtyTo - qtyDone,
    currentLocationId: Number(row.current_location_id),
    status: row.status as PutawayTaskStatus,
    priority: Number(row.priority),
    policyId: row.policy_id == null ? null : Number(row.policy_id),
    createdBy: row.created_by == null ? null : String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    abcClass: row.abc_class == null ? null : String(row.abc_class),
    xyzClass: row.xyz_class == null ? null : String(row.xyz_class),
  };
  if (row.product_reference != null) task.productReference = String(row.product_reference);
  if (row.product_name != null) task.productName = String(row.product_name);
  if (row.current_location_code != null) {
    task.currentLocationCode = String(row.current_location_code);
  }
  return task;
}

export class PutawayTaskService {
  constructor(private readonly db: SqliteDatabase) {}

  private nextTaskNo(): string {
    const day = dayStamp();
    const existing = this.db
      .prepare(`SELECT last_seq FROM putaway_task_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (existing?.last_seq ?? 0) + 1;
    if (existing) {
      this.db.prepare(`UPDATE putaway_task_sequences SET last_seq = ? WHERE day = ?`).run(next, day);
    } else {
      this.db.prepare(`INSERT INTO putaway_task_sequences (day, last_seq) VALUES (?, ?)`).run(day, next);
    }
    return `PUT-${day}-${String(next).padStart(5, "0")}`;
  }

  listPolicies(warehouseId: number): PutawayPolicy[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM putaway_policies WHERE warehouse_id = ? ORDER BY active DESC, id DESC`,
        )
        .all(warehouseId) as Array<Record<string, unknown>>
    ).map(mapPolicy);
  }

  ensureDefaultPolicy(warehouseId: number): PutawayPolicy {
    const existing = this.listPolicies(warehouseId).find((p) => p.active);
    if (existing) return existing;
    return this.savePolicy({ warehouseId });
  }

  savePolicy(input: PutawayPolicyInput): PutawayPolicy {
    const wh = this.db
      .prepare(`SELECT id FROM warehouses WHERE id = ?`)
      .get(input.warehouseId);
    if (!wh) throw new ValidationError("warehouse_not_found");

    const code = input.policyCode?.trim() || "DEFAULT";
    const ts = nowIso();
    const existing = this.db
      .prepare(`SELECT * FROM putaway_policies WHERE warehouse_id = ? AND policy_code = ?`)
      .get(input.warehouseId, code) as Record<string, unknown> | undefined;

    const topN = input.topN ?? (existing ? Number(existing.top_n) : 5);
    if (topN < 1 || topN > 20) throw new ValidationError("invalid_top_n");

    if (existing) {
      this.db
        .prepare(
          `UPDATE putaway_policies SET
             top_n = ?, capacity_safety_margin_percent = ?,
             weight_same_product = ?, weight_same_batch = ?, weight_abc_proximity = ?,
             weight_picking_distance = ?, weight_capacity_fit = ?, weight_empty_location = ?,
             weight_low_fragmentation = ?, weight_low_level_heavy = ?, weight_expiry_access = ?,
             unknown_dimension_strategy = ?, unknown_weight_strategy = ?,
             fallback_weight_g = ?, fallback_volume_cm3 = ?,
             allow_mixed_sku = ?, allow_mixed_batch = ?,
             same_product_first = ?, same_batch_first = ?,
             recommendation_ttl_seconds = ?, active = ?, version = version + 1, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          topN,
          input.capacitySafetyMarginPercent ?? Number(existing.capacity_safety_margin_percent),
          input.weightSameProduct ?? Number(existing.weight_same_product),
          input.weightSameBatch ?? Number(existing.weight_same_batch),
          input.weightAbcProximity ?? Number(existing.weight_abc_proximity),
          input.weightPickingDistance ?? Number(existing.weight_picking_distance),
          input.weightCapacityFit ?? Number(existing.weight_capacity_fit),
          input.weightEmptyLocation ?? Number(existing.weight_empty_location),
          input.weightLowFragmentation ?? Number(existing.weight_low_fragmentation),
          input.weightLowLevelHeavy ?? Number(existing.weight_low_level_heavy),
          input.weightExpiryAccess ?? Number(existing.weight_expiry_access),
          input.unknownDimensionStrategy ?? String(existing.unknown_dimension_strategy),
          input.unknownWeightStrategy ?? String(existing.unknown_weight_strategy),
          input.fallbackWeightG !== undefined
            ? input.fallbackWeightG
            : existing.fallback_weight_g,
          input.fallbackVolumeCm3 !== undefined
            ? input.fallbackVolumeCm3
            : existing.fallback_volume_cm3,
          (input.allowMixedSku ?? Number(existing.allow_mixed_sku) === 1) ? 1 : 0,
          (input.allowMixedBatch ?? Number(existing.allow_mixed_batch) === 1) ? 1 : 0,
          (input.sameProductFirst ?? Number(existing.same_product_first) === 1) ? 1 : 0,
          (input.sameBatchFirst ?? Number(existing.same_batch_first) === 1) ? 1 : 0,
          input.recommendationTtlSeconds ?? Number(existing.recommendation_ttl_seconds),
          (input.active ?? Number(existing.active) === 1) ? 1 : 0,
          ts,
          existing.id,
        );
      return mapPolicy(
        this.db.prepare(`SELECT * FROM putaway_policies WHERE id = ?`).get(existing.id) as Record<
          string,
          unknown
        >,
      );
    }

    const result = this.db
      .prepare(
        `INSERT INTO putaway_policies (
           warehouse_id, policy_code, top_n, capacity_safety_margin_percent,
           weight_same_product, weight_same_batch, weight_abc_proximity,
           weight_picking_distance, weight_capacity_fit, weight_empty_location,
           weight_low_fragmentation, weight_low_level_heavy, weight_expiry_access,
           unknown_dimension_strategy, unknown_weight_strategy,
           fallback_weight_g, fallback_volume_cm3,
           allow_mixed_sku, allow_mixed_batch, same_product_first, same_batch_first,
           recommendation_ttl_seconds, active, version, created_at, updated_at
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?
         )`,
      )
      .run(
        input.warehouseId,
        code,
        topN,
        input.capacitySafetyMarginPercent ?? 5,
        input.weightSameProduct ?? 20,
        input.weightSameBatch ?? 15,
        input.weightAbcProximity ?? 20,
        input.weightPickingDistance ?? 15,
        input.weightCapacityFit ?? 15,
        input.weightEmptyLocation ?? 5,
        input.weightLowFragmentation ?? 5,
        input.weightLowLevelHeavy ?? 5,
        input.weightExpiryAccess ?? 5,
        input.unknownDimensionStrategy ?? "ALLOW_WITH_WARNING",
        input.unknownWeightStrategy ?? "ALLOW_WITH_WARNING",
        input.fallbackWeightG ?? null,
        input.fallbackVolumeCm3 ?? null,
        input.allowMixedSku === false ? 0 : 1,
        input.allowMixedBatch === true ? 1 : 0,
        input.sameProductFirst === false ? 0 : 1,
        input.sameBatchFirst === false ? 0 : 1,
        input.recommendationTtlSeconds ?? 900,
        ts,
        ts,
      );
    return mapPolicy(
      this.db.prepare(`SELECT * FROM putaway_policies WHERE id = ?`).get(result.lastInsertRowid) as Record<
        string,
        unknown
      >,
    );
  }

  getPolicy(id: number): PutawayPolicy {
    const row = this.db.prepare(`SELECT * FROM putaway_policies WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new ValidationError("putaway_policy_not_found");
    return mapPolicy(row);
  }

  createTask(input: CreatePutawayTaskInput): PutawayTask {
    if (!Number.isInteger(input.quantityToPutaway) || input.quantityToPutaway <= 0) {
      throw new ValidationError("invalid_quantity");
    }
    const product = this.db
      .prepare(`SELECT id FROM products WHERE id = ?`)
      .get(input.productId);
    if (!product) throw new ValidationError("putaway_product_mismatch");

    const loc = this.db
      .prepare(`SELECT id, warehouse_id, status FROM locations WHERE id = ?`)
      .get(input.currentLocationId) as
      | { id: number; warehouse_id: number; status: string }
      | undefined;
    if (!loc || loc.warehouse_id !== input.warehouseId) {
      throw new ValidationError("putaway_source_mismatch");
    }

    if (input.inventoryRelationId != null) {
      const rel = this.db
        .prepare(
          `SELECT id, product_id, location_id, quantity, batch_no
           FROM product_locations WHERE id = ?`,
        )
        .get(input.inventoryRelationId) as Record<string, unknown> | undefined;
      if (!rel) throw new ValidationError("putaway_inventory_transfer_failed");
      if (Number(rel.product_id) !== input.productId) {
        throw new ValidationError("putaway_product_mismatch");
      }
      if (Number(rel.location_id) !== input.currentLocationId) {
        throw new ValidationError("putaway_source_mismatch");
      }
      if (Number(rel.quantity) < input.quantityToPutaway) {
        throw new ValidationError("putaway_quantity_exceeded");
      }
    }

    const policy = input.policyId
      ? this.getPolicy(input.policyId)
      : this.ensureDefaultPolicy(input.warehouseId);

    const ts = nowIso();
    const taskNo = this.nextTaskNo();
    const result = this.db
      .prepare(
        `INSERT INTO putaway_tasks (
           task_no, warehouse_id, source_type, source_id, source_line_id,
           inventory_relation_id, product_id, batch_no, expiry_date,
           quantity_to_putaway, quantity_putaway, current_location_id,
           status, priority, policy_id, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'ready', ?, ?, ?, ?, ?)`,
      )
      .run(
        taskNo,
        input.warehouseId,
        input.sourceType,
        input.sourceId ?? null,
        input.sourceLineId ?? null,
        input.inventoryRelationId ?? null,
        input.productId,
        input.batchNo ?? null,
        input.expiryDate ?? null,
        input.quantityToPutaway,
        input.currentLocationId,
        input.priority ?? 0,
        policy.id,
        input.createdBy ?? null,
        ts,
        ts,
      );

    this.writeEvent(Number(result.lastInsertRowid), null, "task_created", {
      taskNo,
      sourceType: input.sourceType,
    });

    return this.getTask(Number(result.lastInsertRowid));
  }

  getTask(id: number): PutawayTask {
    const row = this.db
      .prepare(
        `SELECT t.*, p.reference AS product_reference, p.name AS product_name,
                l.location_code AS current_location_code,
                abc.abc_class, abc.xyz_class
         FROM putaway_tasks t
         JOIN products p ON p.id = t.product_id
         JOIN locations l ON l.id = t.current_location_id
         LEFT JOIN abc_classification_results abc
           ON abc.product_id = t.product_id AND abc.warehouse_id = t.warehouse_id AND abc.is_current = 1
         WHERE t.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("putaway_task_not_ready");
    return mapTask(row);
  }

  listTasks(input: {
    warehouseId: number;
    status?: PutawayTaskStatus | PutawayTaskStatus[] | null;
    page?: number;
    pageSize?: number;
  }): { items: PutawayTask[]; total: number; page: number; pageSize: number } {
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, input.pageSize ?? 50));
    const statuses = input.status
      ? Array.isArray(input.status)
        ? input.status
        : [input.status]
      : null;

    let where = `t.warehouse_id = ?`;
    const params: unknown[] = [input.warehouseId];
    if (statuses && statuses.length > 0) {
      where += ` AND t.status IN (${statuses.map(() => "?").join(",")})`;
      params.push(...statuses);
    }

    const total = Number(
      (
        this.db
          .prepare(`SELECT COUNT(*) AS c FROM putaway_tasks t WHERE ${where}`)
          .get(...params) as { c: number }
      ).c,
    );

    const items = (
      this.db
        .prepare(
          `SELECT t.*, p.reference AS product_reference, p.name AS product_name,
                  l.location_code AS current_location_code,
                  abc.abc_class, abc.xyz_class
           FROM putaway_tasks t
           JOIN products p ON p.id = t.product_id
           JOIN locations l ON l.id = t.current_location_id
           LEFT JOIN abc_classification_results abc
             ON abc.product_id = t.product_id AND abc.warehouse_id = t.warehouse_id AND abc.is_current = 1
           WHERE ${where}
           ORDER BY t.priority DESC, t.id ASC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, (page - 1) * pageSize) as Array<Record<string, unknown>>
    ).map(mapTask);

    return { items, total, page, pageSize };
  }

  listTaskItems(taskId: number): PutawayTaskItem[] {
    return (
      this.db
        .prepare(
          `SELECT i.*, l.location_code AS target_location_code
           FROM putaway_task_items i
           JOIN locations l ON l.id = i.target_location_id
           WHERE i.task_id = ?
           ORDER BY i.execution_no ASC`,
        )
        .all(taskId) as Array<Record<string, unknown>>
    ).map((row) => ({
      id: Number(row.id),
      taskId: Number(row.task_id),
      executionNo: Number(row.execution_no),
      targetLocationId: Number(row.target_location_id),
      quantity: Number(row.quantity),
      recommendationRunId:
        row.recommendation_run_id == null ? null : Number(row.recommendation_run_id),
      recommendationId: row.recommendation_id == null ? null : Number(row.recommendation_id),
      inventoryTransactionOutId:
        row.inventory_transaction_out_id == null
          ? null
          : Number(row.inventory_transaction_out_id),
      inventoryTransactionInId:
        row.inventory_transaction_in_id == null ? null : Number(row.inventory_transaction_in_id),
      correlationId: row.correlation_id == null ? null : String(row.correlation_id),
      operatorId: row.operator_id == null ? null : String(row.operator_id),
      deviceId: row.device_id == null ? null : String(row.device_id),
      clientEventId: row.client_event_id == null ? null : String(row.client_event_id),
      createdAt: String(row.created_at),
      targetLocationCode: String(row.target_location_code),
    }));
  }

  updateStatus(taskId: number, status: PutawayTaskStatus): void {
    this.db
      .prepare(`UPDATE putaway_tasks SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, nowIso(), taskId);
  }

  writeEvent(
    taskId: number | null,
    runId: number | null,
    eventType: string,
    payload: Record<string, unknown>,
    opts?: { deviceId?: string | null; clientEventId?: string | null; operatorId?: string | null },
  ): void {
    this.db
      .prepare(
        `INSERT INTO putaway_events (
           task_id, run_id, event_type, payload_json, device_id, client_event_id, operator_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        taskId,
        runId,
        eventType,
        JSON.stringify(payload),
        opts?.deviceId ?? null,
        opts?.clientEventId ?? null,
        opts?.operatorId ?? null,
        nowIso(),
      );
  }

  writeException(
    taskId: number | null,
    code: string,
    severity: "info" | "warning" | "error" | "critical",
    message: string,
    details?: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO putaway_exceptions (
           task_id, exception_code, severity, message, details_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(taskId, code, severity, message, details ? JSON.stringify(details) : null, nowIso());
  }

  listEvents(warehouseId: number, limit = 100): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT e.*
         FROM putaway_events e
         LEFT JOIN putaway_tasks t ON t.id = e.task_id
         WHERE t.warehouse_id = ? OR e.task_id IS NULL
         ORDER BY e.id DESC
         LIMIT ?`,
      )
      .all(warehouseId, limit) as Array<Record<string, unknown>>;
  }

  listOverrides(warehouseId: number, limit = 100): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT o.*, t.task_no
         FROM putaway_overrides o
         JOIN putaway_tasks t ON t.id = o.task_id
         WHERE t.warehouse_id = ?
         ORDER BY o.id DESC
         LIMIT ?`,
      )
      .all(warehouseId, limit) as Array<Record<string, unknown>>;
  }

  listExceptions(warehouseId: number, limit = 100): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT x.*, t.task_no
         FROM putaway_exceptions x
         LEFT JOIN putaway_tasks t ON t.id = x.task_id
         WHERE t.warehouse_id = ? OR x.task_id IS NULL
         ORDER BY x.id DESC
         LIMIT ?`,
      )
      .all(warehouseId, limit) as Array<Record<string, unknown>>;
  }
}
