import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 15: outbound shipping orders (reuses inventory_transactions).
 */
export const migrations: Migration[] = [
  {
    id: "007_outbound",
    up(db) {
      db.exec(`
        CREATE TABLE outbound_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_no TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft', 'picking', 'completed', 'cancelled')),
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_ref TEXT,
          remark TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        );

        CREATE UNIQUE INDEX ux_outbound_orders_order_no ON outbound_orders(order_no);
        CREATE INDEX ix_outbound_orders_status ON outbound_orders(status);
        CREATE INDEX ix_outbound_orders_created_at ON outbound_orders(created_at);

        CREATE TABLE outbound_order_sequences (
          day_key TEXT PRIMARY KEY NOT NULL,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE outbound_order_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          quantity INTEGER NOT NULL,
          remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (order_id) REFERENCES outbound_orders(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          CHECK (quantity > 0)
        );

        CREATE UNIQUE INDEX ux_outbound_order_items_line
          ON outbound_order_items(
            order_id,
            product_id,
            location_id,
            ifnull(batch_no, '')
          );
        CREATE INDEX ix_outbound_order_items_order_id ON outbound_order_items(order_id);
      `);
    },
  },
];
