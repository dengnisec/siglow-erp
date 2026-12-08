import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.5: assignment claim tokens, lease fields, and claim audit log.
 * Relies on existing catalog_tombstones (no catalog_change_log).
 */
export const migrations: Migration[] = [
  {
    id: "014_mobile_assignment_claim",
    up(db) {
      const cols = db
        .prepare(`PRAGMA table_info(mobile_count_job_assignments)`)
        .all() as Array<{ name: string }>;
      const names = new Set(cols.map((c) => c.name));

      const add = (name: string, ddl: string) => {
        if (!names.has(name)) {
          db.exec(
            `ALTER TABLE mobile_count_job_assignments ADD COLUMN ${ddl}`,
          );
          names.add(name);
        }
      };

      add("claim_token", "claim_token TEXT");
      add("claim_token_expires_at", "claim_token_expires_at TEXT");
      add(
        "claim_token_one_time",
        "claim_token_one_time INTEGER NOT NULL DEFAULT 1",
      );
      add("claim_token_revoked_at", "claim_token_revoked_at TEXT");
      add("claimed_device_id", "claimed_device_id TEXT");
      add("claimed_operator", "claimed_operator TEXT");
      add("claimed_at", "claimed_at TEXT");
      add("claim_id", "claim_id TEXT");
      add("lease_expires_at", "lease_expires_at TEXT");
      add("last_sync_at", "last_sync_at TEXT");
      add("release_note", "release_note TEXT");
      add("released_at", "released_at TEXT");
      add("released_by", "released_by TEXT");

      db.exec(`
        CREATE TABLE IF NOT EXISTS mobile_assignment_claim_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          assignment_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          operator TEXT,
          device_id TEXT,
          note TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (assignment_id) REFERENCES mobile_count_job_assignments(id)
        );
        CREATE INDEX IF NOT EXISTS ix_mobile_claim_audit_assignment
          ON mobile_assignment_claim_audit(assignment_id);
      `);
    },
  },
];
