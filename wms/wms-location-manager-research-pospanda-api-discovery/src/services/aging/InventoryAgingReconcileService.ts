import type { SqliteDatabase } from "../../db/index.js";
import { InventoryAgingLayerService } from "./InventoryAgingLayerService.js";
import type { AgingReconcileIssue } from "./agingTypes.js";

/**
 * Aging layer vs on_hand reconciliation. Read-only except optional anomaly writes.
 */
export class InventoryAgingReconcileService {
  private readonly layers: InventoryAgingLayerService;

  constructor(private readonly db: SqliteDatabase) {
    this.layers = new InventoryAgingLayerService(db);
  }

  reconcile(opts?: {
    warehouseId?: number | null;
    writeAnomalies?: boolean;
  }): { issues: AgingReconcileIssue[]; checked: number } {
    const where: string[] = ["pl.quantity >= 0"];
    const params: unknown[] = [];
    if (opts?.warehouseId != null) {
      where.push("l.warehouse_id = ?");
      params.push(opts.warehouseId);
    }

    const rows = this.db
      .prepare(
        `SELECT pl.id, pl.quantity, pl.product_id, pl.location_id, pl.batch_no
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE ${where.join(" AND ")}`,
      )
      .all(...params) as Array<{
      id: number;
      quantity: number;
      product_id: number;
      location_id: number;
      batch_no: string | null;
    }>;

    const issues: AgingReconcileIssue[] = [];
    for (const row of rows) {
      const layered = this.layers.sumRemaining(row.id);
      const onHand = Number(row.quantity);

      if (layered !== onHand) {
        const issue: AgingReconcileIssue = {
          anomalyType:
            layered > onHand
              ? "aging_layer_exceeds_on_hand"
              : "aging_layer_quantity_mismatch",
          severity: "error",
          inventoryRelationId: row.id,
          productId: row.product_id,
          locationId: row.location_id,
          batchNo: row.batch_no,
          onHand,
          layeredRemaining: layered,
          details: { onHand, layeredRemaining: layered },
        };
        issues.push(issue);
        if (opts?.writeAnomalies) {
          this.layers.recordOpenAnomaly({
            anomalyType: issue.anomalyType,
            severity: issue.severity,
            inventoryRelationId: row.id,
            details: issue.details,
          });
        }
      }

      const active = this.layers.listActiveLayers(row.id);
      for (const layer of active) {
        if (layer.remainingQuantity < 0) {
          const issue: AgingReconcileIssue = {
            anomalyType: "aging_layer_negative_quantity",
            severity: "critical",
            inventoryRelationId: row.id,
            productId: row.product_id,
            locationId: row.location_id,
            batchNo: row.batch_no,
            onHand,
            layeredRemaining: layered,
            details: { layerId: layer.id, remaining: layer.remainingQuantity },
          };
          issues.push(issue);
        }
        if (
          layer.receivedAt &&
          layer.expiryDate &&
          layer.expiryDate < layer.receivedAt.slice(0, 10)
        ) {
          issues.push({
            anomalyType: "aging_expiry_before_receipt",
            severity: "warning",
            inventoryRelationId: row.id,
            productId: row.product_id,
            locationId: row.location_id,
            batchNo: row.batch_no,
            onHand,
            layeredRemaining: layered,
            details: { layerId: layer.id },
          });
        }
        if (layer.sourceType === "AGING_SOURCE_UNKNOWN" || !layer.receivedAt) {
          issues.push({
            anomalyType: "aging_unknown_receipt_date",
            severity: "info",
            inventoryRelationId: row.id,
            productId: row.product_id,
            locationId: row.location_id,
            batchNo: row.batch_no,
            onHand,
            layeredRemaining: layered,
            details: { layerId: layer.id, sourceType: layer.sourceType },
          });
        }
        if (layer.unitCost == null) {
          // informational only — never invent cost
          issues.push({
            anomalyType: "aging_cost_missing",
            severity: "info",
            inventoryRelationId: row.id,
            productId: row.product_id,
            locationId: row.location_id,
            batchNo: row.batch_no,
            onHand,
            layeredRemaining: layered,
            details: { layerId: layer.id },
          });
        }
      }

      if (onHand > 0 && active.length === 0) {
        const issue: AgingReconcileIssue = {
          anomalyType: "aging_source_missing",
          severity: "warning",
          inventoryRelationId: row.id,
          productId: row.product_id,
          locationId: row.location_id,
          batchNo: row.batch_no,
          onHand,
          layeredRemaining: 0,
          details: { onHand },
        };
        issues.push(issue);
        if (opts?.writeAnomalies) {
          this.layers.recordOpenAnomaly({
            anomalyType: issue.anomalyType,
            severity: issue.severity,
            inventoryRelationId: row.id,
            details: issue.details,
          });
        }
      }
    }

    return { issues, checked: rows.length };
  }
}
