import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 21.0: Warehouse reports & management analytics (read-only over formal modules).
 * Writes only report definitions / saved filters / runs / snapshots / exports / events.
 * Never mutates on_hand, revision, Inventory Transaction, Reservation, Allocation,
 * Picking, Shipment, Putaway, Cycle Count, Replenishment, or Operations Alert status.
 */
export const migrations: Migration[] = [
  {
    id: "043_warehouse_reports_core",
    up(db) {
      db.exec(`
        CREATE TABLE report_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE report_export_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE report_snapshot_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE report_definitions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          report_code TEXT NOT NULL UNIQUE,
          name_key TEXT NOT NULL,
          description_key TEXT NOT NULL,
          category TEXT NOT NULL,
          dataset_version TEXT NOT NULL DEFAULT '1',
          allowed_dimensions_json TEXT NOT NULL DEFAULT '[]',
          allowed_measures_json TEXT NOT NULL DEFAULT '[]',
          allowed_filters_json TEXT NOT NULL DEFAULT '[]',
          default_columns_json TEXT NOT NULL DEFAULT '[]',
          default_sort_json TEXT NOT NULL DEFAULT '[]',
          supported_formats_json TEXT NOT NULL DEFAULT '["csv","xlsx","pdf"]',
          permission_code TEXT NOT NULL DEFAULT 'reports.view',
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX ix_report_defs_category ON report_definitions(category, active);

        CREATE TABLE report_definition_versions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          definition_id INTEGER NOT NULL,
          version INTEGER NOT NULL,
          snapshot_json TEXT NOT NULL,
          created_by TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (definition_id) REFERENCES report_definitions(id),
          UNIQUE (definition_id, version)
        );

        CREATE TABLE report_saved_filters (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          saved_no TEXT NOT NULL UNIQUE,
          report_code TEXT NOT NULL,
          name TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          visibility TEXT NOT NULL DEFAULT 'private'
            CHECK (visibility IN ('private','warehouse_shared')),
          warehouse_id INTEGER,
          query_json TEXT NOT NULL,
          columns_json TEXT,
          sort_json TEXT,
          group_by_json TEXT,
          format_pref TEXT,
          definition_version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE INDEX ix_report_saved_owner ON report_saved_filters(owner_id, updated_at);
        CREATE INDEX ix_report_saved_wh ON report_saved_filters(warehouse_id, visibility);

        CREATE TABLE report_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          report_code TEXT NOT NULL,
          definition_id INTEGER,
          definition_version INTEGER NOT NULL DEFAULT 1,
          warehouse_scope_json TEXT NOT NULL,
          query_json TEXT NOT NULL,
          query_hash TEXT NOT NULL,
          dataset_version TEXT NOT NULL DEFAULT '1',
          mode TEXT NOT NULL DEFAULT 'preview'
            CHECK (mode IN ('preview','export','snapshot')),
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN (
              'draft','previewing','ready','running','completed',
              'completed_with_warning','failed','cancelled','expired'
            )),
          row_count INTEGER,
          estimated_total INTEGER,
          data_quality TEXT NOT NULL DEFAULT 'unknown',
          warning_count INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          checkpoint_json TEXT,
          client_event_id TEXT,
          generated_by TEXT,
          started_at TEXT,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (definition_id) REFERENCES report_definitions(id)
        );
        CREATE INDEX ix_report_runs_code ON report_runs(report_code, created_at DESC);
        CREATE INDEX ix_report_runs_hash ON report_runs(query_hash, mode, status);
        CREATE UNIQUE INDEX ux_report_runs_client
          ON report_runs(client_event_id) WHERE client_event_id IS NOT NULL;

        CREATE TABLE report_run_checkpoints (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          checkpoint_key TEXT NOT NULL,
          cursor_json TEXT,
          rows_done INTEGER NOT NULL DEFAULT 0,
          payload_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES report_runs(id) ON DELETE CASCADE,
          UNIQUE (run_id, checkpoint_key)
        );

        CREATE TABLE report_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          snapshot_no TEXT NOT NULL UNIQUE,
          report_code TEXT NOT NULL,
          warehouse_id INTEGER NOT NULL,
          period_type TEXT NOT NULL,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          input_hash TEXT NOT NULL,
          dataset_version TEXT NOT NULL,
          metrics_json TEXT NOT NULL,
          data_quality TEXT NOT NULL,
          generated_by TEXT,
          generated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          UNIQUE (warehouse_id, report_code, period_type, period_start, input_hash)
        );
        CREATE INDEX ix_report_snap_wh ON report_snapshots(warehouse_id, report_code, period_start);

        CREATE TABLE report_exports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          export_no TEXT NOT NULL UNIQUE,
          run_id INTEGER,
          report_code TEXT NOT NULL,
          format TEXT NOT NULL CHECK (format IN ('csv','xlsx','pdf')),
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending','running','completed','failed','cancelled')),
          row_count INTEGER,
          byte_size INTEGER,
          content_hash TEXT,
          mime_type TEXT,
          query_hash TEXT,
          data_quality TEXT,
          error_message TEXT,
          generated_by TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          FOREIGN KEY (run_id) REFERENCES report_runs(id)
        );
        CREATE INDEX ix_report_exports_run ON report_exports(run_id);

        CREATE TABLE report_export_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          export_id INTEGER NOT NULL,
          storage_kind TEXT NOT NULL DEFAULT 'temp'
            CHECK (storage_kind IN ('temp','user_chosen')),
          file_name TEXT NOT NULL,
          relative_path TEXT,
          absolute_path_redacted TEXT,
          content_hash TEXT,
          byte_size INTEGER,
          created_at TEXT NOT NULL,
          purged_at TEXT,
          FOREIGN KEY (export_id) REFERENCES report_exports(id) ON DELETE CASCADE
        );

        CREATE TABLE report_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER,
          export_id INTEGER,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{}',
          actor_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX ix_report_events_run ON report_events(run_id, created_at);

        CREATE TABLE report_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER,
          code TEXT NOT NULL,
          message TEXT NOT NULL,
          details_json TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE report_dashboard_layouts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER,
          owner_id TEXT NOT NULL,
          layout_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (owner_id, warehouse_id)
        );

        CREATE TABLE report_user_preferences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_id TEXT NOT NULL UNIQUE,
          prefs_json TEXT NOT NULL DEFAULT '{}',
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS ix_inv_tx_wh_created_id
          ON inventory_transactions(warehouse_id, created_at DESC, id DESC);
      `);
    },
  },
];
