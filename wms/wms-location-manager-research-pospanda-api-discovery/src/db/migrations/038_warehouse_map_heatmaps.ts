import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.4: Warehouse map operational heatmaps & spatial analysis.
 * Reuses existing warehouse_map_layouts / layout_versions / bindings (017–019).
 * Append-only. Never mutates inventory / reservation / allocation / picking.
 */
export const migrations: Migration[] = [
  {
    id: "038_warehouse_map_heatmaps",
    up(db) {
      db.exec(`
        CREATE TABLE warehouse_heatmap_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE warehouse_heatmap_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          layout_id INTEGER,
          layout_version_id INTEGER,
          map_content_hash TEXT,
          metric_type TEXT NOT NULL,
          period_start TEXT,
          period_end TEXT,
          period_code TEXT,
          status TEXT NOT NULL DEFAULT 'preview'
            CHECK (status IN (
              'preview','running','completed','completed_with_warning','failed','expired'
            )),
          input_hash TEXT NOT NULL,
          data_quality TEXT NOT NULL DEFAULT 'known'
            CHECK (data_quality IN (
              'known','partial','estimated','unknown','reconstructed'
            )),
          normalization TEXT NOT NULL DEFAULT 'absolute_thresholds'
            CHECK (normalization IN (
              'absolute_thresholds','min_max','percentile','log_scale'
            )),
          unit TEXT,
          cell_count INTEGER NOT NULL DEFAULT 0,
          warning_count INTEGER NOT NULL DEFAULT 0,
          legend_json TEXT,
          warnings_json TEXT,
          generated_by TEXT,
          generated_at TEXT NOT NULL,
          expires_at TEXT,
          client_event_id TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (layout_id) REFERENCES warehouse_map_layouts(id),
          FOREIGN KEY (layout_version_id) REFERENCES warehouse_map_layout_versions(id)
        );

        CREATE INDEX ix_heatmap_runs_wh ON warehouse_heatmap_runs(warehouse_id, metric_type, generated_at DESC);
        CREATE INDEX ix_heatmap_runs_hash ON warehouse_heatmap_runs(warehouse_id, input_hash);
        CREATE UNIQUE INDEX ux_heatmap_runs_client
          ON warehouse_heatmap_runs(client_event_id)
          WHERE client_event_id IS NOT NULL;

        CREATE TABLE warehouse_heatmap_cells (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          map_block_id INTEGER,
          metric_value REAL,
          normalized_value REAL,
          bucket TEXT,
          unit TEXT,
          data_quality TEXT NOT NULL DEFAULT 'known'
            CHECK (data_quality IN (
              'known','partial','estimated','unknown','reconstructed',
              'zero','no_activity','no_capacity','no_cost','unmapped','not_applicable'
            )),
          warning_codes_json TEXT,
          details_json TEXT,
          FOREIGN KEY (run_id) REFERENCES warehouse_heatmap_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (location_id) REFERENCES locations(id),
          UNIQUE (run_id, location_id)
        );

        CREATE INDEX ix_heatmap_cells_run ON warehouse_heatmap_cells(run_id);
        CREATE INDEX ix_heatmap_cells_location ON warehouse_heatmap_cells(location_id);

        CREATE TABLE warehouse_spatial_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          layout_version_id INTEGER,
          snapshot_at TEXT NOT NULL,
          quality TEXT NOT NULL DEFAULT 'reconstructed'
            CHECK (quality IN ('exact','reconstructed','estimated')),
          inventory_hash TEXT,
          occupancy_json TEXT,
          notes TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        CREATE INDEX ix_spatial_snapshots_wh
          ON warehouse_spatial_snapshots(warehouse_id, snapshot_at DESC);

        CREATE TABLE warehouse_map_ops_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          location_id INTEGER,
          run_id INTEGER,
          exception_code TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('info','warning','error','critical')),
          message TEXT NOT NULL,
          details_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        CREATE INDEX ix_map_ops_exceptions_wh
          ON warehouse_map_ops_exceptions(warehouse_id, created_at DESC);

        CREATE TABLE warehouse_map_ops_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          actor TEXT,
          payload_json TEXT,
          client_event_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        CREATE UNIQUE INDEX ux_map_ops_events_client
          ON warehouse_map_ops_events(client_event_id)
          WHERE client_event_id IS NOT NULL;
      `);
    },
  },
];
