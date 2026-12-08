import { beforeEach, describe, expect, it } from "vitest";
import {
  listAppliedMigrations,
  migrate,
  openMemoryDatabase,
  type SqliteDatabase,
} from "../src/db/index.js";

const ALL_MIGRATIONS = [
  "001_warehouses_locations",
  "002_products_product_locations",
  "003_products_name_index",
  "004_layout_aisles_templates",
  "005_inbound",
  "006_transfer",
  "007_outbound",
  "008_stocktake",
  "009_inventory_revision",
  "010_stocktake_quick_count",
  "011_mobile_quick_count",
  "012_mobile_upload_revision_immutable",
  "013_mobile_catalog_and_jobs",
  "014_mobile_assignment_claim",
  "015_mobile_conflict_resolution",
  "016_mobile_device_registry",
  "017_warehouse_map_layout",
  "018_warehouse_map_background_and_versions",
  "019_warehouse_map_diff_export_backup",
  "020_mobile_expected_snapshots",
  "021_stocktake_quick_performance_indexes",
  "022_product_location_label_jobs",
  "023_inventory_audit_traceability",
  "024_inventory_audit_advanced_integration",
  "025_integration_fixture_orders",
  "026_erp_folder_csv_staging_outbound",
  "027_outbound_order_core",
  "028_allocation_engine_core",
  "029_routing_engine_core",
  "030_picking_execution_core",
  "031_wave_picking_core",
  "032_dynamic_reallocation_core",
  "033_shipment_confirmation_core",
  "034_inventory_aging_core",
  "035_abc_turnover_core",
  "036_smart_putaway_core",
  "037_smart_picking_optimization",
  "038_warehouse_map_heatmaps",
  "039_cycle_counting_core",
  "040_replenishment_core",
  "041_warehouse_operations_dashboard",
  "042_operations_alert_dedupe_index",
  "043_warehouse_reports_core",
  "044_putaway_pda_assignments",
  "045_user_auth",
  "046_location_structure_kind",
  "047_structure_kind_not_storable",
  "048_erp_cloud_sync_outbox",
];

