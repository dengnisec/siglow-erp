import type { Migration } from "./001_warehouses_locations.js";

function tryExec(db: { exec: (sql: string) => void }, sql: string): void {
  try {
    db.exec(sql);
  } catch {
    // Column/table already exists on re-entry.
  }
}

/**
 * Immutable expected-line snapshots for QuickCount jobs + minor/scale on uploads.
 * Inventory (product_locations.quantity) remains INTEGER; count payloads use minor+scale.
 */
export const migrations: Migration[] = [
  {
    id: "020_mobile_expected_snapshots",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS mobile_count_expected_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id INTEGER NOT NULL,
          assignment_id INTEGER,
          expected_lines_revision INTEGER NOT NULL DEFAULT 1,
          expected_lines_checksum TEXT NOT NULL,
          snapshot_at TEXT NOT NULL,
          snapshot_inventory_revision INTEGER,
          comparison_mode TEXT NOT NULL DEFAULT 'EXPECTED_COMPARISON',
          line_count INTEGER NOT NULL DEFAULT 0,
          created_by TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (job_id) REFERENCES mobile_count_jobs(id) ON DELETE CASCADE,
          FOREIGN KEY (assignment_id) REFERENCES mobile_count_job_assignments(id) ON DELETE CASCADE
        );
      `);
      tryExec(
        db,
        `CREATE INDEX IF NOT EXISTS ix_mobile_expected_snap_job
          ON mobile_count_expected_snapshots(job_id)`,
      );
      tryExec(
        db,
        `CREATE INDEX IF NOT EXISTS ix_mobile_expected_snap_asg
          ON mobile_count_expected_snapshots(assignment_id)`,
      );

      db.exec(`
        CREATE TABLE IF NOT EXISTS mobile_count_expected_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          snapshot_id INTEGER NOT NULL,
          task_line_id TEXT NOT NULL,
          product_id TEXT,
          product_code TEXT,
          product_name TEXT,
          barcode TEXT NOT NULL,
          location_id INTEGER,
          location_code TEXT,
          expected_quantity_minor INTEGER NOT NULL,
          decimal_scale INTEGER NOT NULL DEFAULT 0,
          unit TEXT NOT NULL DEFAULT 'EA',
          snapshot_inventory_revision INTEGER,
          source_inventory_quantity INTEGER,
          line_revision INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY (snapshot_id) REFERENCES mobile_count_expected_snapshots(id) ON DELETE CASCADE
        );
      `);
      tryExec(
        db,
        `CREATE INDEX IF NOT EXISTS ix_mobile_expected_lines_snap
          ON mobile_count_expected_lines(snapshot_id)`,
      );
      tryExec(
        db,
        `CREATE INDEX IF NOT EXISTS ix_mobile_expected_lines_bc
          ON mobile_count_expected_lines(snapshot_id, barcode)`,
      );

      tryExec(
        db,
        `ALTER TABLE mobile_count_jobs ADD COLUMN expected_lines_revision INTEGER`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_jobs ADD COLUMN expected_lines_checksum TEXT`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_jobs ADD COLUMN expected_snapshot_at TEXT`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_jobs ADD COLUMN snapshot_inventory_revision INTEGER`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_jobs ADD COLUMN comparison_mode TEXT DEFAULT 'EXPECTED_COMPARISON'`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_jobs ADD COLUMN legacy_no_snapshot INTEGER NOT NULL DEFAULT 0`,
      );

      tryExec(
        db,
        `ALTER TABLE mobile_count_upload_items ADD COLUMN quantity_minor INTEGER`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_upload_items ADD COLUMN decimal_scale INTEGER NOT NULL DEFAULT 0`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_upload_transactions ADD COLUMN quantity_minor INTEGER`,
      );
      tryExec(
        db,
        `ALTER TABLE mobile_count_upload_transactions ADD COLUMN decimal_scale INTEGER NOT NULL DEFAULT 0`,
      );

      tryExec(
        db,
        `UPDATE mobile_count_upload_items
         SET quantity_minor = quantity
         WHERE quantity_minor IS NULL`,
      );
      tryExec(
        db,
        `UPDATE mobile_count_upload_transactions
         SET quantity_minor = quantity_delta
         WHERE quantity_minor IS NULL`,
      );
    },
  },
];
