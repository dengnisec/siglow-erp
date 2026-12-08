import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 14: inventory transfer orders (reuses inventory_transactions from 005).
 */
export const migrations: Migration[] = [
  {
    id: "006_transfer",
    up(db) {
      db.exec(`
        CREATE TABLE transfer_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_no TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft', 'transferring', 'completed', 'cancelled')),
          remark TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        );

        CREATE UNIQUE INDEX ux_transfer_orders_order_no ON transfer_orders(order_no);
        CREATE INDEX ix_transfer_orders_status ON transfer_orders(status);
        CREATE INDEX ix_transfer_orders_created_at ON transfer_orders(created_at);

        CREATE TABLE transfer_order_sequences (
          day_key TEXT PRIMARY KEY NOT NULL,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE transfer_order_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          source_location_id INTEGER NOT NULL,
          target_location_id INTEGER NOT NULL,
          batch_no TEXT,
          quantity INTEGER NOT NULL,
          remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (order_id) REFERENCES transfer_orders(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (source_location_id) REFERENCES locations(id),
          FOREIGN KEY (target_location_id) REFERENCES locations(id),
          CHECK (source_location_id <> target_location_id),
          CHECK (quantity > 0)
        );

        CREATE UNIQUE INDEX ux_transfer_order_items_line
          ON transfer_order_items(
            order_id,
            product_id,
            source_location_id,
            target_location_id,
            ifnull(batch_no, '')
          );
        CREATE INDEX ix_transfer_order_items_order_id ON transfer_order_items(order_id);
      `);
    },
  },
];