describe("migrate", () => {
  let db: SqliteDatabase;

  beforeEach(() => {
    db = openMemoryDatabase({ migrate: false });
  });

  it("enables foreign_keys on openDatabase path", () => {
    const migrated = openMemoryDatabase();
    expect(migrated.pragma("foreign_keys", { simple: true })).toBe(1);
    migrated.close();
  });

  it("applies all ordered migrations from an empty database", () => {
    const applied = migrate(db);
    expect(applied).toEqual(ALL_MIGRATIONS);
    expect(listAppliedMigrations(db)).toEqual(ALL_MIGRATIONS);

    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name IN (
             'warehouses', 'locations', 'products', 'product_locations',
             'warehouse_aisles', 'shelf_templates',
             'inbound_orders', 'inbound_order_items', 'inventory_transactions',
             'inbound_order_sequences',
             'transfer_orders', 'transfer_order_items', 'transfer_order_sequences',
             'outbound_orders', 'outbound_order_items', 'outbound_order_sequences',
             'stocktake_orders', 'stocktake_items', 'stocktake_order_sequences',
             'stocktake_quick_entries', 'stocktake_quick_snapshot',
             'app_settings', 'product_barcodes', 'mobile_count_uploads',
             'mobile_count_upload_items', 'mobile_count_upload_transactions',
             'mobile_barcode_resolutions', 'catalog_tombstones', 'catalog_sync_meta',
             'mobile_count_jobs', 'mobile_count_job_assignments', 'mobile_count_job_uploads',
             'mobile_assignment_claim_audit', 'mobile_count_conflicts',
             'mobile_count_conflict_audit', 'mobile_devices', 'mobile_device_audit'
           )
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual([
      "app_settings",
      "catalog_sync_meta",
      "catalog_tombstones",
      "inbound_order_items",
      "inbound_order_sequences",
      "inbound_orders",
      "inventory_transactions",
      "locations",
      "mobile_assignment_claim_audit",
      "mobile_barcode_resolutions",
      "mobile_count_conflict_audit",
      "mobile_count_conflicts",
      "mobile_count_job_assignments",
      "mobile_count_job_uploads",
      "mobile_count_jobs",
      "mobile_count_upload_items",
      "mobile_count_upload_transactions",
      "mobile_count_uploads",
      "mobile_device_audit",
      "mobile_devices",
      "outbound_order_items",
      "outbound_order_sequences",
      "outbound_orders",
      "product_barcodes",
      "product_locations",
      "products",
      "shelf_templates",
      "stocktake_items",
      "stocktake_order_sequences",
      "stocktake_orders",
      "stocktake_quick_entries",
      "stocktake_quick_snapshot",
      "transfer_order_items",
      "transfer_order_sequences",
      "transfer_orders",
      "warehouse_aisles",
      "warehouses",
    ]);
  });

  it("is idempotent on second run", () => {
    expect(migrate(db)).toEqual(ALL_MIGRATIONS);
    expect(migrate(db)).toEqual([]);
  });

  it("creates unique index on warehouse_id + aisle + zone + level + position", () => {
    migrate(db);
    const indexes = db
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'index' AND tbl_name = 'locations'`,
      )
      .all() as Array<{ name: string; sql: string | null }>;

    const coords = indexes.find((i) => i.name === "ux_locations_coords");
    expect(coords?.sql).toMatch(/warehouse_id/i);
    expect(coords?.sql).toMatch(/aisle/i);
    expect(coords?.sql).toMatch(/zone/i);
    expect(coords?.sql).toMatch(/level/i);
    expect(coords?.sql).toMatch(/position/i);
  });

  it("creates warehouses and locations with expected columns", () => {
    migrate(db);

    const warehouseCols = db
      .prepare("PRAGMA table_info(warehouses)")
      .all() as Array<{ name: string }>;
    expect(warehouseCols.map((c) => c.name)).toEqual([
      "id",
      "code",
      "name",
      "remark",
      "created_at",
      "updated_at",
    ]);

    const locationCols = db
      .prepare("PRAGMA table_info(locations)")
      .all() as Array<{ name: string }>;
    expect(locationCols.map((c) => c.name)).toEqual([
      "id",
      "warehouse_id",
      "aisle",
      "zone",
      "level",
      "position",
      "location_code",
      "status",
      "remark",
      "created_at",
      "updated_at",
      "picking_priority",
      "location_role",
      "max_weight_g",
      "max_volume_cm3",
      "max_units",
      "max_cartons",
      "max_pallets",
      "max_length_mm",
      "max_width_mm",
      "max_height_mm",
      "capacity_mode",
      "structure_kind",
    ]);
  });

  it("creates products and product_locations with expected columns and FKs", () => {
    migrate(db);

    const productCols = db
      .prepare("PRAGMA table_info(products)")
      .all() as Array<{ name: string }>;
    expect(productCols.map((c) => c.name)).toEqual([
      "id",
      "reference",
      "barcode",
      "name",
      "created_at",
      "updated_at",
      "is_active",
      "archived_at",
      "archived_by",
      "archive_reason",
      "weight_g",
      "volume_cm3",
      "length_mm",
      "width_mm",
      "height_mm",
      "units_per_carton",
      "is_fragile",
      "is_heavy",
      "is_hazardous",
      "is_high_value",
      "handling_attrs_json",
    ]);

    const plCols = db
      .prepare("PRAGMA table_info(product_locations)")
      .all() as Array<{ name: string }>;
    expect(plCols.map((c) => c.name)).toEqual([
      "id",
      "product_id",
      "location_id",
      "quantity",
      "batch_no",
      "created_at",
      "updated_at",
      "revision",
      "received_at",
      "expiry_date",
    ]);

    const fks = db
      .prepare("PRAGMA foreign_key_list(product_locations)")
      .all() as Array<{ table: string; from: string; on_delete: string }>;
    expect(fks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: "products",
          from: "product_id",
          on_delete: "CASCADE",
        }),
        expect.objectContaining({
          table: "locations",
          from: "location_id",
          on_delete: "CASCADE",
        }),
      ]),
    );
  });

  it("uses ifnull(batch_no, '') for product_locations uniqueness", () => {
    migrate(db);
    const indexes = db
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'index'
           AND name = 'ux_product_locations_product_location_batch'`,
      )
      .all() as Array<{ name: string; sql: string | null }>;
    expect(indexes).toHaveLength(1);
    expect(indexes[0]?.sql?.toLowerCase()).toContain("ifnull");
  });

  it("applies only pending Stage 2+ when Stage 1 is already applied", async () => {
    const { migrations: stage1 } = await import(
      "../src/db/migrations/001_warehouses_locations.js"
    );
    db.exec(`
      CREATE TABLE schema_migrations (
        id TEXT PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);
    stage1[0]!.up(db);
    db.prepare(
      "INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)",
    ).run("001_warehouses_locations", new Date().toISOString());

    const applied = migrate(db);
    expect(applied).toEqual([
      "002_products_product_locations",
      "003_products_name_index",
      "004_layout_aisles_templates",
      "005_inbound",
      "006_transfer",
      "007_outbound",
      "008_stocktake",
      "009_inventory_revision",
      "010_stocktake_quick_count",
      "011_mobile_quick_count",
      "012_mobile_upload_revision_immutable",
      "013_mobile_catalog_and_jobs",
      "014_mobile_assignment_claim",
      "015_mobile_conflict_resolution",
      "016_mobile_device_registry",
      "017_warehouse_map_layout",
      "018_warehouse_map_background_and_versions",
      "019_warehouse_map_diff_export_backup",
      "020_mobile_expected_snapshots",
      "021_stocktake_quick_performance_indexes",
      "022_product_location_label_jobs",
      "023_inventory_audit_traceability",
      "024_inventory_audit_advanced_integration",
      "025_integration_fixture_orders",
      "026_erp_folder_csv_staging_outbound",
      "027_outbound_order_core",
      "028_allocation_engine_core",
      "029_routing_engine_core",
      "030_picking_execution_core",
      "031_wave_picking_core",
      "032_dynamic_reallocation_core",
      "033_shipment_confirmation_core",
      "034_inventory_aging_core",
      "035_abc_turnover_core",
      "036_smart_putaway_core",
      "037_smart_picking_optimization",
      "038_warehouse_map_heatmaps",
      "039_cycle_counting_core",
      "040_replenishment_core",
      "041_warehouse_operations_dashboard",
      "042_operations_alert_dedupe_index",
      "043_warehouse_reports_core",
      "044_putaway_pda_assignments",
      "045_user_auth",
      "046_location_structure_kind",
      "047_structure_kind_not_storable",
      "048_erp_cloud_sync_outbox",
    ]);
    expect(listAppliedMigrations(db)).toEqual(ALL_MIGRATIONS);
  });

  it("creates products name index in migration 003", () => {
    migrate(db);
    const indexes = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND name = 'ix_products_name'`,
      )
      .all() as Array<{ name: string }>;
    expect(indexes).toHaveLength(1);
  });

  it("adds product_locations.revision via 009 with default 0", () => {
    migrate(db);
    const cols = db
      .prepare(`PRAGMA table_info(product_locations)`)
      .all() as Array<{ name: string; dflt_value: string | null }>;
    const rev = cols.find((c) => c.name === "revision");
    expect(rev).toBeTruthy();
    expect(String(rev!.dflt_value)).toBe("0");
  });

  it("adds quick count tables and order columns via 010", () => {
    migrate(db);
    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name IN ('stocktake_quick_entries', 'stocktake_quick_snapshot')
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual([
      "stocktake_quick_entries",
      "stocktake_quick_snapshot",
    ]);
    const cols = db
      .prepare(`PRAGMA table_info(stocktake_orders)`)
      .all() as Array<{ name: string }>;
    const names = cols.map((c) => c.name);
    expect(names).toContain("count_mode");
    expect(names).toContain("source_type");
    expect(names).toContain("source_ref");
  });

  it("adds quick count performance indexes via 021", () => {
    migrate(db);
    const indexes = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index'
           AND name IN (
             'ix_stocktake_quick_entries_order_barcode',
             'ix_stocktake_quick_entries_order_barcode_scanned',
             'ix_stocktake_quick_entries_order_product_active',
             'ix_stocktake_quick_entries_order_void_scanned',
             'ix_product_locations_location_product'
           )
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(indexes.map((i) => i.name)).toEqual([
      "ix_product_locations_location_product",
      "ix_stocktake_quick_entries_order_barcode",
      "ix_stocktake_quick_entries_order_barcode_scanned",
      "ix_stocktake_quick_entries_order_product_active",
      "ix_stocktake_quick_entries_order_void_scanned",
    ]);
  });

  it("adds ERP folder-CSV staging/ingest tables and integration_sources columns via 026", () => {
    migrate(db);

    const sourceCols = db
      .prepare(`PRAGMA table_info(integration_sources)`)
      .all() as Array<{ name: string }>;
    expect(sourceCols.map((c) => c.name)).toEqual(
      expect.arrayContaining(["adapter_code", "config_json"]),
    );

    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name IN (
             'staging_outbound_order_sequences', 'staging_outbound_orders',
             'staging_outbound_order_lines', 'integration_ingest_files'
           )
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual([
      "integration_ingest_files",
      "staging_outbound_order_lines",
      "staging_outbound_order_sequences",
      "staging_outbound_orders",
    ]);

    const uniqueIndexes = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index'
           AND name IN (
             'ux_staging_outbound_source_ext', 'ux_staging_outbound_line_ext',
             'ux_ingest_files_source_hash'
           )
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(uniqueIndexes).toHaveLength(3);
  });

  it("evolves outbound_orders/items and adds Stage 19.1 tables via 027", () => {
    migrate(db);

    const orderCols = db
      .prepare(`PRAGMA table_info(outbound_orders)`)
      .all() as Array<{ name: string }>;
    const orderColNames = orderCols.map((c) => c.name);
    expect(orderColNames).toEqual(
      expect.arrayContaining([
        "order_type",
        "priority",
        "warehouse_id",
        "order_date",
        "required_ship_date",
        "customer_code",
        "customer_name",
        "shipping_name",
        "notes",
        "internal_notes",
        "source_id",
        "source_system_id",
        "external_order_id",
        "external_order_no",
        "staging_order_id",
        "total_lines",
        "total_ordered_quantity",
        "on_hold_at",
        "on_hold_by",
        "on_hold_reason",
        "cancelled_at",
        "cancelled_by",
        "cancelled_reason",
      ]),
    );

    const itemCols = db
      .prepare(`PRAGMA table_info(outbound_order_items)`)
      .all() as Array<{ name: string; notnull: number }>;
    const itemColNames = itemCols.map((c) => c.name);
    expect(itemColNames).toEqual(
      expect.arrayContaining([
        "line_no",
        "external_line_id",
        "product_reference_snapshot",
        "barcode_snapshot",
        "description_snapshot",
        "unit_of_measure",
        "ordered_quantity",
        "cancelled_quantity",
        "planned_quantity",
        "allocated_quantity",
        "picked_quantity",
        "shipped_quantity",
        "short_quantity",
        "line_status",
      ]),
    );
    const locationCol = itemCols.find((c) => c.name === "location_id");
    expect(locationCol?.notnull).toBe(0);

    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name IN (
             'outbound_order_events', 'outbound_order_relations',
             'outbound_order_core_sequences'
           )
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual([
      "outbound_order_core_sequences",
      "outbound_order_events",
      "outbound_order_relations",
    ]);

    const stagingCols = db
      .prepare(`PRAGMA table_info(staging_outbound_orders)`)
      .all() as Array<{ name: string }>;
    expect(stagingCols.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        "promoted_at",
        "promoted_by",
        "promoted_outbound_order_id",
      ]),
    );

    const fks = db
      .prepare("PRAGMA foreign_key_list(outbound_order_items)")
      .all() as Array<{ table: string; from: string; on_delete: string }>;
    expect(fks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: "outbound_orders",
          from: "order_id",
          on_delete: "CASCADE",
        }),
      ]),
    );
  });

  it("027 preserves legacy outbound rows and defaults order_type/priority", () => {
    migrate(db);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO outbound_orders (order_no, status, source_type, created_at, updated_at)
       VALUES ('OB2026010100001', 'draft', 'manual', ?, ?)`,
    ).run(now, now);
    const row = db
      .prepare(`SELECT * FROM outbound_orders WHERE order_no = ?`)
      .get("OB2026010100001") as Record<string, unknown>;
    expect(row.order_type).toBe("manual");
    expect(row.priority).toBe("normal");
    expect(row.total_lines).toBe(0);
  });

  it("adds allocation/reservation schema via 028", () => {
    migrate(db);
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "inventory_reservations",
        "outbound_allocation_runs",
        "outbound_allocation_candidates",
        "outbound_allocations",
        "outbound_allocation_events",
      ]),
    );
    const plCols = db.prepare(`PRAGMA table_info(product_locations)`).all() as Array<{ name: string }>;
    expect(plCols.map((c) => c.name)).toEqual(expect.arrayContaining(["received_at", "expiry_date"]));
    const locCols = db.prepare(`PRAGMA table_info(locations)`).all() as Array<{ name: string }>;
    expect(locCols.map((c) => c.name)).toEqual(expect.arrayContaining(["picking_priority", "location_role"]));
  });

  it("adds routing engine schema via 029", () => {
    migrate(db);
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "warehouse_route_nodes",
        "warehouse_route_edges",
        "warehouse_route_profiles",
        "outbound_route_runs",
        "outbound_routes",
        "outbound_route_stops",
        "outbound_route_stop_allocations",
        "outbound_route_events",
      ]),
    );
    const orderCols = db.prepare(`PRAGMA table_info(outbound_orders)`).all() as Array<{ name: string }>;
    expect(orderCols.map((c) => c.name)).toContain("routing_status");
  });

  it("adds picking execution schema via 030", () => {
    migrate(db);
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "picking_tasks",
        "picking_task_stops",
        "picking_task_items",
        "picking_scan_events",
        "picking_exceptions",
        "picking_task_events",
        "picking_containers",
      ]),
    );
  });
});
