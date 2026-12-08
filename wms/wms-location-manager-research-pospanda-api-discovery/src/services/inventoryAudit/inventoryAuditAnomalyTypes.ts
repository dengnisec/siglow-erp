import type { KeysetCursor, PageResult } from "./inventoryAuditTypes.js";

export type AuditScanType = "incremental" | "full" | "relationship" | "source" | "integration";
export type AuditScanStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface AuditScanRun {
  id: number;
  scan_no: string;
  scan_type: AuditScanType;
  scope_type: string;
  scope_id: string | null;
  status: AuditScanStatus;
  started_at: string | null;
  completed_at: string | null;
  scanned_count: number;
  anomaly_count: number;
  error_count: number;
  last_transaction_id: number | null;
  cancel_requested: number;
  created_by: string | null;
  created_at: string;
}

export interface StartScanInput {
  scanType: AuditScanType;
  scopeType?: string;
  scopeId?: string | null;
  createdBy?: string | null;
}

/**
 * One call processes at most `batchSize` inventory_transactions rows (never the whole table),
 * so callers (IPC handler / renderer) drive the scan to completion by re-invoking this until
 * `done` is true, checking `cancel_requested` between calls if they want to offer a Cancel button.
 */
export interface RunScanBatchResult {
  scanRun: AuditScanRun;
  done: boolean;
  anomaliesThisBatch: number;
}

export type AuditAnomalyType =
  | "quantity_equation_broken"
  | "revision_not_advanced"
  | "revision_regression"
  | "revision_duplicate"
  | "revision_gap_unexpected"
  | "timeline_gap"
  | "current_stock_mismatch"
  | "unknown_origin"
  | "duplicate_transaction_no"
  | "transfer_unbalanced"
  | "transfer_pair_missing"
  | "transfer_quantity_mismatch"
  | "transfer_product_mismatch"
  | "transfer_batch_mismatch"
  | "transfer_same_location"
  | "transfer_source_mismatch"
  | "source_missing"
  | "source_line_missing"
  | "source_ref_missing"
  | "source_entity_not_found"
  | "operator_missing"
  | "operator_missing_for_correction"
  | "device_missing"
  | "batch_normalization_conflict"
  | "inventory_without_transaction"
  | "transaction_without_inventory_relation"
  | "integration_link_conflict"
  | "integration_link_failed"
  | "external_link_missing"
  | "duplicate_external_entity"
  | "duplicate_external_line"
  | "revision_conflict"
  | "stale_external_revision"
  | "payload_hash_conflict"
  | "integration_job_stuck"
  | "integration_job_failed"
  | "external_cancel_after_picking"
  | "external_cancel_after_shipment"
  | "external_update_after_shipment"
  | "shipment_not_written_back"
  | "writeback_failed"
  | "writeback_stuck"
  | "duplicate_writeback"
  | "external_line_mapping_missing"
  | "wms_order_without_external_source"
  | "external_order_without_wms_order"
  | "ordered_vs_shipped_mismatch"
  | "aging_source_missing"
  | "aging_layer_quantity_mismatch"
  | "aging_layer_negative_quantity"
  | "aging_layer_exceeds_on_hand"
  | "aging_expiry_before_receipt"
  | "aging_unknown_receipt_date"
  | "aging_outbound_layer_missing"
  | "aging_rebuild_conflict"
  | "aging_cost_missing"
  | "putaway_legacy_bypass_attempt"
  | "picking_legacy_bypass_attempt"
  | "legacy_picking_bypass_attempt"
  | "legacy_batch_picking_bypass_attempt"
  | "legacy_reallocation_bypass_attempt"
  | "legacy_shipment_bypass_attempt"
  | "replenishment_legacy_bypass_attempt"
  | "warehouse_map_legacy_bypass_attempt"
  | "legacy_routing_bypass_attempt"
  | "cycle_count_legacy_bypass_attempt"
  | (string & {});

export type AuditAnomalySeverity = "info" | "warning" | "error" | "critical";
export type AuditAnomalyStatus = "open" | "acknowledged" | "resolved" | "ignored";

export interface AuditAnomaly {
  id: number;
  scan_run_id: number | null;
  anomaly_type: AuditAnomalyType;
  severity: AuditAnomalySeverity;
  status: AuditAnomalyStatus;
  entity_type: string | null;
  entity_id: number | null;
  product_id: number | null;
  warehouse_id: number | null;
  location_id: number | null;
  batch_no: string | null;
  transaction_id: number | null;
  source_type: string | null;
  source_id: number | null;
  source_ref: string | null;
  integration_source_id: number | null;
  external_ref: string | null;
  detected_at: string;
  first_detected_at: string;
  last_detected_at: string;
  details_json: string | null;
  recommended_action: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditAnomalyFilter {
  scanRunId?: number | null;
  anomalyType?: AuditAnomalyType | null;
  severity?: AuditAnomalySeverity | null;
  status?: AuditAnomalyStatus | null;
  productId?: number | null;
  locationId?: number | null;
}

export interface AuditAnomalyPaginationOptions {
  cursor?: KeysetCursor | null;
  pageSize?: number;
}

export type AuditAnomalyPage = PageResult<AuditAnomaly>;
