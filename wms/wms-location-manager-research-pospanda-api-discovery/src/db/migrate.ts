import type Database from "better-sqlite3";
import { migrations as stage1Migrations } from "./migrations/001_warehouses_locations.js";
import { migrations as stage2Migrations } from "./migrations/002_products_product_locations.js";
import { migrations as stage3Migrations } from "./migrations/003_products_name_index.js";
import { migrations as stage4Migrations } from "./migrations/004_layout_aisles_templates.js";
import { migrations as stage5Migrations } from "./migrations/005_inbound.js";
import { migrations as stage6Migrations } from "./migrations/006_transfer.js";
import { migrations as stage7Migrations } from "./migrations/007_outbound.js";
import { migrations as stage8Migrations } from "./migrations/008_stocktake.js";
import { migrations as stage9Migrations } from "./migrations/009_inventory_revision.js";
import { migrations as stage10Migrations } from "./migrations/010_stocktake_quick_count.js";
import { migrations as stage11Migrations } from "./migrations/011_mobile_quick_count.js";
import { migrations as stage12Migrations } from "./migrations/012_mobile_upload_revision_immutable.js";
import { migrations as stage13Migrations } from "./migrations/013_mobile_catalog_and_jobs.js";
import { migrations as stage14Migrations } from "./migrations/014_mobile_assignment_claim.js";
import { migrations as stage15Migrations } from "./migrations/015_mobile_conflict_resolution.js";
import { migrations as stage16Migrations } from "./migrations/016_mobile_device_registry.js";
import { migrations as stage17Migrations } from "./migrations/017_warehouse_map_layout.js";
import { migrations as stage18Migrations } from "./migrations/018_warehouse_map_background_and_versions.js";
import { migrations as stage19Migrations } from "./migrations/019_warehouse_map_diff_export_backup.js";
import { migrations as stage20Migrations } from "./migrations/020_mobile_expected_snapshots.js";
import { migrations as stage21Migrations } from "./migrations/021_stocktake_quick_performance_indexes.js";
import { migrations as stage22Migrations } from "./migrations/022_product_location_label_jobs.js";
import { migrations as stage23Migrations } from "./migrations/023_inventory_audit_traceability.js";
import { migrations as stage24Migrations } from "./migrations/024_inventory_audit_advanced_integration.js";
import { migrations as stage25Migrations } from "./migrations/025_integration_fixture_orders.js";
import { migrations as stage26Migrations } from "./migrations/026_erp_folder_csv_staging_outbound.js";
import { migrations as stage27Migrations } from "./migrations/027_outbound_order_core.js";
import { migrations as stage28Migrations } from "./migrations/028_allocation_engine_core.js";
import { migrations as stage29Migrations } from "./migrations/029_routing_engine_core.js";
import { migrations as stage30Migrations } from "./migrations/030_picking_execution_core.js";
import { migrations as stage31Migrations } from "./migrations/031_wave_picking_core.js";
import { migrations as stage32Migrations } from "./migrations/032_dynamic_reallocation_core.js";
import { migrations as stage33Migrations } from "./migrations/033_shipment_confirmation_core.js";
import { migrations as stage34Migrations } from "./migrations/034_inventory_aging_core.js";
import { migrations as stage35Migrations } from "./migrations/035_abc_turnover_core.js";
import { migrations as stage36Migrations } from "./migrations/036_smart_putaway_core.js";
import { migrations as stage37Migrations } from "./migrations/037_smart_picking_optimization.js";
import { migrations as stage38Migrations } from "./migrations/038_warehouse_map_heatmaps.js";
import { migrations as stage39Migrations } from "./migrations/039_cycle_counting_core.js";
import { migrations as stage40Migrations } from "./migrations/040_replenishment_core.js";
import { migrations as stage41Migrations } from "./migrations/041_warehouse_operations_dashboard.js";
import { migrations as stage42Migrations } from "./migrations/042_operations_alert_dedupe_index.js";
import { migrations as stage43Migrations } from "./migrations/043_warehouse_reports_core.js";
import { migrations as stage44Migrations } from "./migrations/044_putaway_pda_assignments.js";
import { migrations as stage45Migrations } from "./migrations/045_user_auth.js";
import { migrations as stage46Migrations } from "./migrations/046_location_structure_kind.js";
import { migrations as stage47Migrations } from "./migrations/047_structure_kind_not_storable.js";
import { migrations as stage48Migrations } from "./migrations/048_erp_cloud_sync_outbox.js";

