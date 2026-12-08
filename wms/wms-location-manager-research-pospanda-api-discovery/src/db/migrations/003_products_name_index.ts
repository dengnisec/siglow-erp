import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 5: optional B-tree index on products.name.
 * Helps exact / prefix lookups; does NOT accelerate leading-wildcard LIKE '%x%'.
 */
export const migrations: Migration[] = [
  {
    id: "003_products_name_index",
    up(db) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS ix_products_name ON products(name);
      `);
    },
  },
];
