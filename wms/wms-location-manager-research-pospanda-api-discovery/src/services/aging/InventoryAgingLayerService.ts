import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError, normalizeBatchNo } from "../../db/validation.js";
import type {
  AgingConsumeStrategy,
  AgingLayer,
  AgingSourceType,
  ConsumeAgingLayersInput,
  ConsumeAgingLayersResult,
  CreateAgingLayerInput,
} from "./agingTypes.js";

function mapLayer(row: Record<string, unknown>): AgingLayer {
  return {
    id: Number(row.id),
    layerNo: String(row.layer_no),
    inventoryRelationId: Number(row.inventory_relation_id),
    warehouseId: Number(row.warehouse_id),
    locationId: Number(row.location_id),
    productId: Number(row.product_id),
    batchNo: (row.batch_no as string | null) ?? null,
    sourceType: row.source_type as AgingSourceType,
    sourceId: (row.source_id as string | null) ?? null,
    sourceTransactionId:
      row.source_transaction_id == null ? null : Number(row.source_transaction_id),
    receivedAt: (row.received_at as string | null) ?? null,
    originalQuantity: Number(row.original_quantity),
    remainingQuantity: Number(row.remaining_quantity),
    unitCost: row.unit_cost == null ? null : Number(row.unit_cost),
    expiryDate: (row.expiry_date as string | null) ?? null,
    consumeStrategy: (row.consume_strategy as AgingConsumeStrategy) ?? "FIFO",
    rebuildRunId: row.rebuild_run_id == null ? null : Number(row.rebuild_run_id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function dayKey(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

/**
 * Receipt-layer create / consume / sync for Stage 20.0.
 * Must run inside the same SQLite transaction as inventory mutations.
 */
export class InventoryAgingLayerService {
  constructor(private readonly db: SqliteDatabase) {}

  nextLayerNo(now = new Date()): string {
    const day = dayKey(now.toISOString());
    const row = this.db
      .prepare(`SELECT last_seq FROM inventory_aging_layer_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (row?.last_seq ?? 0) + 1;
    if (row) {
      this.db
        .prepare(`UPDATE inventory_aging_layer_sequences SET last_seq = ? WHERE day = ?`)
        .run(next, day);
    } else {
      this.db
        .prepare(`INSERT INTO inventory_aging_layer_sequences (day, last_seq) VALUES (?, ?)`)
        .run(day, next);
    }
    return `AGL-${day}-${String(next).padStart(6, "0")}`;
  }

  createLayer(input: CreateAgingLayerInput): AgingLayer {
    const qty = Math.trunc(input.quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new ValidationError("aging_layer_quantity_invalid");
    }
    const batchNo = normalizeBatchNo(input.batchNo);
    const receivedAt = input.receivedAt?.trim() || null;
    const expiryDate = input.expiryDate?.trim() || null;

    if (!receivedAt && !input.allowUnknownReceiptDate && input.sourceType !== "AGING_SOURCE_UNKNOWN") {
      throw new ValidationError("aging_unknown_receipt_date");
    }
    if (receivedAt && expiryDate && expiryDate < receivedAt.slice(0, 10)) {
      throw new ValidationError("aging_expiry_before_receipt");
    }

    const now = new Date().toISOString();
    const layerNo = this.nextLayerNo(new Date(now));
    const info = this.db
      .prepare(
        `INSERT INTO inventory_aging_layers (
           layer_no, inventory_relation_id, warehouse_id, location_id, product_id, batch_no,
           source_type, source_id, source_transaction_id, received_at,
           original_quantity, remaining_quantity, unit_cost, expiry_date,
           consume_strategy, rebuild_run_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        layerNo,
        input.inventoryRelationId,
        input.warehouseId,
        input.locationId,
        input.productId,
        batchNo,
        input.sourceType,
        input.sourceId ?? null,
        input.sourceTransactionId ?? null,
        receivedAt,
        qty,
        qty,
        input.unitCost ?? null,
        expiryDate,
        input.consumeStrategy ?? "FIFO",
        input.rebuildRunId ?? null,
        now,
        now,
      );

    this.syncRelationDates(input.inventoryRelationId);
    return this.getLayer(Number(info.lastInsertRowid))!;
  }

  getLayer(id: number): AgingLayer | null {
    const row = this.db
      .prepare(`SELECT * FROM inventory_aging_layers WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapLayer(row) : null;
  }

  listActiveLayers(
    inventoryRelationId: number,
    strategy: AgingConsumeStrategy = "FIFO",
  ): AgingLayer[] {
    const order =
      strategy === "FEFO"
        ? `ORDER BY
             CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END,
             expiry_date ASC,
             CASE WHEN received_at IS NULL THEN 1 ELSE 0 END,
             received_at ASC,
             id ASC`
        : `ORDER BY
             CASE WHEN received_at IS NULL THEN 1 ELSE 0 END,
             received_at ASC,
             id ASC`;
    const rows = this.db
      .prepare(
        `SELECT * FROM inventory_aging_layers
         WHERE inventory_relation_id = ? AND remaining_quantity > 0
         ${order}`,
      )
      .all(inventoryRelationId) as Record<string, unknown>[];
    return rows.map(mapLayer);
  }

  sumRemaining(inventoryRelationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(remaining_quantity), 0) AS qty
         FROM inventory_aging_layers WHERE inventory_relation_id = ?`,
      )
      .get(inventoryRelationId) as { qty: number };
    return Number(row.qty);
  }

  /**
   * Consume remaining layers for outbound / transfer_out / decrease.
   * Idempotent when inventoryTransactionId already recorded.
   */
  consumeLayers(input: ConsumeAgingLayersInput): ConsumeAgingLayersResult {
    const quantity = Math.trunc(input.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError("aging_consume_quantity_invalid");
    }
    const strategy = input.strategy ?? "FIFO";

    if (input.inventoryTransactionId != null) {
      const existing = this.db
        .prepare(
          `SELECT layer_id, quantity FROM inventory_aging_layer_consumptions
           WHERE inventory_transaction_id = ?`,
        )
        .all(input.inventoryTransactionId) as Array<{ layer_id: number; quantity: number }>;
      if (existing.length > 0) {
        return {
          consumed: existing.map((r) => ({ layerId: r.layer_id, quantity: r.quantity })),
          missingQuantity: 0,
          strategy,
        };
      }
    }

    const layers = this.listActiveLayers(input.inventoryRelationId, strategy);
    const preferred = (input.preferredLayerIds ?? []).filter((id) => Number.isInteger(id) && id > 0);
    const ordered =
      preferred.length === 0
        ? layers
        : [
            ...preferred
              .map((id) => layers.find((l) => l.id === id))
              .filter((l): l is AgingLayer => l != null),
            ...layers.filter((l) => !preferred.includes(l.id)),
          ];
    let remaining = quantity;
    const consumed: Array<{ layerId: number; quantity: number }> = [];
    const now = new Date().toISOString();

    for (const layer of ordered) {
      if (remaining <= 0) break;
      const take = Math.min(layer.remainingQuantity, remaining);
      if (take <= 0) continue;
      this.db
        .prepare(
          `UPDATE inventory_aging_layers
           SET remaining_quantity = remaining_quantity - ?, updated_at = ?
           WHERE id = ? AND remaining_quantity >= ?`,
        )
        .run(take, now, layer.id, take);
      this.db
        .prepare(
          `INSERT INTO inventory_aging_layer_consumptions (
             layer_id, inventory_relation_id, quantity, inventory_transaction_id,
             source_type, source_id, correlation_id, consume_strategy, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          layer.id,
          input.inventoryRelationId,
          take,
          input.inventoryTransactionId ?? null,
          input.sourceType,
          input.sourceId ?? null,
          input.correlationId ?? null,
          strategy,
          now,
        );
      consumed.push({ layerId: layer.id, quantity: take });
      remaining -= take;
    }

    this.syncRelationDates(input.inventoryRelationId);

    if (remaining > 0) {
      // Do not invent layers; caller / reconcile records aging_outbound_layer_missing.
      this.recordOpenAnomaly({
        anomalyType: "aging_outbound_layer_missing",
        severity: "error",
        inventoryRelationId: input.inventoryRelationId,
        details: {
          requested: quantity,
          missing: remaining,
          strategy,
          inventoryTransactionId: input.inventoryTransactionId ?? null,
        },
      });
    }

    return { consumed, missingQuantity: remaining, strategy };
  }

  /**
   * Sync product_locations.received_at / expiry_date from remaining layers
   * so Stage 19.2 FIFO/FEFO can read aging signals without rewriting Allocation.
   * Does NOT change quantity or revision.
   */
  syncRelationDates(inventoryRelationId: number): void {
    const row = this.db
      .prepare(
        `SELECT
           MIN(CASE WHEN remaining_quantity > 0 THEN received_at END) AS oldest_received,
           MIN(CASE WHEN remaining_quantity > 0 AND expiry_date IS NOT NULL THEN expiry_date END) AS earliest_expiry
         FROM inventory_aging_layers
         WHERE inventory_relation_id = ?`,
      )
      .get(inventoryRelationId) as {
      oldest_received: string | null;
      earliest_expiry: string | null;
    };

    this.db
      .prepare(
        `UPDATE product_locations
         SET received_at = ?, expiry_date = ?
         WHERE id = ?`,
      )
      .run(row.oldest_received ?? null, row.earliest_expiry ?? null, inventoryRelationId);
  }

  deleteLayersForRelation(inventoryRelationId: number): void {
    this.db
      .prepare(`DELETE FROM inventory_aging_layer_consumptions WHERE inventory_relation_id = ?`)
      .run(inventoryRelationId);
    this.db
      .prepare(`DELETE FROM inventory_aging_layers WHERE inventory_relation_id = ?`)
      .run(inventoryRelationId);
  }

  resolveWarehouseId(locationId: number): number {
    const row = this.db
      .prepare(`SELECT warehouse_id FROM locations WHERE id = ?`)
      .get(locationId) as { warehouse_id: number } | undefined;
    if (!row) throw new ValidationError("LOCATION_NOT_FOUND");
    return Number(row.warehouse_id);
  }

  mapTransactionTypeToSource(transactionType: string | null | undefined): AgingSourceType {
    switch (transactionType) {
      case "inbound":
        return "RECEIVING";
      case "initial_import":
      case "import":
        return "INITIAL_INVENTORY";
      case "transfer_in":
      case "transfer":
        return "INVENTORY_TRANSFER";
      case "stocktake_adjustment":
      case "manual_adjustment":
      case "adjustment":
      case "stocktake":
        return "INVENTORY_ADJUSTMENT";
      case "return_in":
        return "RETURN";
      case "correction":
        return "REVERSAL";
      default:
        return "INVENTORY_TRANSACTION";
    }
  }

  /** Soft-write aging anomaly into audit_anomalies (open, no scan run required). */
  recordOpenAnomaly(input: {
    anomalyType: string;
    severity: string;
    inventoryRelationId: number;
    details?: Record<string, unknown>;
  }): void {
    const pl = this.db
      .prepare(`SELECT product_id, location_id, batch_no FROM product_locations WHERE id = ?`)
      .get(input.inventoryRelationId) as
      | { product_id: number; location_id: number; batch_no: string | null }
      | undefined;
    if (!pl) return;

    const warehouseId = this.resolveWarehouseId(pl.location_id);
    const existing = this.db
      .prepare(
        `SELECT id FROM audit_anomalies
         WHERE anomaly_type = ? AND entity_type = 'inventory_relation'
           AND entity_id = ? AND status IN ('open', 'acknowledged')
         LIMIT 1`,
      )
      .get(input.anomalyType, input.inventoryRelationId) as { id: number } | undefined;
    const now = new Date().toISOString();
    const details = input.details ? JSON.stringify(input.details) : null;
    if (existing) {
      this.db
        .prepare(
          `UPDATE audit_anomalies
           SET details_json = ?, detected_at = ?, last_detected_at = ?, severity = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(details, now, now, input.severity, now, existing.id);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO audit_anomalies (
           scan_run_id, anomaly_type, severity, status, entity_type, entity_id,
           product_id, warehouse_id, location_id, batch_no, transaction_id,
           details_json, detected_at, first_detected_at, last_detected_at,
           created_at, updated_at
         ) VALUES (NULL, ?, ?, 'open', 'inventory_relation', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.anomalyType,
        input.severity,
        input.inventoryRelationId,
        pl.product_id,
        warehouseId,
        pl.location_id,
        pl.batch_no,
        details,
        now,
        now,
        now,
        now,
        now,
      );
  }
}
