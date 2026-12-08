import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.1: ABC classification & inventory turnover analysis.
 * Append-only. Read-only vs inventory on_hand / revision / reservations.
 */
export const migrations: Migration[] = [
  {
    id: "035_abc_turnover_core",
    up(db) {
      db.exec(`
        CREATE TABLE abc_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE abc_classification_version_sequences (
          warehouse_id INTEGER NOT NULL,
          last_seq INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (warehouse_id)
        );

        ----------------------------------------------------------------
        -- Policies (per warehouse)
        ----------------------------------------------------------------
        CREATE TABLE abc_policies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          policy_code TEXT NOT NULL,
          analysis_period_days INTEGER NOT NULL DEFAULT 365 CHECK (analysis_period_days > 0),
          comparison_period_days INTEGER,
          classification_method TEXT NOT NULL DEFAULT 'OUTBOUND_QUANTITY'
            CHECK (classification_method IN (
              'OUTBOUND_QUANTITY',
              'OUTBOUND_FREQUENCY',
              'OUTBOUND_VALUE',
              'CURRENT_STOCK_VALUE',
              'COMPOSITE_SCORE'
            )),
          metric_weight_quantity REAL NOT NULL DEFAULT 0.4,
          metric_weight_frequency REAL NOT NULL DEFAULT 0.4,
          metric_weight_value REAL NOT NULL DEFAULT 0.2,
          metric_weight_margin REAL NOT NULL DEFAULT 0,
          a_threshold_percent REAL NOT NULL DEFAULT 80 CHECK (a_threshold_percent > 0 AND a_threshold_percent < 100),
          b_threshold_percent REAL NOT NULL DEFAULT 95 CHECK (b_threshold_percent > 0 AND b_threshold_percent <= 100),
          xyz_x_max_cv REAL NOT NULL DEFAULT 0.5,
          xyz_y_max_cv REAL NOT NULL DEFAULT 1.0,
          minimum_history_days INTEGER NOT NULL DEFAULT 14,
          minimum_transaction_count INTEGER NOT NULL DEFAULT 1,
          include_returns INTEGER NOT NULL DEFAULT 0 CHECK (include_returns IN (0, 1)),
          include_reversals INTEGER NOT NULL DEFAULT 0 CHECK (include_reversals IN (0, 1)),
          include_adjustments INTEGER NOT NULL DEFAULT 0 CHECK (include_adjustments IN (0, 1)),
          exclude_cancelled INTEGER NOT NULL DEFAULT 1 CHECK (exclude_cancelled IN (0, 1)),
          high_dos_days INTEGER NOT NULL DEFAULT 180,
          low_dos_days INTEGER NOT NULL DEFAULT 14,
          low_movement_outbound_days INTEGER NOT NULL DEFAULT 90,
          timezone TEXT NOT NULL DEFAULT 'Europe/Rome',
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          UNIQUE (warehouse_id, policy_code),
          CHECK (b_threshold_percent > a_threshold_percent),
          CHECK (xyz_y_max_cv >= xyz_x_max_cv)
        );

        CREATE INDEX ix_abc_policies_warehouse_active
          ON abc_policies(warehouse_id, active);

        ----------------------------------------------------------------
        -- Calculation runs
        ----------------------------------------------------------------
        CREATE TABLE abc_calculation_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          policy_id INTEGER NOT NULL,
          mode TEXT NOT NULL CHECK (mode IN ('dry-run', 'preview', 'commit')),
          status TEXT NOT NULL
            CHECK (status IN (
              'draft', 'preview', 'running', 'completed',
              'completed_with_warning', 'failed', 'cancelled'
            )),
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          classification_method TEXT NOT NULL,
          a_threshold_percent REAL NOT NULL,
          b_threshold_percent REAL NOT NULL,
          payload_hash TEXT,
          product_count INTEGER NOT NULL DEFAULT 0,
          classified_count INTEGER NOT NULL DEFAULT 0,
          unclassified_count INTEGER NOT NULL DEFAULT 0,
          warning_count INTEGER NOT NULL DEFAULT 0,
          data_quality TEXT NOT NULL DEFAULT 'UNKNOWN'
            CHECK (data_quality IN ('HIGH', 'MEDIUM', 'LOW', 'UNKNOWN')),
          source_coverage REAL,
          average_inventory_method TEXT NOT NULL DEFAULT 'opening_closing_estimated'
            CHECK (average_inventory_method IN (
              'opening_closing_estimated',
              'daily_snapshot',
              'current_only_estimated'
            )),
          preview_json TEXT,
          error_message TEXT,
          classification_version INTEGER,
          started_by TEXT,
          started_at TEXT,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (policy_id) REFERENCES abc_policies(id)
        );

        CREATE INDEX ix_abc_runs_warehouse_status
          ON abc_calculation_runs(warehouse_id, status, created_at DESC);
        CREATE UNIQUE INDEX ux_abc_runs_commit_hash
          ON abc_calculation_runs(warehouse_id, policy_id, payload_hash)
          WHERE mode = 'commit' AND status IN ('completed', 'completed_with_warning')
            AND payload_hash IS NOT NULL;

        ----------------------------------------------------------------
        -- Per-run product metrics (preview + committed)
        ----------------------------------------------------------------
        CREATE TABLE abc_product_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          current_on_hand INTEGER NOT NULL DEFAULT 0,
          available_quantity INTEGER NOT NULL DEFAULT 0,
          reserved_quantity INTEGER NOT NULL DEFAULT 0,
          outbound_quantity_period REAL NOT NULL DEFAULT 0,
          outbound_order_count INTEGER NOT NULL DEFAULT 0,
          outbound_shipment_count INTEGER NOT NULL DEFAULT 0,
          outbound_active_days INTEGER NOT NULL DEFAULT 0,
          average_daily_outbound REAL,
          average_weekly_outbound REAL,
          average_monthly_outbound REAL,
          last_outbound_at TEXT,
          last_inbound_at TEXT,
          days_since_last_outbound INTEGER,
          days_since_last_movement INTEGER,
          movement_transaction_count INTEGER NOT NULL DEFAULT 0,
          return_quantity REAL NOT NULL DEFAULT 0,
          reversal_quantity REAL NOT NULL DEFAULT 0,
          net_outbound_quantity REAL NOT NULL DEFAULT 0,
          inventory_age_weighted_average REAL,
          oldest_stock_age_days INTEGER,
          youngest_stock_age_days INTEGER,
          unit_cost REAL,
          current_stock_value REAL,
          average_inventory_quantity REAL,
          average_inventory_value REAL,
          cost_of_goods_moved REAL,
          average_inventory_estimated INTEGER NOT NULL DEFAULT 1 CHECK (average_inventory_estimated IN (0, 1)),
          inventory_turnover REAL,
          days_inventory_outstanding REAL,
          days_of_supply_available REAL,
          days_of_supply_total REAL,
          days_of_supply_status TEXT
            CHECK (days_of_supply_status IN (
              'OK', 'NO_DEMAND', 'ZERO_STOCK', 'INFINITE', NULL
            )),
          turnover_status TEXT
            CHECK (turnover_status IN (
              'OK', 'NO_TURNOVER', 'ESTIMATED', 'UNAVAILABLE', NULL
            )),
          metric_score REAL,
          cumulative_contribution_percent REAL,
          data_quality TEXT NOT NULL DEFAULT 'UNKNOWN'
            CHECK (data_quality IN ('HIGH', 'MEDIUM', 'LOW', 'UNKNOWN')),
          source_coverage REAL,
          lifecycle_flag TEXT NOT NULL DEFAULT 'ACTIVE'
            CHECK (lifecycle_flag IN (
              'NEW', 'ACTIVE', 'SLOW', 'DORMANT', 'DISCONTINUED', 'NO_HISTORY'
            )),
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES abc_calculation_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          UNIQUE (run_id, product_id)
        );

        CREATE INDEX ix_abc_metrics_run ON abc_product_metrics(run_id);
        CREATE INDEX ix_abc_metrics_product ON abc_product_metrics(product_id, warehouse_id);

        ----------------------------------------------------------------
        -- Classification results (versioned; committed runs only for "current")
        ----------------------------------------------------------------
        CREATE TABLE abc_classification_results (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          classification_version INTEGER NOT NULL,
          abc_class TEXT NOT NULL
            CHECK (abc_class IN ('A', 'B', 'C', 'UNCLASSIFIED')),
          xyz_class TEXT NOT NULL
            CHECK (xyz_class IN ('X', 'Y', 'Z', 'UNCLASSIFIED')),
          abc_xyz TEXT NOT NULL,
          lifecycle_flag TEXT NOT NULL,
          metric_score REAL,
          cumulative_contribution_percent REAL,
          previous_abc_class TEXT,
          change_reason TEXT,
          data_quality TEXT NOT NULL,
          valid_from TEXT NOT NULL,
          valid_to TEXT,
          calculated_at TEXT NOT NULL,
          is_current INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0, 1)),
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES abc_calculation_runs(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (product_id) REFERENCES products(id)
        );

        CREATE INDEX ix_abc_class_current
          ON abc_classification_results(warehouse_id, is_current, abc_class);
        CREATE INDEX ix_abc_class_product
          ON abc_classification_results(product_id, warehouse_id, calculated_at DESC);
        CREATE UNIQUE INDEX ux_abc_class_current_product
          ON abc_classification_results(warehouse_id, product_id)
          WHERE is_current = 1;

        ----------------------------------------------------------------
        -- Demand variability (weekly buckets for XYZ)
        ----------------------------------------------------------------
        CREATE TABLE demand_variability_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          bucket_grain TEXT NOT NULL CHECK (bucket_grain IN ('daily', 'weekly', 'monthly')),
          bucket_count INTEGER NOT NULL DEFAULT 0,
          mean_demand REAL,
          stddev_demand REAL,
          cv REAL,
          xyz_class TEXT NOT NULL
            CHECK (xyz_class IN ('X', 'Y', 'Z', 'UNCLASSIFIED')),
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES abc_calculation_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          UNIQUE (run_id, product_id, bucket_grain)
        );

        ----------------------------------------------------------------
        -- Turnover warehouse-level snapshot
        ----------------------------------------------------------------
        CREATE TABLE turnover_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          sku_with_stock INTEGER NOT NULL DEFAULT 0,
          sku_with_outbound INTEGER NOT NULL DEFAULT 0,
          sell_through_sku_rate REAL,
          sell_through_qty_rate REAL,
          avg_inventory_turnover REAL,
          avg_days_inventory_outstanding REAL,
          no_turnover_sku_count INTEGER NOT NULL DEFAULT 0,
          average_inventory_method TEXT NOT NULL,
          data_quality TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES abc_calculation_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        ----------------------------------------------------------------
        -- Structure alerts & recommendations (analysis, not stock anomalies)
        ----------------------------------------------------------------
        CREATE TABLE inventory_structure_alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          product_id INTEGER,
          alert_code TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
          recommendation_code TEXT,
          suggested_action TEXT,
          reason TEXT NOT NULL,
          metric_snapshot_json TEXT,
          generated_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES abc_calculation_runs(id) ON DELETE CASCADE,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (product_id) REFERENCES products(id)
        );

        CREATE INDEX ix_abc_alerts_run ON inventory_structure_alerts(run_id, alert_code);
        CREATE UNIQUE INDEX ux_abc_alerts_run_code_product
          ON inventory_structure_alerts(run_id, alert_code, IFNULL(product_id, -1));
      `);
    },
  },
];
