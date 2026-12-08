import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import type { AuthService } from "./AuthService.js";
import type { DataPurgeDomain, DataPurgeResult } from "./authTypes.js";

/** Child tables first; FK checks are disabled during purge as a safety net. */
const DOMAIN_TABLES: Record<DataPurgeDomain, string[]> = {
  erp_staging: [
    "staging_outbound_order_lines",
    "staging_outbound_orders",
    "staging_outbound_order_sequences",
    "integration_ingest_files",
    "integration_fixture_orders",
  ],
  outbound_operations: [
    "picking_scan_events",
    "picking_exceptions",
    "picking_task_events",
    "picking_wave_scan_events",
    "picking_sortation_events",
    "picking_wave_exceptions",
    "picking_wave_events",
    "picking_optimization_events",
    "picking_score_breakdowns",
    "picking_plan_lines",
    "picking_plan_results",
    "picking_plan_candidates",
    "picking_strategy_comparisons",
    "picking_congestion_snapshots",
    "shipment_inventory_links",
    "shipment_confirmations",
    "shipment_events",
    "shipment_exceptions",
    "outbound_allocation_events",
    "outbound_route_events",
    "reallocation_events",
    "execution_patch_items",
    "picking_task_items",
    "picking_task_stops",
    "picking_wave_task_items",
    "picking_wave_stops",
    "picking_wave_picked_pools",
    "shipment_items",
    "outbound_route_stop_allocations",
    "outbound_route_stops",
    "reallocation_decisions",
    "reallocation_links",
    "reallocation_candidates",
    "execution_patch_sets",
    "outbound_allocations",
    "outbound_allocation_candidates",
    "inventory_reservations",
    "inventory_reservations_v2",
    "picking_tasks",
    "picking_containers",
    "picking_wave_orders",
    "picking_wave_containers",
    "shipments",
    "outbound_routes",
    "reallocation_runs",
    "outbound_allocation_runs",
    "picking_optimization_runs",
    "picking_optimization_exceptions",
    "picking_waves",
    "reallocation_requests",
    "outbound_order_events",
    "outbound_order_relations",
    "outbound_order_items",
    "picking_task_sequences",
    "picking_wave_sequences",
    "shipment_sequences",
    "shipment_confirmation_sequences",
    "outbound_route_sequences",
    "outbound_route_run_sequences",
    "outbound_allocation_sequences",
    "outbound_allocation_run_sequences",
    "inventory_reservation_sequences",
    "reallocation_run_sequences",
    "reallocation_request_sequences",
    "picking_optimization_sequences",
    "outbound_order_core_sequences",
    "outbound_orders",
  ],
  inbound_operations: [
    "putaway_events",
    "putaway_exceptions",
    "putaway_overrides",
    "putaway_capacity_reservations",
    "putaway_recommendations",
    "putaway_candidates",
    "putaway_task_items",
    "putaway_recommendation_runs",
    "putaway_tasks",
    "putaway_pda_assignments",
    "inbound_order_items",
    "inbound_orders",
    "putaway_recommendation_sequences",
    "putaway_task_sequences",
    "inbound_order_sequences",
  ],
  transfer_operations: ["transfer_order_items", "transfer_orders", "transfer_order_sequences"],
  stocktake_operations: [
    "cycle_count_events",
    "cycle_count_exceptions",
    "cycle_count_approvals",
    "cycle_count_reviews",
    "cycle_count_assignments",
    "cycle_count_checkpoints",
    "cycle_count_task_items",
    "cycle_count_tasks",
    "cycle_count_plan_items",
    "cycle_count_plans",
    "cycle_count_metrics",
    "cycle_count_task_sequences",
    "cycle_count_plan_sequences",
    "cycle_count_policy_sequences",
    "stocktake_quick_entries",
    "stocktake_quick_snapshot",
    "stocktake_items",
    "stocktake_orders",
    "stocktake_order_sequences",
    "mobile_count_upload_transactions",
    "mobile_count_upload_items",
    "mobile_count_job_uploads",
    "mobile_count_job_assignments",
    "mobile_count_uploads",
    "mobile_count_jobs",
    "mobile_count_conflicts",
    "mobile_count_conflict_audit",
    "mobile_assignment_claim_audit",
    "mobile_barcode_resolutions",
    "mobile_count_expected_lines",
    "mobile_count_expected_snapshots",
  ],
  integration_logs: [
    "integration_events",
    "integration_writebacks",
    "external_entity_links",
    "integration_jobs",
    "integration_job_sequences",
    "integration_writeback_sequences",
    "audit_anomalies",
    "audit_scan_runs",
    "audit_scan_run_sequences",
  ],
  analytics_snapshots: [
    "picking_optimization_exceptions",
    "picking_operator_load_snapshots",
    "inventory_aging_layer_consumptions",
    "inventory_aging_layers",
    "inventory_aging_rebuild_checkpoints",
    "inventory_aging_rebuild_runs",
    "abc_classification_results",
    "abc_product_metrics",
    "demand_variability_snapshots",
    "turnover_snapshots",
    "inventory_structure_alerts",
    "abc_calculation_runs",
    "abc_classification_version_sequences",
    "abc_run_sequences",
    "warehouse_heatmap_cells",
    "warehouse_heatmap_runs",
    "warehouse_spatial_snapshots",
    "warehouse_map_ops_exceptions",
    "warehouse_map_ops_events",
    "operations_alert_events",
    "operations_alert_assignments",
    "operations_alert_snoozes",
    "operations_alerts",
    "operations_alert_runs",
    "operations_metric_snapshots",
    "operations_recommendations",
    "operations_checkpoints",
    "operations_dashboard_widgets",
    "operations_dashboard_configs",
    "report_events",
    "report_exceptions",
    "report_export_files",
    "report_exports",
    "report_snapshots",
    "report_run_checkpoints",
    "report_runs",
    "report_export_sequences",
    "report_snapshot_sequences",
    "report_run_sequences",
    "replenishment_events",
    "replenishment_exceptions",
    "replenishment_metrics",
    "replenishment_allocations",
    "replenishment_capacity_reservations",
    "replenishment_source_candidates",
    "replenishment_task_items",
    "replenishment_tasks",
    "replenishment_suggestions",
    "replenishment_runs",
    "replenishment_task_sequences",
    "replenishment_run_sequences",
    "replenishment_policy_sequences",
  ],
};

