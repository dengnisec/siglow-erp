import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { PICKABLE_LOCATION_ROLES } from "../allocation/allocationTypes.js";
import type { AgingMode, FefoNullExpiryMode, LayerCandidate } from "./smartPickingTypes.js";

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Stage 20.3 layer-grain availability.
 * available_layer = remaining - SUM(active reservations for aging_layer_id)
 * Also capped by relation available (on_hand - all active reservations on relation).
 */
export class LayerAvailabilityService {
  constructor(private readonly db: SqliteDatabase) {}

  layerReserved(agingLayerId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS q
         FROM inventory_reservations
         WHERE aging_layer_id = ? AND status = 'active'`,
      )
      .get(agingLayerId) as { q: number };
    return Number(row.q);
  }

  relationReserved(inventoryRelationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS q
         FROM inventory_reservations
         WHERE inventory_relation_id = ? AND status = 'active'`,
      )
      .get(inventoryRelationId) as { q: number };
    return Number(row.q);
  }

  listLayerCandidates(input: {
    warehouseId: number;
    productId: number;
    batchNo?: string | null;
    agingMode: AgingMode;
    fefoNullExpiryMode: FefoNullExpiryMode;
  }): LayerCandidate[] {
    const clauses = ["l.warehouse_id = ?", "al.product_id = ?", "al.remaining_quantity > 0"];
    const params: unknown[] = [input.warehouseId, input.productId];
    if (input.batchNo !== undefined) {
      clauses.push("IFNULL(al.batch_no,'') = IFNULL(?, '')");
      params.push(input.batchNo);
    }

    const order =
      input.agingMode === "FEFO"
        ? `ORDER BY
             CASE WHEN al.expiry_date IS NULL THEN 1 ELSE 0 END,
             al.expiry_date ASC,
             CASE WHEN al.received_at IS NULL THEN 1 ELSE 0 END,
             al.received_at ASC,
             al.id ASC`
        : `ORDER BY
             CASE WHEN al.received_at IS NULL THEN 1 ELSE 0 END,
             al.received_at ASC,
             al.id ASC`;

    const rows = this.db
      .prepare(
        `SELECT
           al.id AS aging_layer_id,
           al.inventory_relation_id,
           al.product_id,
           al.location_id,
           al.batch_no,
           al.received_at,
           al.expiry_date,
           al.remaining_quantity,
           pl.quantity AS relation_on_hand,
           loc.location_code,
           loc.aisle,
           loc.zone,
           loc.level,
           loc.position,
           loc.location_role,
           loc.status AS location_status,
           p.is_active,
           p.units_per_carton
         FROM inventory_aging_layers al
         JOIN product_locations pl ON pl.id = al.inventory_relation_id
         JOIN locations loc ON loc.id = al.location_id
         JOIN products p ON p.id = al.product_id
         JOIN locations l ON l.id = al.location_id
         WHERE ${clauses.join(" AND ")}
         ${order}`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    const today = todayStamp();
    return rows.map((row) => {
      const agingLayerId = Number(row.aging_layer_id);
      const relationId = Number(row.inventory_relation_id);
      const remaining = Number(row.remaining_quantity);
      const reservedLayer = this.layerReserved(agingLayerId);
      const relationOnHand = Number(row.relation_on_hand);
      const relationReserved = this.relationReserved(relationId);
      const relationAvailable = Math.max(0, relationOnHand - relationReserved);
      const availableLayer = Math.max(
        0,
        Math.min(remaining - reservedLayer, relationAvailable),
      );

      let rejectionReason: string | null = null;
      if (Number(row.is_active) !== 1) rejectionReason = "product_archived";
      else if (String(row.location_status) !== "active") rejectionReason = "location_not_active";
      else if (!PICKABLE_LOCATION_ROLES.has(row.location_role as never)) {
        rejectionReason = "location_role_not_pickable";
      } else if (
        row.location_role === "quarantine" ||
        row.location_role === "damaged" ||
        row.location_role === "blocked"
      ) {
        rejectionReason = "location_blocked_or_quarantine";
      } else if (row.expiry_date != null && String(row.expiry_date) < today) {
        rejectionReason = "expired";
      } else if (
        input.agingMode === "FEFO" &&
        input.fefoNullExpiryMode === "BLOCK" &&
        row.expiry_date == null
      ) {
        rejectionReason = "picking_batch_rule_conflict";
      } else if (availableLayer <= 0) {
        rejectionReason = "zero_available";
      }

      return {
        agingLayerId,
        inventoryRelationId: relationId,
        productId: Number(row.product_id),
        locationId: Number(row.location_id),
        locationCode: String(row.location_code),
        aisle: String(row.aisle),
        zone: Number(row.zone),
        level: Number(row.level),
        position: Number(row.position),
        locationRole: String(row.location_role),
        batchNo: row.batch_no == null ? null : String(row.batch_no),
        receivedAt: row.received_at == null ? null : String(row.received_at),
        expiryDate: row.expiry_date == null ? null : String(row.expiry_date),
        remainingQuantity: remaining,
        reservedLayerQuantity: reservedLayer,
        availableLayerQuantity: availableLayer,
        relationOnHand,
        relationReserved,
        relationAvailable,
        unitsPerCarton:
          row.units_per_carton == null ? null : Number(row.units_per_carton),
        eligible: rejectionReason === null,
        rejectionReason,
      };
    });
  }

  assertLayerFits(agingLayerId: number, quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError("picking_insufficient_inventory");
    }
    const layer = this.db
      .prepare(
        `SELECT remaining_quantity, inventory_relation_id FROM inventory_aging_layers WHERE id = ?`,
      )
      .get(agingLayerId) as
      | { remaining_quantity: number; inventory_relation_id: number }
      | undefined;
    if (!layer) throw new ValidationError("picking_aging_layer_mismatch");
    const reserved = this.layerReserved(agingLayerId);
    if (Number(layer.remaining_quantity) - reserved < quantity) {
      throw new ValidationError("picking_layer_quantity_conflict");
    }
    const relAvail =
      Number(
        (
          this.db
            .prepare(`SELECT quantity FROM product_locations WHERE id = ?`)
            .get(layer.inventory_relation_id) as { quantity: number } | undefined
        )?.quantity ?? 0,
      ) - this.relationReserved(Number(layer.inventory_relation_id));
    if (relAvail < quantity) {
      throw new ValidationError("picking_reservation_conflict");
    }
  }
}
