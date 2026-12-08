import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.3: Smart picking optimization — aging-layer allocation binding,
 * policies, explainable plans. Append-only. Does not mutate on_hand.
 */
export const migrations: Migration[] = [
  {
    id: "037_smart_picking_optimization",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- Bind reservations / allocations to aging layers (nullable)
        ----------------------------------------------------------------
        ALTER TABLE inventory_reservations ADD COLUMN aging_layer_id INTEGER
          REFERENCES inventory_aging_layers(id);
        ALTER TABLE outbound_allocations ADD COLUMN aging_layer_id INTEGER
          REFERENCES inventory_aging_layers(id);

        CREATE INDEX ix_inv_reservations_aging_layer
          ON inventory_reservations(aging_layer_id, status);
        CREATE INDEX ix_outbound_allocations_aging_layer
          ON outbound_allocations(aging_layer_id, status);

        ----------------------------------------------------------------
        -- Sequences
        ----------------------------------------------------------------
        CREATE TABLE picking_optimization_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE picking_policy_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ----------------------------------------------------------------
        -- Policies (versioned via picking_policy_versions)
        ----------------------------------------------------------------
        CREATE TABLE picking_policies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          policy_code TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          current_version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          UNIQUE (warehouse_id, policy_code)
        );

        CREATE INDEX ix_picking_policies_wh ON picking_policies(warehouse_id, active);

        CREATE TABLE picking_policy_versions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          policy_id INTEGER NOT NULL,
          version INTEGER NOT NULL,
          primary_aging_mode TEXT NOT NULL DEFAULT 'FEFO'
            CHECK (primary_aging_mode IN ('FIFO', 'FEFO')),
          full_case_first INTEGER NOT NULL DEFAULT 1 CHECK (full_case_first IN (0, 1)),
          aging_before_full_case INTEGER NOT NULL DEFAULT 1 CHECK (aging_before_full_case IN (0, 1)),
          allow_partial_allocation INTEGER NOT NULL DEFAULT 1 CHECK (allow_partial_allocation IN (0, 1)),
          fefo_null_expiry_mode TEXT NOT NULL DEFAULT 'AFTER_DATED'
            CHECK (fefo_null_expiry_mode IN ('AFTER_DATED', 'BLOCK', 'TREAT_AS_FIFO')),
          unknown_case_mode TEXT NOT NULL DEFAULT 'SKIP_FULL_CASE'
            CHECK (unknown_case_mode IN ('SKIP_FULL_CASE', 'BLOCK_IF_REQUIRED')),
          top_n INTEGER NOT NULL DEFAULT 3 CHECK (top_n BETWEEN 1 AND 10),
          preview_ttl_seconds INTEGER NOT NULL DEFAULT 900,
          weight_distance REAL NOT NULL DEFAULT 20,
          weight_location_count REAL NOT NULL DEFAULT 15,
          weight_batch_count REAL NOT NULL DEFAULT 10,
          weight_layer_count REAL NOT NULL DEFAULT 5,
          weight_split_case REAL NOT NULL DEFAULT 15,
          weight_fragmentation REAL NOT NULL DEFAULT 10,
          weight_congestion REAL NOT NULL DEFAULT 5,
          weight_operator_load REAL NOT NULL DEFAULT 5,
          weight_full_case_bonus REAL NOT NULL DEFAULT 15,
          weight_same_aisle_bonus REAL NOT NULL DEFAULT 10,
          weight_complete_layer_bonus REAL NOT NULL DEFAULT 10,
          weight_priority_bonus REAL NOT NULL DEFAULT 10,
          route_mode TEXT NOT NULL DEFAULT 'NEAREST_NEIGHBOR'
            CHECK (route_mode IN (
              'ORIGINAL', 'LOCATION_SORT', 'NEAREST_NEIGHBOR', 'DIJKSTRA', 'ZONE_AISLE'
            )),
          created_by TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (policy_id) REFERENCES picking_policies(id),
          UNIQUE (policy_id, version)
        );

        ----------------------------------------------------------------
        -- Optimization runs / plans
        ----------------------------------------------------------------
        CREATE TABLE picking_optimization_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('order', 'wave')),
          order_id INTEGER,
          wave_id INTEGER,
          policy_id INTEGER NOT NULL,
          policy_version INTEGER NOT NULL,
          mode TEXT NOT NULL CHECK (mode IN ('preview', 'commit', 'compare', 'wave_preview', 'wave_commit')),
          status TEXT NOT NULL
            CHECK (status IN (
              'draft', 'preview', 'completed', 'completed_with_warning',
              'committed', 'failed', 'expired', 'superseded'
            )),
          input_hash TEXT,
          order_revision TEXT,
          inventory_snapshot_revision TEXT,
          reservation_snapshot_hash TEXT,
          aging_snapshot_hash TEXT,
          location_snapshot_hash TEXT,
          route_graph_version TEXT,
          candidate_plan_count INTEGER NOT NULL DEFAULT 0,
          selected_plan_id INTEGER,
          error_message TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          committed_at TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (policy_id) REFERENCES picking_policies(id)
        );

        CREATE INDEX ix_pick_opt_runs_order ON picking_optimization_runs(order_id, created_at DESC);
        CREATE INDEX ix_pick_opt_runs_wh ON picking_optimization_runs(warehouse_id, status);

        CREATE TABLE picking_plan_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          plan_rank INTEGER NOT NULL,
          strategy_label TEXT NOT NULL,
          total_score REAL NOT NULL,
          total_distance REAL,
          distance_quality TEXT NOT NULL DEFAULT 'estimated'
            CHECK (distance_quality IN ('exact', 'estimated', 'unavailable')),
          location_count INTEGER NOT NULL DEFAULT 0,
          batch_count INTEGER NOT NULL DEFAULT 0,
          layer_count INTEGER NOT NULL DEFAULT 0,
          full_case_quantity INTEGER NOT NULL DEFAULT 0,
          loose_unit_quantity INTEGER NOT NULL DEFAULT 0,
          split_count INTEGER NOT NULL DEFAULT 0,
          allocated_quantity INTEGER NOT NULL DEFAULT 0,
          shortage_quantity INTEGER NOT NULL DEFAULT 0,
          estimated_seconds REAL,
          congestion_score REAL,
          positive_reasons_json TEXT,
          warnings_json TEXT,
          score_breakdown_json TEXT NOT NULL,
          selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES picking_optimization_runs(id) ON DELETE CASCADE,
          UNIQUE (run_id, plan_rank)
        );

        CREATE TABLE picking_plan_results (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          plan_candidate_id INTEGER NOT NULL,
          allocation_run_id INTEGER,
          picking_task_id INTEGER,
          committed INTEGER NOT NULL DEFAULT 0 CHECK (committed IN (0, 1)),
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES picking_optimization_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (plan_candidate_id) REFERENCES picking_plan_candidates(id)
        );

        CREATE TABLE picking_plan_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          plan_candidate_id INTEGER NOT NULL,
          order_id INTEGER NOT NULL,
          order_line_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          aging_layer_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          received_at TEXT,
          expiry_date TEXT,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          full_case_quantity INTEGER NOT NULL DEFAULT 0,
          loose_unit_quantity INTEGER NOT NULL DEFAULT 0,
          route_sequence INTEGER,
          distance_from_prev REAL,
          score REAL,
          reasons_json TEXT,
          allocation_id INTEGER,
          reservation_id INTEGER,
          created_at TEXT NOT NULL,
          FOREIGN KEY (plan_candidate_id) REFERENCES picking_plan_candidates(id) ON DELETE CASCADE,
          FOREIGN KEY (aging_layer_id) REFERENCES inventory_aging_layers(id)
        );

        CREATE INDEX ix_pick_plan_lines_plan ON picking_plan_lines(plan_candidate_id);
        CREATE INDEX ix_pick_plan_lines_layer ON picking_plan_lines(aging_layer_id);

        CREATE TABLE picking_score_breakdowns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          plan_candidate_id INTEGER NOT NULL,
          metric_code TEXT NOT NULL,
          metric_value REAL NOT NULL,
          weight REAL NOT NULL,
          contribution REAL NOT NULL,
          note TEXT,
          FOREIGN KEY (plan_candidate_id) REFERENCES picking_plan_candidates(id) ON DELETE CASCADE
        );

        CREATE TABLE picking_strategy_comparisons (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          left_plan_id INTEGER NOT NULL,
          right_plan_id INTEGER NOT NULL,
          delta_distance REAL,
          delta_locations INTEGER,
          delta_batches INTEGER,
          delta_splits INTEGER,
          delta_score REAL,
          summary_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES picking_optimization_runs(id) ON DELETE CASCADE
        );

        CREATE TABLE picking_congestion_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER,
          warehouse_id INTEGER NOT NULL,
          location_id INTEGER,
          aisle TEXT,
          open_task_count INTEGER NOT NULL DEFAULT 0,
          active_operator_count INTEGER NOT NULL DEFAULT 0,
          congestion_score REAL NOT NULL DEFAULT 0,
          quality TEXT NOT NULL DEFAULT 'estimated',
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        CREATE TABLE picking_operator_load_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER,
          warehouse_id INTEGER NOT NULL,
          operator_id TEXT NOT NULL,
          open_task_count INTEGER NOT NULL DEFAULT 0,
          open_line_count INTEGER NOT NULL DEFAULT 0,
          estimated_units INTEGER NOT NULL DEFAULT 0,
          estimated_distance REAL NOT NULL DEFAULT 0,
          load_score REAL NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        CREATE TABLE picking_optimization_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER,
          order_id INTEGER,
          event_type TEXT NOT NULL,
          payload_json TEXT,
          actor TEXT,
          client_event_id TEXT,
          created_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX ux_pick_opt_events_client
          ON picking_optimization_events(client_event_id)
          WHERE client_event_id IS NOT NULL;

        CREATE TABLE picking_optimization_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER,
          order_id INTEGER,
          exception_code TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
          message TEXT NOT NULL,
          details_json TEXT,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
];
