import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import { assertLegacyCompleteAllowed } from "../outbound/legacyCompleteGuard.js";

const FORBIDDEN_SOURCES = new Set([
  "legacy_shipment",
  "legacy_complete_formal",
  "outbound_complete_bypass",
  "direct_inventory_decrement",
  "renderer_ship",
]);

function nowIso(): string {
  return new Date().toISOString();
}

export function recordLegacyShipmentBypassAttempt(
  db: SqliteDatabase,
  details: {
    orderId?: number | null;
    source?: string | null;
    reason?: string | null;
    actor?: string | null;
    extra?: Record<string, unknown>;
  },
): void {
  const ts = nowIso();
  const orderId = details.orderId ?? null;
  let warehouseId: number | null = null;
  if (orderId != null) {
    const order = db
      .prepare(`SELECT warehouse_id FROM outbound_orders WHERE id = ?`)
      .get(orderId) as { warehouse_id: number | null } | undefined;
    warehouseId = order?.warehouse_id ?? null;
  }
  db.prepare(
    `INSERT INTO audit_anomalies (
       scan_run_id, anomaly_type, severity, status, entity_type, entity_id,
       product_id, warehouse_id, location_id, batch_no, transaction_id,
       source_type, source_id, source_ref, integration_source_id, external_ref,
       detected_at, first_detected_at, last_detected_at, details_json, recommended_action,
       created_at, updated_at
     ) VALUES (
       NULL, 'legacy_shipment_bypass_attempt', 'critical', 'open',
       'outbound_order', ?, NULL, ?, NULL, NULL, NULL,
       'outbound_order', ?, ?, NULL, NULL,
       ?, ?, ?, ?, ?, ?, ?
     )`,
  ).run(
    orderId,
    warehouseId,
    orderId,
    details.source ?? "legacy_complete",
    ts,
    ts,
    ts,
    JSON.stringify({
      reason: details.reason ?? "legacy_shipment_bypass_attempt",
      source: details.source ?? null,
      actor: details.actor ?? null,
      ...(details.extra ?? {}),
    }),
    "Use ShipmentConfirmationService → InventoryService.shipOutbound for formal outbound",
    ts,
    ts,
  );
}

export function assertNotLegacyShipmentBypass(
  source: string,
  db?: SqliteDatabase,
  ctx?: { orderId?: number | null; actor?: string | null },
): void {
  if (FORBIDDEN_SOURCES.has(source)) {
    if (db) {
      recordLegacyShipmentBypassAttempt(db, {
        orderId: ctx?.orderId ?? null,
        source,
        reason: "forbidden_legacy_source",
        actor: ctx?.actor ?? null,
      });
    }
    throw new ValidationError("legacy_shipment_bypass_attempt");
  }
}

/**
 * Wrap legacy complete: formal orders rejected with anomaly; OB still allowed.
 */
export function assertFormalOrderCannotLegacyComplete(
  db: SqliteDatabase,
  order: {
    id: number;
    order_no: string;
    order_type?: string | null;
    source_type?: string | null;
    staging_order_id?: number | null;
  },
  actor?: string | null,
): void {
  try {
    assertLegacyCompleteAllowed(order);
  } catch {
    recordLegacyShipmentBypassAttempt(db, {
      orderId: order.id,
      source: "outbound_service_complete",
      reason: "formal_order_legacy_complete_forbidden",
      actor: actor ?? null,
      extra: { orderNo: order.order_no },
    });
    throw new ValidationError("legacy_shipment_bypass_attempt");
  }
}
