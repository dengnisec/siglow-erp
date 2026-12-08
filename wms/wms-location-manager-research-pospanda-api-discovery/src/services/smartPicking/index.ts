export { PickingOptimizationService } from "./PickingOptimizationService.js";
export { LayerAvailabilityService } from "./LayerAvailabilityService.js";
export {
  assertSmartPickingPermission,
  SMART_PICKING_PERMISSIONS,
} from "./smartPickingPermissions.js";
export * from "./smartPickingTypes.js";

import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";

export function recordSmartPickingLegacyBypass(
  db: SqliteDatabase,
  details: { source: string; actor?: string | null; orderId?: number | null },
): void {
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_anomalies (
       scan_run_id, anomaly_type, severity, status, entity_type, entity_id,
       product_id, warehouse_id, location_id, batch_no, transaction_id,
       source_type, source_id, source_ref, integration_source_id, external_ref,
       detected_at, first_detected_at, last_detected_at, details_json, recommended_action,
       created_at, updated_at
     ) VALUES (
       NULL, 'picking_legacy_bypass_attempt', 'critical', 'open',
       'outbound_order', ?, NULL, NULL, NULL, NULL, NULL,
       'smart_picking', ?, ?, NULL, NULL,
       ?, ?, ?, ?, ?, ?, ?
     )`,
  ).run(
    details.orderId ?? null,
    details.orderId ?? null,
    details.source,
    ts,
    ts,
    ts,
    JSON.stringify(details),
    "Use PickingOptimizationService → AllocationService.commitLayerBoundPlan",
    ts,
    ts,
  );
}

export function assertNotSmartPickingLegacyBypass(
  source: string,
  db?: SqliteDatabase,
  ctx?: { actor?: string | null; orderId?: number | null },
): void {
  const forbidden = new Set([
    "direct_relation_allocate",
    "ignore_aging_layer",
    "direct_reservation_write",
    "direct_allocation_overwrite",
  ]);
  if (forbidden.has(source)) {
    if (db) recordSmartPickingLegacyBypass(db, { source, ...ctx });
    throw new ValidationError("picking_legacy_bypass_attempt");
  }
}
