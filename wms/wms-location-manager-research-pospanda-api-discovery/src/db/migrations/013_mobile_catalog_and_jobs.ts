import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.4: catalog sync metadata/tombstones + multi-PDA jobs.
 */
export const migrations: Migration[] = [
  {
    id: "013_mobile_catalog_and_jobs",
    up(db) {
      const productCols = db
        .prepare(`PRAGMA table_info(products)`)
        .all() as Array<{ name: string }>;
      const productNames = new Set(productCols.map((c) => c.name));
      if (!productNames.has("is_active")) {
        db.exec(
          `ALTER TABLE products ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`,
        );
      }
      if (!productNames.has("archived_at")) {
        db.exec(`ALTER TABLE products ADD COLUMN archived_at TEXT`);
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS catalog_tombstones (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          deleted_at TEXT NOT NULL,
          UNIQUE (entity_type, entity_id)
        );
        CREATE INDEX IF NOT EXISTS ix_catalog_tombstones_deleted
          ON catalog_tombstones(deleted_at);

        CREATE TABLE IF NOT EXISTS catalog_sync_meta (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS mobile_count_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_uuid TEXT NOT NULL UNIQUE,
          job_name TEXT NOT NULL,
          warehouse_id INTEGER NOT NULL,
          scope_note TEXT,
          status TEXT NOT NULL,
          allow_multi_device INTEGER NOT NULL DEFAULT 0,
          starts_at TEXT,
          due_at TEXT,
          stocktake_order_id INTEGER,
          schema_version INTEGER NOT NULL DEFAULT 1,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (stocktake_order_id) REFERENCES stocktake_orders(id)
        );

        CREATE TABLE IF NOT EXISTS mobile_count_job_assignments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          assignment_uuid TEXT NOT NULL UNIQUE,
          job_id INTEGER NOT NULL,
          zone_name TEXT NOT NULL,
          location_from TEXT,
          location_to TEXT,
          assigned_device_id TEXT,
          assigned_operator TEXT,
          status TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          overlap_group TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (job_id) REFERENCES mobile_count_jobs(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_mobile_job_assignments_job
          ON mobile_count_job_assignments(job_id);
        CREATE INDEX IF NOT EXISTS ix_mobile_job_assignments_device
          ON mobile_count_job_assignments(assigned_device_id);

        CREATE TABLE IF NOT EXISTS mobile_count_job_uploads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id INTEGER NOT NULL,
          assignment_id INTEGER NOT NULL,
          upload_id INTEGER NOT NULL,
          device_id TEXT NOT NULL,
          assignment_revision INTEGER NOT NULL,
          conflict_status TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (job_id) REFERENCES mobile_count_jobs(id) ON DELETE CASCADE,
          FOREIGN KEY (assignment_id) REFERENCES mobile_count_job_assignments(id),
          FOREIGN KEY (upload_id) REFERENCES mobile_count_uploads(id) ON DELETE CASCADE,
          UNIQUE (assignment_id, upload_id)
        );
        CREATE INDEX IF NOT EXISTS ix_mobile_job_uploads_job
          ON mobile_count_job_uploads(job_id);
      `);

      // Extend uploads with optional job linkage (safe ADD COLUMN).
      const uploadCols = db
        .prepare(`PRAGMA table_info(mobile_count_uploads)`)
        .all() as Array<{ name: string }>;
      const uploadNames = new Set(uploadCols.map((c) => c.name));
      if (!uploadNames.has("job_id")) {
        db.exec(`ALTER TABLE mobile_count_uploads ADD COLUMN job_id INTEGER`);
      }
      if (!uploadNames.has("assignment_id")) {
        db.exec(
          `ALTER TABLE mobile_count_uploads ADD COLUMN assignment_id INTEGER`,
        );
      }
      if (!uploadNames.has("assignment_revision")) {
        db.exec(
          `ALTER TABLE mobile_count_uploads ADD COLUMN assignment_revision INTEGER`,
        );
      }
      if (!uploadNames.has("catalog_version")) {
        db.exec(
          `ALTER TABLE mobile_count_uploads ADD COLUMN catalog_version TEXT`,
        );
      }
    },
  },
];