/** Ordered migration list. Stage 1/2 files are never edited; new stages append here. */
export const ALL_MIGRATIONS = [
  ...stage1Migrations,
  ...stage2Migrations,
  ...stage3Migrations,
  ...stage4Migrations,
  ...stage5Migrations,
  ...stage6Migrations,
  ...stage7Migrations,
  ...stage8Migrations,
  ...stage9Migrations,
  ...stage10Migrations,
  ...stage11Migrations,
  ...stage12Migrations,
  ...stage13Migrations,
  ...stage14Migrations,
  ...stage15Migrations,
  ...stage16Migrations,
  ...stage17Migrations,
  ...stage18Migrations,
  ...stage19Migrations,
  ...stage20Migrations,
  ...stage21Migrations,
  ...stage22Migrations,
  ...stage23Migrations,
  ...stage24Migrations,
  ...stage25Migrations,
  ...stage26Migrations,
  ...stage27Migrations,
  ...stage28Migrations,
  ...stage29Migrations,
  ...stage30Migrations,
  ...stage31Migrations,
  ...stage32Migrations,
  ...stage33Migrations,
  ...stage34Migrations,
  ...stage35Migrations,
  ...stage36Migrations,
  ...stage37Migrations,
  ...stage38Migrations,
  ...stage39Migrations,
  ...stage40Migrations,
  ...stage41Migrations,
  ...stage42Migrations,
  ...stage43Migrations,
  ...stage44Migrations,
  ...stage45Migrations,
  ...stage46Migrations,
  ...stage47Migrations,
  ...stage48Migrations,
];

/** @deprecated use ALL_MIGRATIONS */
const migrations = ALL_MIGRATIONS;

export const MIGRATION_IDS = ALL_MIGRATIONS.map((m) => m.id);

const SCHEMA_MIGRATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY NOT NULL,
    applied_at TEXT NOT NULL
  );
`;

/**
 * Applies pending migrations in order.
 * Safe to call repeatedly — already-applied ids are skipped.
 */
export function migrate(db: Database.Database): string[] {
  db.exec(SCHEMA_MIGRATIONS_TABLE);

  const applied = new Set(
    db
      .prepare("SELECT id FROM schema_migrations ORDER BY id")
      .all()
      .map((row) => (row as { id: string }).id),
  );

  const appliedNow: string[] = [];
  const insert = db.prepare(
    "INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)",
  );

  const runAll = db.transaction(() => {
    for (const migration of migrations) {
      if (applied.has(migration.id)) {
        continue;
      }
      migration.up(db);
      insert.run(migration.id, new Date().toISOString());
      appliedNow.push(migration.id);
    }
  });

  runAll();
  return appliedNow;
}

/** Applies pending migrations through `lastInclusiveId` (inclusive), then stops. */
export function migrateUpTo(db: Database.Database, lastInclusiveId: string): string[] {
  db.exec(SCHEMA_MIGRATIONS_TABLE);

  const applied = new Set(
    db
      .prepare("SELECT id FROM schema_migrations ORDER BY id")
      .all()
      .map((row) => (row as { id: string }).id),
  );

  const appliedNow: string[] = [];
  const insert = db.prepare(
    "INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)",
  );

  const runPartial = db.transaction(() => {
    for (const migration of ALL_MIGRATIONS) {
      if (applied.has(migration.id)) {
        if (migration.id === lastInclusiveId) break;
        continue;
      }
      migration.up(db);
      insert.run(migration.id, new Date().toISOString());
      appliedNow.push(migration.id);
      if (migration.id === lastInclusiveId) break;
    }
  });

  runPartial();
  return appliedNow;
}

export function listAppliedMigrations(db: Database.Database): string[] {
  db.exec(SCHEMA_MIGRATIONS_TABLE);
  return db
    .prepare("SELECT id FROM schema_migrations ORDER BY id")
    .all()
    .map((row) => (row as { id: string }).id);
}
