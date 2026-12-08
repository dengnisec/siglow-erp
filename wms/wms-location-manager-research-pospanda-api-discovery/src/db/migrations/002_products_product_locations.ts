import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 2 schema: products + product_locations.
 * batch_no uniqueness uses ifnull(batch_no, '') so multiple NULLs cannot collide.
 * batch_no comparison is case-sensitive (SQLite BINARY / default TEXT).
 */
export const migrations: Migration[] = [
  {
    id: "002_products_product_locations",
    up(db) {
      db.exec(`
        CREATE TABLE products (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reference TEXT NOT NULL,
          barcode TEXT,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX ux_products_reference ON products(reference);

        CREATE UNIQUE INDEX ux_products_barcode
          ON products(barcode)
          WHERE barcode IS NOT NULL;

        CREATE TABLE product_locations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity >= 0),
          batch_no TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
          FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
        );

        CREATE UNIQUE INDEX ux_product_locations_product_location_batch
          ON product_locations(product_id, location_id, ifnull(batch_no, ''));

        CREATE INDEX ix_product_locations_product_id
          ON product_locations(product_id);

        CREATE INDEX ix_product_locations_location_id
          ON product_locations(location_id);
      `);
    },
  },
];
