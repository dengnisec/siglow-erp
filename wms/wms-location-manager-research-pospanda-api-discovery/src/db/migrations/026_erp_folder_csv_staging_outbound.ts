import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.0: Folder CSV ERP sales-order execution foundation.
 * Staging outbound (not formal outbound), source config, ingest file audit.
 * Does not seed business data. Does not touch inventory.
 */
export const migrations: Migration[] = [
  {
    id: "026_erp_folder_csv_staging_outbound",
    up(db) {
      db.exec(`
        -- Non-sensitive adapter config on integration_sources
        ALTER TABLE integration_sources ADD COLUMN adapter_code TEXT;
        ALTER TABLE integration_sources ADD COLUMN config_json TEXT;

        CREATE TABLE IF NOT EXISTS staging_outbound_order_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS staging_outbound_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_no TEXT NOT NULL UNIQUE,
          source_id INTEGER NOT NULL,
          external_order_id TEXT NOT NULL,
          external_order_no TEXT NOT NULL,
          external_revision TEXT,
          external_status TEXT,
          status TEXT NOT NULL,
          order_date TEXT,
          required_ship_date TEXT,
          warehouse_id INTEGER,
          warehouse_match_source TEXT,
          customer_code TEXT,
          customer_name TEXT,
          shipping_name TEXT,
          shipping_address_1 TEXT,
          shipping_address_2 TEXT,
          shipping_city TEXT,
          shipping_postcode TEXT,
          shipping_province TEXT,
          shipping_country TEXT,
          shipping_phone TEXT,
          shipping_email TEXT,
          notes TEXT,
          payload_hash TEXT NOT NULL,
          first_import_job_id INTEGER,
          last_import_job_id INTEGER,
          first_imported_at TEXT NOT NULL,
          last_imported_at TEXT NOT NULL,
          reviewed_by TEXT,
          reviewed_at TEXT,
          review_reason TEXT,
          internal_remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (status IN (
            'imported','validating','needs_review','ready',
            'conflict','cancelled','rejected','promoted'
          )),
          CHECK (
            warehouse_match_source IS NULL
            OR warehouse_match_source IN ('explicit','source_default','manual_review')
          ),
          FOREIGN KEY (source_id) REFERENCES integration_sources(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (first_import_job_id) REFERENCES integration_jobs(id),
          FOREIGN KEY (last_import_job_id) REFERENCES integration_jobs(id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_staging_outbound_source_ext
          ON staging_outbound_orders(source_id, external_order_id);
        CREATE INDEX IF NOT EXISTS ix_staging_outbound_ext_no
          ON staging_outbound_orders(external_order_no);
        CREATE INDEX IF NOT EXISTS ix_staging_outbound_status
          ON staging_outbound_orders(status, last_imported_at DESC);
        CREATE INDEX IF NOT EXISTS ix_staging_outbound_created
          ON staging_outbound_orders(created_at DESC, id DESC);

        CREATE TABLE IF NOT EXISTS staging_outbound_order_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staging_order_id INTEGER NOT NULL,
          external_line_id TEXT NOT NULL,
          line_no INTEGER NOT NULL,
          product_id INTEGER,
          product_reference_snapshot TEXT,
          barcode_snapshot TEXT,
          description_snapshot TEXT,
          ordered_quantity INTEGER NOT NULL,
          unit_of_measure TEXT,
          match_status TEXT NOT NULL,
          line_status TEXT NOT NULL DEFAULT 'active',
          review_reason TEXT,
          payload_hash TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (ordered_quantity > 0),
          CHECK (match_status IN (
            'matched','product_not_found','reference_barcode_conflict',
            'product_archived','duplicate_barcode','duplicate_reference',
            'manual_matched','pending'
          )),
          CHECK (line_status IN ('active','cancelled')),
          FOREIGN KEY (staging_order_id) REFERENCES staging_outbound_orders(id),
          FOREIGN KEY (product_id) REFERENCES products(id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_staging_outbound_line_ext
          ON staging_outbound_order_lines(staging_order_id, external_line_id);
        CREATE INDEX IF NOT EXISTS ix_staging_outbound_lines_order
          ON staging_outbound_order_lines(staging_order_id, line_no);

        CREATE TABLE IF NOT EXISTS integration_ingest_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_id INTEGER NOT NULL,
          original_filename TEXT NOT NULL,
          file_hash TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          schema_version TEXT,
          row_count INTEGER,
          status TEXT NOT NULL,
          discovered_at TEXT NOT NULL,
          processing_started_at TEXT,
          completed_at TEXT,
          archived_rel_path TEXT,
          result_rel_path TEXT,
          integration_job_id INTEGER,
          error_summary TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (status IN (
            'discovered','processing','processed','failed',
            'duplicate','conflict','abandoned'
          )),
          FOREIGN KEY (source_id) REFERENCES integration_sources(id),
          FOREIGN KEY (integration_job_id) REFERENCES integration_jobs(id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_ingest_files_source_hash
          ON integration_ingest_files(source_id, file_hash);
        CREATE INDEX IF NOT EXISTS ix_ingest_files_status
          ON integration_ingest_files(status, discovered_at DESC);
        CREATE INDEX IF NOT EXISTS ix_ingest_files_job
          ON integration_ingest_files(integration_job_id);
      `);
    },
  },
];
