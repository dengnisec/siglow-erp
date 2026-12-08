import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.6: Picking-face replenishment core.
 * Planning/holds/capacity only until execute → InventoryService.transferInventory.
 * Append-only. Does not consume order reservations or mutate Allocation/Picking history.
 */
export const migrations: Migration[] = [
  {
    id: "040_replenishment_core",
    up(db) {
      db.exec(`
        CREATE TABLE replenishment_policy_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE replenishment_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE replenishment_task_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE replenishment_policies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          policy_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          default_minimum INTEGER NOT NULL DEFAULT 10 CHECK (default_minimum >= 0),
          default_maximum INTEGER NOT NULL DEFAULT 100 CHECK (default_maximum >= 0),
          default_safety_stock INTEGER NOT NULL DEFAULT 5 CHECK (default_safety_stock >= 0),
          default_target INTEGER,
          abc_a_days_of_supply REAL NOT NULL DEFAULT 7,
          abc_b_days_of_supply REAL NOT NULL DEFAULT 14,
          abc_c_days_of_supply REAL NOT NULL DEFAULT 30,
          full_case_first INTEGER NOT NULL DEFAULT 1 CHECK (full_case_first IN (0, 1)),
          aging_strategy TEXT NOT NULL DEFAULT 'FIFO'
            CHECK (aging_strategy IN ('FIFO', 'FEFO', 'SAME_BATCH_FIRST')),
          same_batch_first INTEGER NOT NULL DEFAULT 1 CHECK (same_batch_first IN (0, 1)),
          prefer_few_sources INTEGER NOT NULL DEFAULT 1 CHECK (prefer_few_sources IN (0, 1)),
          weight_fifo_fefo REAL NOT NULL DEFAULT 25,
          weight_same_batch REAL NOT NULL DEFAULT 15,
          weight_full_case REAL NOT NULL DEFAULT 15,
          weight_source_empty REAL NOT NULL DEFAULT 10,
          weight_few_sources REAL NOT NULL DEFAULT 10,
          weight_distance REAL NOT NULL DEFAULT 15,
          weight_congestion REAL NOT NULL DEFAULT 5,
          weight_capacity_fit REAL NOT NULL DEFAULT 5,
          allow_reserve_direct_pick INTEGER NOT NULL DEFAULT 1 CHECK (allow_reserve_direct_pick IN (0, 1)),
          wave_shortage_strategy TEXT NOT NULL DEFAULT 'ALLOW_PARTIAL_WAVE'
            CHECK (wave_shortage_strategy IN (
              'BLOCK_WAVE_UNTIL_REPLENISHED', 'ALLOW_RESERVE_LOCATION_PICK', 'ALLOW_PARTIAL_WAVE'
            )),
          unknown_capacity_strategy TEXT NOT NULL DEFAULT 'ALLOW_WITH_WARNING'
            CHECK (unknown_capacity_strategy IN (
              'BLOCK_IF_UNKNOWN', 'ALLOW_WITH_WARNING', 'USE_FALLBACK'
            )),
          fallback_max_units INTEGER,
          top_n INTEGER NOT NULL DEFAULT 3 CHECK (top_n BETWEEN 1 AND 20),
          task_max_lines INTEGER NOT NULL DEFAULT 50 CHECK (task_max_lines BETWEEN 1 AND 500),
          recommendation_ttl_seconds INTEGER NOT NULL DEFAULT 900,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          CHECK (default_maximum >= default_minimum),
          CHECK (default_safety_stock <= default_maximum)
        );

        CREATE INDEX ix_repl_policies_wh ON replenishment_policies(warehouse_id, is_active);

        CREATE TABLE replenishment_location_profiles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
          minimum_quantity INTEGER NOT NULL DEFAULT 0 CHECK (minimum_quantity >= 0),
          maximum_quantity INTEGER NOT NULL DEFAULT 0 CHECK (maximum_quantity >= 0),
          safety_stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (safety_stock_quantity >= 0),
          target_quantity INTEGER,
          reorder_point INTEGER,
          preferred_replenishment_quantity INTEGER,
          case_quantity INTEGER,
          priority INTEGER NOT NULL DEFAULT 50,
          policy_id INTEGER,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          batch_constraint TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          FOREIGN KEY (policy_id) REFERENCES replenishment_policies(id),
          UNIQUE (warehouse_id, product_id, location_id),
          CHECK (maximum_quantity >= minimum_quantity),
          CHECK (safety_stock_quantity <= maximum_quantity OR maximum_quantity = 0)
        );

        CREATE INDEX ix_repl_profiles_wh_prod
          ON replenishment_location_profiles(warehouse_id, product_id, active);
        CREATE INDEX ix_repl_profiles_loc
          ON replenishment_location_profiles(location_id, active);
        CREATE UNIQUE INDEX ux_repl_profiles_primary
          ON replenishment_location_profiles(warehouse_id, product_id)
          WHERE is_primary = 1 AND active = 1;

        CREATE TABLE replenishment_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          policy_id INTEGER NOT NULL,
          policy_version INTEGER NOT NULL,
          mode TEXT NOT NULL CHECK (mode IN ('preview', 'batch_preview', 'commit')),
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN (
              'draft', 'preview', 'committed', 'failed', 'expired', 'completed_with_warning'
            )),
          trigger_type TEXT NOT NULL
            CHECK (trigger_type IN (
              'MIN_MAX', 'SAFETY_STOCK', 'ORDER_DRIVEN', 'WAVE_DRIVEN',
              'SHORT_PICK_RECOVERY', 'MANUAL', 'SCHEDULED_REVIEW'
            )),
          scope_type TEXT NOT NULL DEFAULT 'warehouse'
            CHECK (scope_type IN ('warehouse', 'zone', 'sku', 'abc', 'risk', 'manual')),
          scope_json TEXT,
          input_hash TEXT,
          inventory_snapshot_revision TEXT,
          suggestion_count INTEGER NOT NULL DEFAULT 0,
          task_count INTEGER NOT NULL DEFAULT 0,
          total_need_quantity INTEGER NOT NULL DEFAULT 0,
          estimated_distance REAL,
          estimated_minutes REAL,
          client_event_id TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          committed_at TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (policy_id) REFERENCES replenishment_policies(id)
        );

        CREATE INDEX ix_repl_runs_wh ON replenishment_runs(warehouse_id, status, created_at DESC);
        CREATE UNIQUE INDEX ux_repl_runs_client
          ON replenishment_runs(client_event_id)
          WHERE client_event_id IS NOT NULL;

        CREATE TABLE replenishment_suggestions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          profile_id INTEGER,
          product_id INTEGER NOT NULL,
          target_location_id INTEGER NOT NULL,
          trigger_type TEXT NOT NULL,
          priority_code TEXT NOT NULL DEFAULT 'normal'
            CHECK (priority_code IN ('critical', 'urgent', 'high', 'normal', 'low')),
          priority_score REAL NOT NULL DEFAULT 50,
          on_hand_picking INTEGER NOT NULL DEFAULT 0,
          reserved_picking INTEGER NOT NULL DEFAULT 0,
          available_picking INTEGER NOT NULL DEFAULT 0,
          open_demand INTEGER NOT NULL DEFAULT 0,
          wave_demand INTEGER NOT NULL DEFAULT 0,
          active_replenishment_in INTEGER NOT NULL DEFAULT 0,
          active_replenishment_out INTEGER NOT NULL DEFAULT 0,
          projected_available INTEGER NOT NULL DEFAULT 0,
          replenishment_need INTEGER NOT NULL DEFAULT 0,
          target_quantity INTEGER NOT NULL DEFAULT 0,
          suggested_quantity INTEGER NOT NULL DEFAULT 0,
          minimum_quantity INTEGER NOT NULL DEFAULT 0,
          maximum_quantity INTEGER NOT NULL DEFAULT 0,
          safety_stock_quantity INTEGER NOT NULL DEFAULT 0,
          days_of_cover_after REAL,
          reasons_json TEXT,
          warnings_json TEXT,
          demand_breakdown_json TEXT,
          selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
          task_id INTEGER,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES replenishment_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (profile_id) REFERENCES replenishment_location_profiles(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (target_location_id) REFERENCES locations(id)
        );

        CREATE INDEX ix_repl_suggestions_run ON replenishment_suggestions(run_id, priority_score DESC);
        CREATE INDEX ix_repl_suggestions_wh ON replenishment_suggestions(warehouse_id, trigger_type);

        CREATE TABLE replenishment_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          run_id INTEGER,
          suggestion_id INTEGER,
          profile_id INTEGER,
          product_id INTEGER NOT NULL,
          target_location_id INTEGER NOT NULL,
          trigger_type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN (
              'draft', 'ready', 'assigned', 'in_progress', 'partially_completed',
              'completed', 'cancelled', 'blocked', 'conflict', 'stale'
            )),
          priority_code TEXT NOT NULL DEFAULT 'normal'
            CHECK (priority_code IN ('critical', 'urgent', 'high', 'normal', 'low')),
          priority_score REAL NOT NULL DEFAULT 50,
          suggested_quantity INTEGER NOT NULL CHECK (suggested_quantity > 0),
          completed_quantity INTEGER NOT NULL DEFAULT 0 CHECK (completed_quantity >= 0),
          remaining_quantity INTEGER NOT NULL DEFAULT 0 CHECK (remaining_quantity >= 0),
          aging_strategy TEXT NOT NULL DEFAULT 'FIFO',
          preferred_batch_no TEXT,
          assigned_to TEXT,
          policy_id INTEGER,
          policy_version INTEGER,
          cancel_reason TEXT,
          started_at TEXT,
          completed_at TEXT,
          cancelled_at TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (completed_quantity <= suggested_quantity),
          CHECK (remaining_quantity = suggested_quantity - completed_quantity),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (run_id) REFERENCES replenishment_runs(id),
          FOREIGN KEY (suggestion_id) REFERENCES replenishment_suggestions(id),
          FOREIGN KEY (profile_id) REFERENCES replenishment_location_profiles(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (target_location_id) REFERENCES locations(id),
          FOREIGN KEY (policy_id) REFERENCES replenishment_policies(id)
        );

        CREATE INDEX ix_repl_tasks_wh_status ON replenishment_tasks(warehouse_id, status, priority_score DESC);
        CREATE INDEX ix_repl_tasks_target ON replenishment_tasks(target_location_id, status);
        CREATE INDEX ix_repl_tasks_product ON replenishment_tasks(product_id, status);

        CREATE TABLE replenishment_task_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          execution_no INTEGER NOT NULL,
          source_location_id INTEGER NOT NULL,
          source_inventory_relation_id INTEGER,
          aging_layer_id INTEGER,
          batch_no TEXT,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          inventory_transaction_out_id INTEGER,
          inventory_transaction_in_id INTEGER,
          correlation_id TEXT,
          operator_id TEXT,
          device_id TEXT,
          client_event_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES replenishment_tasks(id),
          FOREIGN KEY (source_location_id) REFERENCES locations(id)
        );

        CREATE UNIQUE INDEX ux_repl_exec_client_event
          ON replenishment_task_items(device_id, client_event_id)
          WHERE device_id IS NOT NULL AND client_event_id IS NOT NULL;
        CREATE INDEX ix_repl_task_items_task ON replenishment_task_items(task_id);

        CREATE TABLE replenishment_source_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          suggestion_id INTEGER NOT NULL,
          rank INTEGER NOT NULL,
          source_location_id INTEGER NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          aging_layer_id INTEGER,
          batch_no TEXT,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          available_quantity INTEGER NOT NULL,
          total_score REAL NOT NULL,
          score_breakdown_json TEXT NOT NULL,
          distance_quality REAL,
          reasons_json TEXT,
          warnings_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES replenishment_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (suggestion_id) REFERENCES replenishment_suggestions(id) ON DELETE CASCADE,
          FOREIGN KEY (source_location_id) REFERENCES locations(id)
        );

        CREATE INDEX ix_repl_candidates_sug ON replenishment_source_candidates(suggestion_id, rank);

        -- Source inventory soft-hold (NOT an order reservation)
        CREATE TABLE replenishment_allocations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          task_id INTEGER NOT NULL,
          suggestion_id INTEGER,
          inventory_relation_id INTEGER NOT NULL,
          aging_layer_id INTEGER,
          source_location_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          batch_no TEXT,
          held_quantity INTEGER NOT NULL CHECK (held_quantity > 0),
          remaining_held_quantity INTEGER NOT NULL CHECK (remaining_held_quantity >= 0),
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'partially_released', 'released', 'consumed')),
          lease_token TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          released_at TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (task_id) REFERENCES replenishment_tasks(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          FOREIGN KEY (source_location_id) REFERENCES locations(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          CHECK (remaining_held_quantity <= held_quantity)
        );

        CREATE INDEX ix_repl_alloc_relation
          ON replenishment_allocations(inventory_relation_id, status);
        CREATE INDEX ix_repl_alloc_task ON replenishment_allocations(task_id, status);

        CREATE TABLE replenishment_capacity_reservations (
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
          FOREIGN KEY (task_id) REFERENCES replenishment_tasks(id)
        );

        CREATE INDEX ix_repl_cap_res_loc
          ON replenishment_capacity_reservations(location_id, expires_at);

        CREATE TABLE replenishment_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER,
          run_id INTEGER,
          event_type TEXT NOT NULL,
          payload_json TEXT,
          device_id TEXT,
          client_event_id TEXT,
          operator_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES replenishment_tasks(id)
        );

        CREATE UNIQUE INDEX ux_repl_events_client
          ON replenishment_events(device_id, client_event_id)
          WHERE device_id IS NOT NULL AND client_event_id IS NOT NULL;
        CREATE INDEX ix_repl_events_task ON replenishment_events(task_id, created_at DESC);

        CREATE TABLE replenishment_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER,
          run_id INTEGER,
          exception_code TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
          message TEXT NOT NULL,
          details_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES replenishment_tasks(id)
        );

        CREATE INDEX ix_repl_exceptions_code ON replenishment_exceptions(exception_code, created_at DESC);

        CREATE TABLE replenishment_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          metric_date TEXT NOT NULL,
          replenishment_task_count INTEGER NOT NULL DEFAULT 0,
          replenishment_quantity INTEGER NOT NULL DEFAULT 0,
          average_completion_time_seconds REAL,
          urgent_task_rate REAL,
          partial_completion_rate REAL,
          source_location_count INTEGER NOT NULL DEFAULT 0,
          target_location_count INTEGER NOT NULL DEFAULT 0,
          replenishment_distance REAL,
          pick_face_stockout_rate REAL,
          wave_blocked_by_replenishment INTEGER NOT NULL DEFAULT 0,
          replenishment_failure_rate REAL,
          details_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          UNIQUE (warehouse_id, metric_date)
        );
      `);
    },
  },
];
