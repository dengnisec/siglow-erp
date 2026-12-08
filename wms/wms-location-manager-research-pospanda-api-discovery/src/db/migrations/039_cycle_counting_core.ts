import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.5: Cycle counting & intelligent count planning.
 * Planning/governance layer only — count quantities remain on stocktake_* (Stage 16).
 * Append-only. Inventory mutations still go through InventoryService only.
 */
export const migrations: Migration[] = [
  {
    id: "039_cycle_counting_core",
    up(db) {
      db.exec(`
        CREATE TABLE cycle_count_policy_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE cycle_count_policies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          policy_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER,
          name TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          abc_period_a_days INTEGER NOT NULL DEFAULT 30,
          abc_period_b_days INTEGER NOT NULL DEFAULT 90,
          abc_period_c_days INTEGER NOT NULL DEFAULT 180,
          xyz_period_x_days INTEGER NOT NULL DEFAULT 30,
          xyz_period_y_days INTEGER NOT NULL DEFAULT 90,
          xyz_period_z_days INTEGER NOT NULL DEFAULT 180,
          high_value_threshold REAL,
          risk_weights_json TEXT NOT NULL,
          recount_rules_json TEXT NOT NULL,
          approval_rules_json TEXT NOT NULL,
          blind_default INTEGER NOT NULL DEFAULT 1 CHECK (blind_default IN (0, 1)),
          conflict_strategy TEXT NOT NULL DEFAULT 'CONFLICT_ON_CHANGE'
            CHECK (conflict_strategy IN (
              'SNAPSHOT_ONLY','CONFLICT_ON_CHANGE','SOFT_FREEZE','HARD_FREEZE'
            )),
          task_max_sku INTEGER NOT NULL DEFAULT 200,
          task_max_locations INTEGER NOT NULL DEFAULT 100,
          recount_require_different_operator INTEGER NOT NULL DEFAULT 1
            CHECK (recount_require_different_operator IN (0, 1)),
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        CREATE INDEX ix_cc_policies_wh ON cycle_count_policies(warehouse_id, is_active);

        CREATE TABLE cycle_count_plan_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE cycle_count_plans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          plan_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          policy_id INTEGER NOT NULL,
          policy_version INTEGER NOT NULL,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN (
              'draft','preview','published','in_progress','completed','cancelled','conflict'
            )),
          scope_type TEXT NOT NULL DEFAULT 'risk_based'
            CHECK (scope_type IN (
              'full','cycle','spot','risk_based','exception','manual'
            )),
          count_types_json TEXT NOT NULL DEFAULT '["CYCLE","DETAILED"]',
          planned_item_count INTEGER NOT NULL DEFAULT 0,
          planned_location_count INTEGER NOT NULL DEFAULT 0,
          estimated_duration_minutes INTEGER,
          risk_threshold REAL NOT NULL DEFAULT 0,
          input_hash TEXT,
          client_event_id TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          published_at TEXT,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (policy_id) REFERENCES cycle_count_policies(id)
        );

        CREATE INDEX ix_cc_plans_wh ON cycle_count_plans(warehouse_id, status, created_at DESC);
        CREATE UNIQUE INDEX ux_cc_plans_client
          ON cycle_count_plans(client_event_id)
          WHERE client_event_id IS NOT NULL;

        CREATE TABLE cycle_count_plan_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          plan_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          abc_class TEXT,
          xyz_class TEXT,
          risk_score REAL NOT NULL DEFAULT 0,
          risk_breakdown_json TEXT,
          recommend_reasons_json TEXT,
          last_count_at TEXT,
          historical_variance_rate REAL,
          movement_frequency REAL,
          aging_days REAL,
          inventory_value REAL,
          exception_codes_json TEXT,
          estimated_minutes REAL,
          FOREIGN KEY (plan_id) REFERENCES cycle_count_plans(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          UNIQUE (plan_id, product_id, location_id, batch_no)
        );

        CREATE INDEX ix_cc_plan_items_plan ON cycle_count_plan_items(plan_id, risk_score DESC);
        CREATE INDEX ix_cc_plan_items_loc ON cycle_count_plan_items(location_id);

        CREATE TABLE cycle_count_task_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE cycle_count_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_no TEXT NOT NULL UNIQUE,
          plan_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          stocktake_order_id INTEGER,
          count_type TEXT NOT NULL
            CHECK (count_type IN (
              'FULL','CYCLE','SPOT','BLIND','RECOUNT','QUICK','DETAILED','EXCEPTION_DRIVEN'
            )),
          is_blind INTEGER NOT NULL DEFAULT 1 CHECK (is_blind IN (0, 1)),
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending','assigned','in_progress','pending_review','recount_required',
              'pending_approval','adjustment_pending','completed','cancelled','conflict'
            )),
          zone TEXT,
          aisle TEXT,
          priority INTEGER NOT NULL DEFAULT 50,
          estimated_minutes REAL,
          item_count INTEGER NOT NULL DEFAULT 0,
          location_count INTEGER NOT NULL DEFAULT 0,
          due_at TEXT,
          started_at TEXT,
          completed_at TEXT,
          parent_task_id INTEGER,
          client_event_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (plan_id) REFERENCES cycle_count_plans(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (stocktake_order_id) REFERENCES stocktake_orders(id),
          FOREIGN KEY (parent_task_id) REFERENCES cycle_count_tasks(id)
        );

        CREATE INDEX ix_cc_tasks_plan ON cycle_count_tasks(plan_id, status);
        CREATE INDEX ix_cc_tasks_wh ON cycle_count_tasks(warehouse_id, status);
        CREATE INDEX ix_cc_tasks_stocktake ON cycle_count_tasks(stocktake_order_id);
        CREATE UNIQUE INDEX ux_cc_tasks_client
          ON cycle_count_tasks(client_event_id)
          WHERE client_event_id IS NOT NULL;

        CREATE TABLE cycle_count_task_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          plan_item_id INTEGER,
          stocktake_item_id INTEGER,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending','counted','pending_review','recount_required',
              'pending_approval','approved','rejected','adjusted','conflict'
            )),
          first_counted_quantity INTEGER,
          first_counted_by TEXT,
          first_counted_at TEXT,
          recount_quantity INTEGER,
          recount_by TEXT,
          recount_at TEXT,
          approved_quantity INTEGER,
          snapshot_quantity_at_review INTEGER,
          difference_quantity INTEGER,
          risk_score REAL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES cycle_count_tasks(id) ON DELETE CASCADE,
          FOREIGN KEY (plan_item_id) REFERENCES cycle_count_plan_items(id),
          FOREIGN KEY (stocktake_item_id) REFERENCES stocktake_items(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          UNIQUE (task_id, product_id, location_id, batch_no)
        );

        CREATE INDEX ix_cc_task_items_task ON cycle_count_task_items(task_id, status);
        CREATE INDEX ix_cc_task_items_stocktake ON cycle_count_task_items(stocktake_item_id);

        CREATE TABLE cycle_count_assignments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          operator_id TEXT NOT NULL,
          device_id TEXT,
          assigned_by TEXT,
          assigned_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'assigned'
            CHECK (status IN ('assigned','accepted','released','completed')),
          FOREIGN KEY (task_id) REFERENCES cycle_count_tasks(id) ON DELETE CASCADE
        );

        CREATE INDEX ix_cc_assign_task ON cycle_count_assignments(task_id, status);
        CREATE INDEX ix_cc_assign_op ON cycle_count_assignments(operator_id, status);

        CREATE TABLE cycle_count_reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          task_item_id INTEGER NOT NULL,
          stocktake_item_id INTEGER,
          status TEXT NOT NULL DEFAULT 'pending_review'
            CHECK (status IN (
              'pending_review','recount_required','approved','rejected',
              'adjustment_pending','adjusted','conflict'
            )),
          first_count INTEGER,
          recount_count INTEGER,
          snapshot_quantity INTEGER,
          difference_quantity INTEGER,
          approval_required INTEGER NOT NULL DEFAULT 0 CHECK (approval_required IN (0, 1)),
          approval_reasons_json TEXT,
          reviewed_by TEXT,
          reviewed_at TEXT,
          remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES cycle_count_tasks(id),
          FOREIGN KEY (task_item_id) REFERENCES cycle_count_task_items(id),
          FOREIGN KEY (stocktake_item_id) REFERENCES stocktake_items(id)
        );

        CREATE INDEX ix_cc_reviews_task ON cycle_count_reviews(task_id, status);

        CREATE TABLE cycle_count_approvals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          review_id INTEGER NOT NULL,
          task_item_id INTEGER NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('approve','reject')),
          approved_quantity INTEGER,
          approver_id TEXT NOT NULL,
          reason TEXT,
          client_event_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (review_id) REFERENCES cycle_count_reviews(id),
          FOREIGN KEY (task_item_id) REFERENCES cycle_count_task_items(id)
        );

        CREATE UNIQUE INDEX ux_cc_approvals_client
          ON cycle_count_approvals(client_event_id)
          WHERE client_event_id IS NOT NULL;
        CREATE INDEX ix_cc_approvals_item ON cycle_count_approvals(task_item_id);

        CREATE TABLE cycle_count_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_type TEXT NOT NULL,
          plan_id INTEGER,
          task_id INTEGER,
          task_item_id INTEGER,
          operator_id TEXT,
          device_id TEXT,
          client_event_id TEXT,
          occurred_at TEXT NOT NULL,
          payload_json TEXT,
          created_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX ux_cc_events_client
          ON cycle_count_events(client_event_id)
          WHERE client_event_id IS NOT NULL;
        CREATE INDEX ix_cc_events_task ON cycle_count_events(task_id, event_type, created_at DESC);
        CREATE INDEX ix_cc_events_plan ON cycle_count_events(plan_id, created_at DESC);

        CREATE TABLE cycle_count_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'warning'
            CHECK (severity IN ('info','warning','error','critical')),
          plan_id INTEGER,
          task_id INTEGER,
          task_item_id INTEGER,
          message TEXT,
          operator_id TEXT,
          device_id TEXT,
          audit_anomaly INTEGER NOT NULL DEFAULT 0 CHECK (audit_anomaly IN (0, 1)),
          payload_json TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX ix_cc_exceptions_code ON cycle_count_exceptions(code, created_at DESC);
        CREATE INDEX ix_cc_exceptions_task ON cycle_count_exceptions(task_id);

        CREATE TABLE cycle_count_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          plan_id INTEGER,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          item_accuracy_rate REAL,
          quantity_accuracy_rate REAL,
          location_accuracy_rate REAL,
          first_count_accuracy REAL,
          recount_rate REAL,
          adjustment_rate REAL,
          conflict_rate REAL,
          completed_item_count INTEGER NOT NULL DEFAULT 0,
          variance_item_count INTEGER NOT NULL DEFAULT 0,
          recount_item_count INTEGER NOT NULL DEFAULT 0,
          adjusted_item_count INTEGER NOT NULL DEFAULT 0,
          conflict_item_count INTEGER NOT NULL DEFAULT 0,
          gain_quantity INTEGER NOT NULL DEFAULT 0,
          loss_quantity INTEGER NOT NULL DEFAULT 0,
          computed_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (plan_id) REFERENCES cycle_count_plans(id)
        );

        CREATE INDEX ix_cc_metrics_wh ON cycle_count_metrics(warehouse_id, computed_at DESC);

        CREATE TABLE cycle_count_checkpoints (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          plan_id INTEGER,
          task_id INTEGER,
          checkpoint_type TEXT NOT NULL,
          status TEXT NOT NULL,
          detail_json TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX ix_cc_checkpoints_plan ON cycle_count_checkpoints(plan_id, created_at DESC);

        -- Performance aids for risk scoring / last-count lookups
        CREATE INDEX IF NOT EXISTS ix_stocktake_items_loc_completed
          ON stocktake_items(location_id, product_id, counted_at DESC);
        CREATE INDEX IF NOT EXISTS ix_stocktake_items_diff
          ON stocktake_items(location_id, difference_quantity)
          WHERE difference_quantity IS NOT NULL;
      `);
    },
  },
];