/**
 * Superuser-only selective purge of operational data. Master data (warehouses, products, locations, users) is never touched.
 */
export class AuthDataPurgeService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly auth: AuthService,
  ) {}

  purge(token: string | null | undefined, domains: DataPurgeDomain[]): DataPurgeResult {
    this.auth.requireSuperuser(token);
    if (!domains.length) throw new ValidationError("AUTH_PURGE_DOMAINS_REQUIRED");
    const unique = [...new Set(domains)];
    const deletedRows: Record<string, number> = {};

    // SQLite ignores FK pragma changes inside an active transaction.
    this.db.pragma("foreign_keys = OFF");
    try {
      const run = this.db.transaction(() => {
        for (const domain of unique) {
          for (const table of DOMAIN_TABLES[domain]) {
            if (!this.tableExists(table)) continue;
            const info = this.db.prepare(`DELETE FROM ${table}`).run();
            deletedRows[table] = info.changes;
          }
        }
      });
      run();
    } finally {
      this.db.pragma("foreign_keys = ON");
    }
    return { domains: unique, deletedRows };
  }

  listDomains(): DataPurgeDomain[] {
    return Object.keys(DOMAIN_TABLES) as DataPurgeDomain[];
  }

  private tableExists(name: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(name) as { ok: number } | undefined;
    return Boolean(row);
  }
}
