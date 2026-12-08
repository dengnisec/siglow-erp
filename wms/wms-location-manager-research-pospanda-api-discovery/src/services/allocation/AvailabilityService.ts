import type { SqliteDatabase } from "../../db/connection.js";
import { normalizeBatchNo, validatePositiveInt } from "../../db/validation.js";
import {
  PICKABLE_LOCATION_ROLES,
  type AvailabilityCandidate,
  type CandidateRejectionReason,
  type ListAvailabilityInput,
  type LocationRole,
} from "./allocationTypes.js";

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

interface CandidateRow {
  id: number;
  product_id: number;
  location_id: number;
  location_code: string;
  warehouse_id: number;
  batch_no: string | null;
  quantity: number;
  received_at: string | null;
  created_at: string;
  expiry_date: string | null;
  picking_priority: number;
  location_role: LocationRole;
  location_status: string;
  is_active: number;
}

/**
 * available = on_hand - SUM(active reservations for that relation).
 * Main-process only. Never trusts caller-supplied available/on_hand values.
 */
export class AvailabilityService {
  constructor(private readonly db: SqliteDatabase) {}

  reservedQuantity(inventoryRelationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS reserved
         FROM inventory_reservations
         WHERE inventory_relation_id = ? AND status = 'active'`,
      )
      .get(inventoryRelationId) as { reserved: number };
    return row.reserved;
  }

  available(inventoryRelationId: number, onHand: number): number {
    return onHand - this.reservedQuantity(inventoryRelationId);
  }

  /**
   * All product_locations candidates for a product in one warehouse (optionally scoped to a
   * batch), annotated with availability + eligibility. Rows are always returned in a stable
   * deterministic order (location_id, batch_no); ranking/strategy sorting is the engine's job.
   */
  listCandidates(input: ListAvailabilityInput): AvailabilityCandidate[] {
    const warehouseId = validatePositiveInt("warehouseId", input.warehouseId);
    const productId = validatePositiveInt("productId", input.productId);
    const batchNo = input.batchNo !== undefined ? normalizeBatchNo(input.batchNo) : undefined;

    const clauses = ["pl.product_id = ?", "l.warehouse_id = ?"];
    const params: unknown[] = [productId, warehouseId];
    if (batchNo !== undefined) {
      clauses.push("ifnull(pl.batch_no, '') = ifnull(?, '')");
      params.push(batchNo);
    }

    const rows = this.db
      .prepare(
        `SELECT
           pl.id AS id,
           pl.product_id AS product_id,
           pl.location_id AS location_id,
           l.location_code AS location_code,
           l.warehouse_id AS warehouse_id,
           pl.batch_no AS batch_no,
           pl.quantity AS quantity,
           pl.received_at AS received_at,
           pl.created_at AS created_at,
           pl.expiry_date AS expiry_date,
           l.picking_priority AS picking_priority,
           l.location_role AS location_role,
           l.status AS location_status,
           p.is_active AS is_active
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         JOIN products p ON p.id = pl.product_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY pl.location_id, ifnull(pl.batch_no, '')`,
      )
      .all(...params) as CandidateRow[];

    const today = todayStamp();
    return rows.map((row) => {
      const reserved = this.reservedQuantity(row.id);
      const available = row.quantity - reserved;
      const rejectionReason = this.eligibilityReason(row, available, today);
      return {
        inventoryRelationId: row.id,
        productId: row.product_id,
        locationId: row.location_id,
        locationCode: row.location_code,
        warehouseId: row.warehouse_id,
        batchNo: row.batch_no,
        onHand: row.quantity,
        reserved,
        available,
        receivedAt: row.received_at,
        createdAt: row.created_at,
        expiryDate: row.expiry_date,
        pickingPriority: row.picking_priority,
        locationRole: row.location_role,
        locationStatus: row.location_status,
        productIsActive: row.is_active === 1,
        eligible: rejectionReason === null,
        rejectionReason,
      } satisfies AvailabilityCandidate;
    });
  }

  /** Only eligible (pickable, non-expired, positive available) candidates. */
  listEligibleCandidates(input: ListAvailabilityInput): AvailabilityCandidate[] {
    return this.listCandidates(input).filter((c) => c.eligible);
  }

  private eligibilityReason(
    row: CandidateRow,
    available: number,
    today: string,
  ): CandidateRejectionReason | null {
    if (row.is_active !== 1) return "product_archived";
    if (row.location_status !== "active") return "location_not_active";
    if (!PICKABLE_LOCATION_ROLES.has(row.location_role)) return "location_role_not_pickable";
    if (row.expiry_date != null && row.expiry_date < today) return "expired";
    if (available <= 0) return "zero_available";
    return null;
  }
}
