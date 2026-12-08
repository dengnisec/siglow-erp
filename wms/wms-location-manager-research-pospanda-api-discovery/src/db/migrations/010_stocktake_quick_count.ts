import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.2: Quick Count (粗盘) mode.
 * Extends stocktake_orders; adds scan entries + product-level snapshots.
 */
export const migrations: Migration[] = [
  {
    id: "010_stocktake_quick_count",
    up(db) {
      db.exec(`
        ALTER TABLE stocktake_orders
          ADD COLUMN count_mode TEXT NOT NULL DEFAULT 'detailed';

        ALTER TABLE stocktake_orders
          ADD COLUMN source_type TEXT;

        ALTER TABLE stocktake_orders
          ADD COLUMN source_ref TEXT;

        CREATE INDEX ix_stocktake_orders_count_mode
          ON stocktake_orders(count_mode);

        CREATE TABLE stocktake_quick_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          stocktake_order_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          barcode TEXT NOT NULL,
          quantity INTEGER NOT NULL,
          scanned_at TEXT NOT NULL,
          created_by TEXT,
          device_ref TEXT,
          remark TEXT,
          voided_at TEXT,
          voided_by TEXT,
          void_reason TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (stocktake_order_id) REFERENCES stocktake_orders(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          CHECK (quantity > 0),
          CHECK (quantity <= 999999)
        );

        CREATE INDEX ix_stocktake_quick_entries_order
          ON stocktake_quick_entries(stocktake_order_id);
        CREATE INDEX ix_stocktake_quick_entries_order_product
          ON stocktake_quick_entries(stocktake_order_id, product_id);
        CREATE INDEX ix_stocktake_quick_entries_scanned
          ON stocktake_quick_entries(stocktake_order_id, scanned_at DESC);
        CREATE INDEX ix_stocktake_quick_entries_voided
          ON stocktake_quick_entries(stocktake_order_id, voided_at);

        CREATE TABLE stocktake_quick_snapshot (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          stocktake_order_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          snapshot_quantity INTEGER NOT NULL,
          snapshot_revision_token TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (stocktake_order_id) REFERENCES stocktake_orders(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          CHECK (snapshot_quantity >= 0),
          UNIQUE (stocktake_order_id, product_id)
        );

        CREATE INDEX ix_stocktake_quick_snapshot_order
          ON stocktake_quick_snapshot(stocktake_order_id);
        CREATE INDEX ix_stocktake_quick_snapshot_product
          ON stocktake_quick_snapshot(product_id);
      `);
    },
  },
];
