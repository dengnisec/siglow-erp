import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";

const FORBIDDEN = new Set([
  "legacy_reallocation",
  "substitute_stock",
  "replace_batch_inplace",
  "move_allocation",
  "legacy_reallocation_bypass",
  "short_pick_recovery",
  "wave_short_recovery",
  "dynamic_reallocation_via_allocation_service",
]);

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Append-only Stage 18.2 audit anomaly for legacy / in-execution reallocation bypass attempts.
 * Does not require a scan run (scan_run_id may be null).
 */
export function recordLegacyReallocationBypassAttempt(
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
       NULL, 'legacy_reallocation_bypass_attempt', 'critical', 'open',
       'outbound_order', ?, NULL, ?, NULL, NULL, NULL,
       'outbound_order', ?, ?, NULL, NULL,
       ?, ?, ?, ?, ?, ?, ?
     )`,
  ).run(
    orderId,
    warehouseId,
    orderId,
    details.source ?? "allocation_reallocate",
    ts,
    ts,
    ts,
    JSON.stringify({
      reason: details.reason ?? "legacy_reallocation_bypass_attempt",
      source: details.source ?? null,
      actor: details.actor ?? null,
      ...(details.extra ?? {}),
    }),
    "Use DynamicReallocationService / ReallocationDecisionService / ExecutionPatchService for in-execution recovery",
    ts,
    ts,
  );
}

export function assertNotLegacyReallocationBypass(
  source: string,
  db?: SqliteDatabase,
  ctx?: { orderId?: number | null; actor?: string | null },
): void {
  if (FORBIDDEN.has(source)) {
    if (db) {
      recordLegacyReallocationBypassAttempt(db, {
        orderId: ctx?.orderId ?? null,
        source,
        reason: "forbidden_legacy_source",
        actor: ctx?.actor ?? null,
      });
    }
    throw new ValidationError("legacy_reallocation_bypass_attempt");
  }
}

/**
 * Blocks AllocationService.prePickingReallocate when execution has already started
 * (scan / pick / short / wave membership). Writes audit anomaly then throws.
 */
export function assertPrePickingReallocateAllowed(
  db: SqliteDatabase,
  orderId: number,
  actor?: string | null,
): void {
  const reasons: string[] = [];

  const inWave = db
    .prepare(
      `SELECT w.id AS wave_id, w.status AS wave_status
       FROM picking_wave_orders wo
       JOIN picking_waves w ON w.id = wo.wave_id
       WHERE wo.outbound_order_id = ?
         AND wo.status IN ('included','picking')
         AND w.status NOT IN ('cancelled')
       LIMIT 1`,
    )
    .get(orderId) as { wave_id: number; wave_status: string } | undefined;
  if (inWave) {
    reasons.push(`wave_order:${inWave.wave_id}:${inWave.wave_status}`);
  }

  const startedTask = db
    .prepare(
      `SELECT id, status FROM picking_tasks
       WHERE outbound_order_id = ?
         AND status IN ('in_progress','paused','completed','completed_with_shortage','conflict','stale')
       LIMIT 1`,
    )
    .get(orderId) as { id: number; status: string } | undefined;
  if (startedTask) {
    reasons.push(`picking_started:${startedTask.id}:${startedTask.status}`);
  }

  const picked = db
    .prepare(
      `SELECT COALESCE(SUM(picked_quantity),0) AS q FROM picking_task_items pti
       JOIN picking_tasks pt ON pt.id = pti.picking_task_id
       WHERE pt.outbound_order_id = ?`,
    )
    .get(orderId) as { q: number };
  if (picked.q > 0) reasons.push(`picked_quantity:${picked.q}`);

  const shortPick = db
    .prepare(
      `SELECT COALESCE(SUM(short_quantity),0) AS q FROM picking_task_items pti
       JOIN picking_tasks pt ON pt.id = pti.picking_task_id
       WHERE pt.outbound_order_id = ?`,
    )
    .get(orderId) as { q: number };
  if (shortPick.q > 0) reasons.push(`short_pick:${shortPick.q}`);

  const wavePicked = db
    .prepare(
      `SELECT COALESCE(SUM(picked_quantity),0) AS q FROM picking_wave_task_items
       WHERE outbound_order_id = ?`,
    )
    .get(orderId) as { q: number };
  if (wavePicked.q > 0) reasons.push(`wave_picked_quantity:${wavePicked.q}`);

  const waveShort = db
    .prepare(
      `SELECT COALESCE(SUM(short_quantity),0) AS q FROM picking_wave_task_items
       WHERE outbound_order_id = ?`,
    )
    .get(orderId) as { q: number };
  if (waveShort.q > 0) reasons.push(`wave_short:${waveShort.q}`);

  const scanEvents = db
    .prepare(
      `SELECT COUNT(*) AS c FROM picking_scan_events pse
       JOIN picking_tasks pt ON pt.id = pse.picking_task_id
       WHERE pt.outbound_order_id = ?`,
    )
    .get(orderId) as { c: number };
  if (scanEvents.c > 0) reasons.push(`scan_events:${scanEvents.c}`);

  const waveScans = db
    .prepare(
      `SELECT COUNT(*) AS c FROM picking_wave_scan_events e
       JOIN picking_waves w ON w.id = e.wave_id
       JOIN picking_wave_orders wo ON wo.wave_id = w.id
       WHERE wo.outbound_order_id = ?`,
    )
    .get(orderId) as { c: number };
  if (waveScans.c > 0) reasons.push(`wave_scan_events:${waveScans.c}`);

  if (reasons.length === 0) return;

  recordLegacyReallocationBypassAttempt(db, {
    orderId,
    source: "allocation_service_reallocate",
    reason: "in_execution_reallocation_forbidden",
    actor: actor ?? null,
    extra: { blockers: reasons },
  });
  throw new ValidationError("legacy_reallocation_bypass_attempt");
}
