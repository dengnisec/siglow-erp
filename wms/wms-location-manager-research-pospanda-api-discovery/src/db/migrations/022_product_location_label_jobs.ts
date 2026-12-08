import type { Migration } from "./001_warehouses_locations.js";

/** Stage 17: batch product-location label print job history (summary only). */
export const migrations: Migration[] = [
  {
    id: "022_product_location_label_jobs",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS label_print_job_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS label_print_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_no TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          template_id TEXT NOT NULL,
          output_mode TEXT NOT NULL,
          selection_count INTEGER NOT NULL,
          label_count INTEGER NOT NULL,
          result TEXT NOT NULL,
          created_by TEXT,
          remark TEXT,
          CHECK (output_mode IN ('single_label', 'a4_sheet')),
          CHECK (result IN ('exported', 'printed', 'cancelled', 'failed')),
          CHECK (selection_count >= 0),
          CHECK (label_count >= 0)
        );

        CREATE INDEX IF NOT EXISTS ix_label_print_jobs_created
          ON label_print_jobs(created_at DESC);
      `);
    },
  },
];
