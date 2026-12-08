import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.7 perf support indexes for Alert Run Commit / Alert Page at 100k scale.
 * Does not change alert business rules.
 */
export const migrations: Migration[] = [
  {
    id: "042_operations_alert_dedupe_index",
    up(db) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS ix_ops_alerts_wh_dedupe
          ON operations_alerts(warehouse_id, dedupe_key, id);
        CREATE INDEX IF NOT EXISTS ix_ops_alerts_wh_open_last_seen
          ON operations_alerts(warehouse_id, last_seen_at DESC, id DESC)
          WHERE status IN ('open','acknowledged','in_progress','snoozed','reopened');
      `);
    },
  },
];
