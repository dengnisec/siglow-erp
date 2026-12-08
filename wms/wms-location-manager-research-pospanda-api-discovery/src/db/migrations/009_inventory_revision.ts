import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.1: optimistic concurrency revision on product_locations.
 * Existing rows initialize revision = 0; quantity and IDs unchanged.
 */
export const migrations: Migration[] = [
  {
    id: "009_inventory_revision",
    up(db) {
      db.exec(`
        ALTER TABLE product_locations
          ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
];
