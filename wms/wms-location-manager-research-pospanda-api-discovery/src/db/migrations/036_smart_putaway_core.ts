import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.2: Smart putaway & location recommendation.
 * Append-only. Stock moves only via InventoryService.transfer at execute time.
 */
export const migrations: Migration[] = [
  {
    id: "036_smart_putaway_core",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- Location capacity (nullable = unknown, not zero)
        ----------------------------------------------------------------
        ALTER TABLE locations ADD COLUMN max_weight_g REAL;
        ALTER TABLE locations ADD COLUMN max_volume_cm3 REAL;
        ALTER TABLE locations ADD COLUMN max_units INTEGER;
        ALTER TABLE locations ADD COLUMN max_cartons INTEGER;
        ALTER TABLE locations ADD COLUMN max_pallets INTEGER;
        ALTER TABLE locations ADD COLUMN max_length_mm REAL;
        ALTER TABLE locations ADD COLUMN max_width_mm REAL;
        ALTER TABLE locations ADD COLUMN max_height_mm REAL;
        ALTER TABLE locations ADD COLUMN capacity_mode TEXT NOT NULL DEFAULT 'units'
          CHECK (capacity_mode IN ('units', 'weight', 'volume', 'mixed', 'unlimited'));

        ----------------------------------------------------------------
        -- Product handling attributes (nullable — never invent as 0)
        ----------------------------------------------------------------
        ALTER TABLE products ADD COLUMN weight_g REAL;
        ALTER TABLE products ADD COLUMN volume_cm3 REAL;
        ALTER TABLE products ADD COLUMN length_mm REAL;
        ALTER TABLE products ADD COLUMN width_mm REAL;
        ALTER TABLE products ADD COLUMN height_mm REAL;
        ALTER TABLE products ADD COLUMN units_per_carton INTEGER;
        ALTER TABLE products ADD COLUMN is_fragile INTEGER NOT NULL DEFAULT 0 CHECK (is_fragile IN (0, 1));
        ALTER TABLE products ADD COLUMN is_heavy INTEGER NOT NULL DEFAULT 0 CHECK (is_heavy IN (0, 1));
        ALTER TABLE products ADD COLUMN is_hazardous INTEGER NOT NULL DEFAULT 0 CHECK (is_hazardous IN (0, 1));
        ALTER TABLE products ADD COLUMN is_high_value INTEGER NOT NULL DEFAULT 0 CHECK (is_high_value IN (0, 1));
        ALTER TABLE products ADD COLUMN handling_attrs_json TEXT;

        ----------------------------------------------------------------
        -- Sequences
        ----------------------------------------------------------------
        CREATE TABLE putaway_task_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE putaway_recommendation_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ----------------------------------------------------------------
        -- Policies
        ----------------------------------------------------------------
        CREATE TABLE putaway_policies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          policy_code TEXT NOT NULL,
          top_n INTEGER NOT NULL DEFAULT 5 CHECK (top_n BETWEEN 1 AND 20),
          capacity_safety_margin_percent REAL NOT NULL DEFAULT 5,
          weight_same_product REAL NOT NULL DEFAULT 20,
          weight_same_batch REAL NOT NULL DEFAULT 15,
          weight_abc_proximity REAL NOT NULL DEFAULT 20,
          weight_picking_distance REAL NOT NULL DEFAULT 15,
          weight_capacity_fit REAL NOT NULL DEFAULT 15,
          weight_empty_location REAL NOT NULL DEFAULT 5,
          weight_low_fragmentation REAL NOT NULL DEFAULT 5,
          weight_low_level_heavy REAL NOT NULL DEFAULT 5,
          weight_expiry_access REAL NOT NULL DEFAULT 5,
          unknown_dimension_strategy TEXT NOT NULL DEFAULT 'ALLOW_WITH_WARNING'
            CHECK (unknown_dimension_strategy IN (
              'BLOCK_IF_UNKNOWN', 'ALLOW_WITH_WARNING', 'USE_CONFIGURED_FALLBACK'
            )),
          unknown_weight_strategy TEXT NOT NULL DEFAULT 'ALLOW_WITH_WARNING'
            CHECK (unknown_weight_strategy IN (
              'BLOCK_IF_UNKNOWN', 'ALLOW_WITH_WARNING', 'USE_CONFIGURED_FALLBACK'
            )),
          fallback_weight_g REAL,
          fallback_volume_cm3 REAL,
          allow_mixed_sku INTEGER NOT NULL DEFAULT 1 CHECK (allow_mixed_sku IN (0, 1)),
          allow_mixed_batch INTEGER NOT NULL DEFAULT 0 CHECK (allow_mixed_batch IN (0, 1)),
          same_product_first INTEGER NOT NULL DEFAULT 1 CHECK (same_product_first IN (0, 1)),
          same_batch_first INTEGER NOT NULL DEFAULT 1 CHECK (same_batch_first IN (0, 1)),
          recommendation_ttl_seconds INTEGER NOT NULL DEFAULT 900,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          UNIQUE (warehouse_id, policy_code)
        );

        CREATE INDEX ix_putaway_policies_wh ON putaway_policies(warehouse_id, active);

        ----------------------------------------------------------------
        -- Tasks
        ----------------------------------------------------------------
        CREATE TABLE putaway_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          source_type TEXT NOT NULL
            CHECK (source_type IN (
              'receiving', 'initial_inventory', 'return', 'transfer_arrival', 'manual'
            )),
          source_id TEXT,
          source_line_id TEXT,
          inventory_relation_id INTEGER,
          product_id INTEGER NOT NULL,
          batch_no TEXT,
          expiry_date TEXT,
          quantity_to_putaway INTEGER NOT NULL CHECK (quantity_to_putaway > 0),
          quantity_putaway INTEGER NOT NULL DEFAULT 0 CHECK (quantity_putaway >= 0),
          current_location_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'ready', 'recommended', 'in_progress',
              'partially_completed', 'completed', 'blocked', 'cancelled', 'conflict'
            )),
          priority INTEGER NOT NULL DEFAULT 0,
          policy_id INTEGER,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (quantity_putaway <= quantity_to_putaway),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (current_location_id) REFERENCES locations(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          FOREIGN KEY (policy_id) REFERENCES putaway_policies(id)
        );

        CREATE INDEX ix_putaway_tasks_wh_status ON putaway_tasks(warehouse_id, status);
        CREATE INDEX ix_putaway_tasks_product ON putaway_tasks(product_id, status);

        CREATE TABLE putaway_task_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          execution_no INTEGER NOT NULL,
          target_location_id INTEGER NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          recommendation_run_id INTEGER,
          recommendation_id INTEGER,
          inventory_transaction_out_id INTEGER,
          inventory_transaction_in_id INTEGER,
          correlation_id TEXT,
          operator_id TEXT,
          device_id TEXT,
          client_event_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id),
          FOREIGN KEY (target_location_id) REFERENCES locations(id)
        );

        CREATE UNIQUE INDEX ux_putaway_exec_client_event
          ON putaway_task_items(device_id, client_event_id)
          WHERE device_id IS NOT NULL AND client_event_id IS NOT NULL;
        CREATE INDEX ix_putaway_task_items_task ON putaway_task_items(task_id);

        ----------------------------------------------------------------
        -- Recommendation runs / candidates
        ----------------------------------------------------------------
        CREATE TABLE putaway_recommendation_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          task_id INTEGER,
          policy_id INTEGER NOT NULL,
          mode TEXT NOT NULL CHECK (mode IN ('preview', 'batch_preview', 'commit_binding')),
          status TEXT NOT NULL
            CHECK (status IN (
              'draft', 'preview', 'completed', 'completed_with_warning', 'failed', 'expired'
            )),
          input_hash TEXT,
          inventory_snapshot_revision TEXT,
          location_snapshot_hash TEXT,
          candidate_count INTEGER NOT NULL DEFAULT 0,
          recommended_location_id INTEGER,
          created_by TEXT,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id),
          FOREIGN KEY (policy_id) REFERENCES putaway_policies(id),
          FOREIGN KEY (recommended_location_id) REFERENCES locations(id)
        );

        CREATE INDEX ix_putaway_rec_runs_task ON putaway_recommendation_runs(task_id, created_at DESC);

        CREATE TABLE putaway_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          task_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          rank INTEGER NOT NULL,
          total_score REAL NOT NULL,
          score_breakdown_json TEXT NOT NULL,
          positive_reasons_json TEXT,
          warnings_json TEXT,
          remaining_units REAL,
          remaining_weight_g REAL,
          remaining_volume_cm3 REAL,
          distance_estimated INTEGER NOT NULL DEFAULT 1,
          distance_score REAL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES putaway_recommendation_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          UNIQUE (run_id, location_id)
        );

        CREATE INDEX ix_putaway_candidates_run_rank ON putaway_candidates(run_id, rank);

        CREATE TABLE putaway_recommendations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          task_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          candidate_id INTEGER,
          is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
          selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES putaway_recommendation_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          FOREIGN KEY (candidate_id) REFERENCES putaway_candidates(id)
        );

        CREATE TABLE putaway_overrides (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          run_id INTEGER,
          original_location_id INTEGER,
          selected_location_id INTEGER NOT NULL,
          reason_code TEXT NOT NULL
            CHECK (reason_code IN (
              'physical_obstruction', 'temporary_location_issue', 'operator_efficiency',
              'location_label_problem', 'capacity_data_incorrect', 'supervisor_instruction', 'other'
            )),
          reason_note TEXT,
          operator_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id),
          FOREIGN KEY (run_id) REFERENCES putaway_recommendation_runs(id),
          FOREIGN KEY (original_location_id) REFERENCES locations(id),
          FOREIGN KEY (selected_location_id) REFERENCES locations(id)
        );

        ----------------------------------------------------------------
        -- Soft capacity reservations (not stock)
        ----------------------------------------------------------------
        CREATE TABLE putaway_capacity_reservations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          task_id INTEGER NOT NULL,
          run_id INTEGER,
          reserved_units INTEGER NOT NULL DEFAULT 0,
          reserved_weight_g REAL NOT NULL DEFAULT 0,
          reserved_volume_cm3 REAL NOT NULL DEFAULT 0,
          lease_token TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          released_at TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id)
        );

        CREATE INDEX ix_putaway_cap_res_loc
          ON putaway_capacity_reservations(location_id, expires_at);

        ----------------------------------------------------------------
        -- Events / exceptions
        ----------------------------------------------------------------
        CREATE TABLE putaway_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER,
          run_id INTEGER,
          event_type TEXT NOT NULL,
          payload_json TEXT,
          device_id TEXT,
          client_event_id TEXT,
          operator_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id)
        );

        CREATE UNIQUE INDEX ux_putaway_events_client
          ON putaway_events(device_id, client_event_id)
          WHERE device_id IS NOT NULL AND client_event_id IS NOT NULL;

        CREATE TABLE putaway_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER,
          exception_code TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
          message TEXT NOT NULL,
          details_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id)
        );
      `);
    },
  },
];
