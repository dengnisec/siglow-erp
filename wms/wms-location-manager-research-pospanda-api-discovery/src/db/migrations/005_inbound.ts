import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 13: inbound receiving + inventory transaction ledger.
 */
export const migrations: Migration[] = [
  {
    id: "005_inbound",
    up(db) {
      db.exec(`
        CREATE TABLE inbound_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_no TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft', 'receiving', 'completed', 'cancelled')),
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_ref TEXT,
          remark TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        );

        CREATE UNIQUE INDEX ux_inbound_orders_order_no ON inbound_orders(order_no);
        CREATE INDEX ix_inbound_orders_status ON inbound_orders(status);
        CREATE INDEX ix_inbound_orders_created_at ON inbound_orders(created_at);

        CREATE TABLE inbound_order_sequences (
          day_key TEXT PRIMARY KEY NOT NULL,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE inbound_order_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          expected_qty INTEGER NOT NULL DEFAULT 0,
          received_qty INTEGER NOT NULL,
          remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (order_id) REFERENCES inbound_orders(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id)
        );

        CREATE UNIQUE INDEX ux_inbound_order_items_line
          ON inbound_order_items(order_id, product_id, location_id, ifnull(batch_no, ''));
        CREATE INDEX ix_inbound_order_items_order_id ON inbound_order_items(order_id);

        CREATE TABLE inventory_transactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          quantity_delta INTEGER NOT NULL,
          quantity_after INTEGER NOT NULL,
          source_type TEXT NOT NULL,
          source_ref TEXT NOT NULL,
          remark TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id)
        );

        CREATE INDEX ix_inventory_transactions_product
          ON inventory_transactions(product_id);
        CREATE INDEX ix_inventory_transactions_location
          ON inventory_transactions(location_id);
        CREATE INDEX ix_inventory_transactions_source
          ON inventory_transactions(source_type, source_ref);
        CREATE INDEX ix_inventory_transactions_created
          ON inventory_transactions(created_at);
      `);
    },
  },
];
