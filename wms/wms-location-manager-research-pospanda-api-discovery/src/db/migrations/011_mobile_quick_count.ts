import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.3: Mobile QuickCount LAN upload into Stage 16.2 quick count.
 */
export const migrations: Migration[] = [
  {
    id: "011_mobile_quick_count",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS product_barcodes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL,
          barcode TEXT NOT NULL,
          label TEXT,
          created_at TEXT NOT NULL,
          created_by TEXT,
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
          UNIQUE (barcode)
        );

        CREATE INDEX IF NOT EXISTS ix_product_barcodes_product
          ON product_barcodes(product_id);

        CREATE TABLE IF NOT EXISTS mobile_count_uploads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          upload_uuid TEXT NOT NULL UNIQUE,
          idempotency_key TEXT NOT NULL UNIQUE,
          device_id TEXT NOT NULL,
          mobile_session_id TEXT,
          mobile_session_code TEXT NOT NULL,
          mobile_session_name TEXT,
          mobile_revision INTEGER NOT NULL DEFAULT 1,
          payload_hash TEXT NOT NULL,
          operator_name TEXT,
          app_version TEXT,
          stocktake_order_id INTEGER,
          status TEXT NOT NULL,
          received_item_count INTEGER NOT NULL DEFAULT 0,
          received_transaction_count INTEGER NOT NULL DEFAULT 0,
          matched_item_count INTEGER NOT NULL DEFAULT 0,
          unmatched_item_count INTEGER NOT NULL DEFAULT 0,
          ambiguous_item_count INTEGER NOT NULL DEFAULT 0,
          total_quantity INTEGER NOT NULL DEFAULT 0,
          request_id TEXT,
          last_error TEXT,
          raw_metadata_json TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (stocktake_order_id) REFERENCES stocktake_orders(id),
          UNIQUE (device_id, mobile_session_code, mobile_revision)
        );

        CREATE INDEX IF NOT EXISTS ix_mobile_uploads_created
          ON mobile_count_uploads(created_at DESC);
        CREATE INDEX IF NOT EXISTS ix_mobile_uploads_status
          ON mobile_count_uploads(status);
        CREATE INDEX IF NOT EXISTS ix_mobile_uploads_device
          ON mobile_count_uploads(device_id);
        CREATE INDEX IF NOT EXISTS ix_mobile_uploads_order
          ON mobile_count_uploads(stocktake_order_id);

        CREATE TABLE IF NOT EXISTS mobile_count_upload_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          upload_id INTEGER NOT NULL,
          barcode TEXT NOT NULL,
          quantity INTEGER NOT NULL,
          first_scanned_at TEXT,
          last_scanned_at TEXT,
          match_status TEXT NOT NULL,
          product_id INTEGER,
          resolution TEXT,
          resolution_product_id INTEGER,
          resolved_at TEXT,
          resolved_by TEXT,
          resolution_note TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (upload_id) REFERENCES mobile_count_uploads(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (resolution_product_id) REFERENCES products(id),
          CHECK (quantity >= 0),
          CHECK (quantity <= 999999)
        );

        CREATE INDEX IF NOT EXISTS ix_mobile_upload_items_upload
          ON mobile_count_upload_items(upload_id);
        CREATE INDEX IF NOT EXISTS ix_mobile_upload_items_barcode
          ON mobile_count_upload_items(upload_id, barcode);
        CREATE INDEX IF NOT EXISTS ix_mobile_upload_items_status
          ON mobile_count_upload_items(upload_id, match_status);

        CREATE TABLE IF NOT EXISTS mobile_count_upload_transactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          upload_id INTEGER NOT NULL,
          transaction_uuid TEXT,
          barcode TEXT NOT NULL,
          quantity_delta INTEGER NOT NULL,
          operation_type TEXT,
          source TEXT,
          note TEXT,
          created_at_remote TEXT,
          is_reversed INTEGER NOT NULL DEFAULT 0,
          reversed_transaction_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (upload_id) REFERENCES mobile_count_uploads(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS ix_mobile_upload_tx_upload
          ON mobile_count_upload_transactions(upload_id);

        CREATE TABLE IF NOT EXISTS mobile_barcode_resolutions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          upload_id INTEGER NOT NULL,
          upload_item_id INTEGER NOT NULL,
          barcode TEXT NOT NULL,
          action TEXT NOT NULL,
          product_id INTEGER,
          operator_name TEXT,
          note TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (upload_id) REFERENCES mobile_count_uploads(id) ON DELETE CASCADE,
          FOREIGN KEY (upload_item_id) REFERENCES mobile_count_upload_items(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id)
        );
      `);
    },
  },
];
