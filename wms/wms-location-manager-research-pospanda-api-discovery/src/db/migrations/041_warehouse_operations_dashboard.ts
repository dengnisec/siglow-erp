import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.7: Warehouse operations dashboard & inventory alerts.
 * Read-mostly: alert lifecycle / policies / snapshots / recommendations only.
 * Does NOT mutate on_hand, revision, Inventory Transaction, Reservation, Allocation,
 * Picking, Shipment, Aging, ABC results, Putaway/Replenishment/Cycle-count tasks.
 */
export const migrations: Migration[] = [
  {
    id: "041_warehouse_operations_dashboard",
    up(db) {
      db.exec(`
        CREATE TABLE operations_policy_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE operations_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE operations_alert_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE operations_snapshot_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE operations_alert_policies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          policy_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          policy_code TEXT NOT NULL,
          rule_code TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('critical','error','warning','info')),
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          threshold_json TEXT NOT NULL DEFAULT '{}',
          evaluation_period TEXT NOT NULL DEFAULT 'on_demand',
          cooldown_period_seconds INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_period_seconds >= 0),
          auto_close INTEGER NOT NULL DEFAULT 1 CHECK (auto_close IN (0, 1)),
          assignment_rule TEXT,
          snooze_max_hours INTEGER NOT NULL DEFAULT 168 CHECK (snooze_max_hours > 0),
          version INTEGER NOT NULL DEFAULT 1,
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          valid_from TEXT,
          valid_to TEXT,
          timezone TEXT NOT NULL DEFAULT 'Europe/Rome',
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE INDEX ix_ops_policies_wh ON operations_alert_policies(warehouse_id, is_active);
        CREATE INDEX ix_ops_policies_rule ON operations_alert_policies(warehouse_id, rule_code, is_active);

        CREATE TABLE operations_alert_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          mode TEXT NOT NULL CHECK (mode IN ('preview','commit')),
          status TEXT NOT NULL CHECK (status IN ('preview','committed','failed','duplicate')),
          policy_version_hash TEXT,
          input_hash TEXT NOT NULL,
          evaluation_period TEXT,
          snapshot_revision TEXT,
          created_count INTEGER NOT NULL DEFAULT 0,
          updated_count INTEGER NOT NULL DEFAULT 0,
          resolved_count INTEGER NOT NULL DEFAULT 0,
          obsolete_count INTEGER NOT NULL DEFAULT 0,
          recommendation_count INTEGER NOT NULL DEFAULT 0,
          client_event_id TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          committed_at TEXT,
          data_quality TEXT NOT NULL DEFAULT 'ok',
          summary_json TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE INDEX ix_ops_runs_wh ON operations_alert_runs(warehouse_id, created_at);
        CREATE UNIQUE INDEX ux_ops_runs_client ON operations_alert_runs(warehouse_id, client_event_id)
          WHERE client_event_id IS NOT NULL;

        CREATE TABLE operations_alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alert_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          rule_code TEXT NOT NULL,
          module TEXT NOT NULL,
          severity TEXT NOT NULL CHECK (severity IN ('critical','error','warning','info')),
          status TEXT NOT NULL CHECK (status IN (
            'open','acknowledged','in_progress','snoozed','resolved','closed','reopened','obsolete'
          )),
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          scope_key TEXT NOT NULL,
          dedupe_key TEXT NOT NULL,
          title TEXT NOT NULL,
          message TEXT,
          current_metric REAL,
          threshold_metric REAL,
          metric_unit TEXT,
          evidence_json TEXT NOT NULL DEFAULT '{}',
          policy_id INTEGER,
          policy_version INTEGER,
          first_seen_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          occurrence_count INTEGER NOT NULL DEFAULT 1,
          owner_id TEXT,
          due_at TEXT,
          priority INTEGER NOT NULL DEFAULT 50,
          snooze_until TEXT,
          resolved_at TEXT,
          closed_at TEXT,
          close_reason TEXT,
          notification_required INTEGER NOT NULL DEFAULT 0 CHECK (notification_required IN (0, 1)),
          last_run_id INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (policy_id) REFERENCES operations_alert_policies(id),
          FOREIGN KEY (last_run_id) REFERENCES operations_alert_runs(id)
        );
        CREATE UNIQUE INDEX ux_ops_alerts_dedupe_open ON operations_alerts(warehouse_id, dedupe_key)
          WHERE status IN ('open','acknowledged','in_progress','snoozed','reopened');
        CREATE INDEX ix_ops_alerts_wh_status ON operations_alerts(warehouse_id, status, severity);
        CREATE INDEX ix_ops_alerts_rule ON operations_alerts(warehouse_id, rule_code);
        CREATE INDEX ix_ops_alerts_last_seen ON operations_alerts(warehouse_id, last_seen_at, id);

        CREATE TABLE operations_alert_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alert_id INTEGER NOT NULL,
          run_id INTEGER,
          event_type TEXT NOT NULL,
          from_status TEXT,
          to_status TEXT,
          payload_json TEXT NOT NULL DEFAULT '{}',
          actor_id TEXT,
          client_event_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (alert_id) REFERENCES operations_alerts(id),
          FOREIGN KEY (run_id) REFERENCES operations_alert_runs(id)
        );
        CREATE INDEX ix_ops_alert_events_alert ON operations_alert_events(alert_id, created_at);
        CREATE UNIQUE INDEX ux_ops_alert_events_client ON operations_alert_events(alert_id, client_event_id)
          WHERE client_event_id IS NOT NULL;

        CREATE TABLE operations_alert_assignments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alert_id INTEGER NOT NULL,
          assignee_id TEXT NOT NULL,
          team_id TEXT,
          assigned_by TEXT,
          due_at TEXT,
          priority INTEGER,
          note TEXT,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          created_at TEXT NOT NULL,
          FOREIGN KEY (alert_id) REFERENCES operations_alerts(id)
        );
        CREATE INDEX ix_ops_assign_alert ON operations_alert_assignments(alert_id, active);

        CREATE TABLE operations_alert_snoozes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alert_id INTEGER NOT NULL,
          snooze_until TEXT NOT NULL,
          reason TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          released_at TEXT,
          FOREIGN KEY (alert_id) REFERENCES operations_alerts(id)
        );
        CREATE INDEX ix_ops_snooze_alert ON operations_alert_snoozes(alert_id, snooze_until);

        CREATE TABLE operations_metric_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          snapshot_no TEXT NOT NULL UNIQUE,
          warehouse_id INTEGER NOT NULL,
          period_type TEXT NOT NULL CHECK (period_type IN ('hourly','daily','weekly','monthly','custom')),
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          timezone TEXT NOT NULL DEFAULT 'Europe/Rome',
          input_hash TEXT NOT NULL,
          metrics_json TEXT NOT NULL,
          data_quality TEXT NOT NULL DEFAULT 'ok',
          generated_by TEXT,
          generated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE INDEX ix_ops_snap_wh_period ON operations_metric_snapshots(warehouse_id, period_type, period_start);
        CREATE UNIQUE INDEX ux_ops_snap_hash ON operations_metric_snapshots(warehouse_id, period_type, period_start, input_hash);

        CREATE TABLE operations_dashboard_configs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          config_code TEXT NOT NULL,
          name TEXT NOT NULL,
          layout_json TEXT NOT NULL DEFAULT '{}',
          is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE INDEX ix_ops_dash_wh ON operations_dashboard_configs(warehouse_id);

        CREATE TABLE operations_dashboard_widgets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          config_id INTEGER NOT NULL,
          widget_code TEXT NOT NULL,
          title TEXT NOT NULL,
          widget_type TEXT NOT NULL,
          position_json TEXT NOT NULL DEFAULT '{}',
          query_json TEXT NOT NULL DEFAULT '{}',
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          FOREIGN KEY (config_id) REFERENCES operations_dashboard_configs(id) ON DELETE CASCADE
        );
        CREATE INDEX ix_ops_widgets_config ON operations_dashboard_widgets(config_id);

        CREATE TABLE operations_recommendations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recommendation_code TEXT NOT NULL,
          alert_id INTEGER,
          warehouse_id INTEGER NOT NULL,
          entity_type TEXT,
          entity_id TEXT,
          reason TEXT NOT NULL,
          evidence_json TEXT NOT NULL DEFAULT '{}',
          suggested_action TEXT NOT NULL,
          target_module TEXT NOT NULL,
          target_navigation TEXT NOT NULL,
          run_id INTEGER,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','dismissed','obsolete')),
          generated_at TEXT NOT NULL,
          FOREIGN KEY (alert_id) REFERENCES operations_alerts(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (run_id) REFERENCES operations_alert_runs(id)
        );
        CREATE INDEX ix_ops_rec_wh ON operations_recommendations(warehouse_id, generated_at);
        CREATE INDEX ix_ops_rec_alert ON operations_recommendations(alert_id);

        CREATE TABLE operations_checkpoints (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          checkpoint_type TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE INDEX ix_ops_checkpoints_wh ON operations_checkpoints(warehouse_id, created_at);
      `);
    },
  },
];
