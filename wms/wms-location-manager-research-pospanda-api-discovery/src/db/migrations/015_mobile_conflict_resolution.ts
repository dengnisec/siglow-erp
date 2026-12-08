import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.5: mobile count conflict records + resolution audit.
 */
export const migrations: Migration[] = [
  {
    id: "015_mobile_conflict_resolution",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS mobile_count_conflicts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id INTEGER NOT NULL,
          conflict_type TEXT NOT NULL,
          status TEXT NOT NULL,
          assignment_ids_json TEXT NOT NULL,
          upload_ids_json TEXT NOT NULL,
          summary_json TEXT,
          created_at TEXT NOT NULL,
          resolved_at TEXT,
          resolved_by TEXT,
          resolution_type TEXT,
          resolution_note TEXT,
          before_summary_json TEXT,
          after_summary_json TEXT,
          FOREIGN KEY (job_id) REFERENCES mobile_count_jobs(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_mobile_conflicts_job
          ON mobile_count_conflicts(job_id);
        CREATE INDEX IF NOT EXISTS ix_mobile_conflicts_status
          ON mobile_count_conflicts(job_id, status);

        CREATE TABLE IF NOT EXISTS mobile_count_conflict_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          conflict_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          resolution_type TEXT,
          selected_upload_ids_json TEXT,
          excluded_upload_ids_json TEXT,
          operator TEXT,
          note TEXT,
          before_summary_json TEXT,
          after_summary_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (conflict_id) REFERENCES mobile_count_conflicts(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_mobile_conflict_audit_conflict
          ON mobile_count_conflict_audit(conflict_id);
      `);
    },
  },
];
