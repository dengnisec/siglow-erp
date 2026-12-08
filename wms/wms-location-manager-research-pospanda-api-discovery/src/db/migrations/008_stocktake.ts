import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16: stocktake / inventory count orders.
 * Reuses inventory_transactions (source_type = stocktake).
 */
export const migrations: Migration[] = [
  {
    id: "008_stocktake",
    up(db) {
      db.exec(`
        CREATE TABLE stocktake_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_no TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft', 'counting', 'review', 'completed', 'cancelled')),
          scope_type TEXT NOT NULL
            CHECK (scope_type IN ('warehouse', 'aisle', 'locations')),
          warehouse_id INTEGER NOT NULL,
          scope_payload TEXT NOT NULL DEFAULT '{}',
          remark TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );

        CREATE UNIQUE INDEX ux_stocktake_orders_order_no ON stocktake_orders(order_no);
        CREATE INDEX ix_stocktake_orders_status ON stocktake_orders(status);
        CREATE INDEX ix_stocktake_orders_warehouse ON stocktake_orders(warehouse_id);
        CREATE INDEX ix_stocktake_orders_created_at ON stocktake_orders(created_at);

        CREATE TABLE stocktake_order_sequences (
          day_key TEXT PRIMARY KEY NOT NULL,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE stocktake_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          stocktake_order_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          snapshot_quantity INTEGER NOT NULL,
          counted_quantity INTEGER,
          difference_quantity INTEGER,
          snapshot_revision INTEGER NOT NULL DEFAULT 0,
          remark TEXT,
          counted_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (stocktake_order_id) REFERENCES stocktake_orders(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          CHECK (snapshot_quantity >= 0),
          CHECK (counted_quantity IS NULL OR counted_quantity >= 0)
        );

        CREATE UNIQUE INDEX ux_stocktake_items_line
          ON stocktake_items(
            stocktake_order_id,
            product_id,
            location_id,
            ifnull(batch_no, '')
          );
        CREATE INDEX ix_stocktake_items_order_id ON stocktake_items(stocktake_order_id);
        CREATE INDEX ix_stocktake_items_location ON stocktake_items(location_id);
        CREATE INDEX ix_stocktake_items_product ON stocktake_items(product_id);
      `);
    },
  },
];
