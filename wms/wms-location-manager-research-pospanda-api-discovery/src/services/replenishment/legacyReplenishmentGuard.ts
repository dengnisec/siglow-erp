import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";

function nowIso(): string {
  return new Date().toISOString();
}

const FORBIDDEN = new Set([
  "move_stock_to_picking",
  "top_up_quantity",
  "set_replenished",
  "direct_transfer",
  "renderer_set_need",
  "renderer_set_gap",
  "legacy_replenishment",
]);

export function recordReplenishmentLegacyBypassAttempt(
  db: SqliteDatabase,
  details: {
    source: string;
    actor?: string | null;
    warehouseId?: number | null;
    productId?: number | null;
    locationId?: number | null;
    extra?: Record<string, unknown>;
  },
): void {
  const ts = nowIso();
  db.prepare(
    `INSERT INTO audit_anomalies (
       scan_run_id, anomaly_type, severity, status, entity_type, entity_id,
       product_id, warehouse_id, location_id, batch_no, transaction_id,
       source_type, source_id, source_ref, integration_source_id, external_ref,
       detected_at, first_detected_at, last_detected_at, details_json, recommended_action,
       created_at, updated_at
     ) VALUES (
       NULL, 'replenishment_legacy_bypass_attempt', 'critical', 'open',
       'replenishment', NULL, ?, ?, ?, NULL, NULL,
       'replenishment', NULL, ?, NULL, NULL,
       ?, ?, ?, ?, ?, ?, ?
     )`,
  ).run(
    details.productId ?? null,
    details.warehouseId ?? null,
    details.locationId ?? null,
    details.source,
    ts,
    ts,
    ts,
    JSON.stringify({
      reason: "replenishment_legacy_bypass_attempt",
      source: details.source,
      actor: details.actor ?? null,
      ...(details.extra ?? {}),
    }),
    "Use ReplenishmentExecutionService → InventoryService.transferInventory",
    ts,
    ts,
  );
}

export function assertNotReplenishmentLegacyBypass(
  source: string,
  db?: SqliteDatabase,
  ctx?: {
    actor?: string | null;
    warehouseId?: number | null;
    productId?: number | null;
    locationId?: number | null;
  },
): void {
  if (FORBIDDEN.has(source)) {
    if (db) {
      recordReplenishmentLegacyBypassAttempt(db, {
        source,
        actor: ctx?.actor ?? null,
        warehouseId: ctx?.warehouseId ?? null,
        productId: ctx?.productId ?? null,
        locationId: ctx?.locationId ?? null,
      });
    }
    throw new ValidationError("replenishment_legacy_bypass_attempt");
  }
}
