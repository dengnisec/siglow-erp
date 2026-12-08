import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.2: published putaway locations for PDA scan lookup.
 * Append-only. Does not write inventory.
 */
export const migrations: Migration[] = [
  {
    id: "044_putaway_pda_assignments",
    up(db) {
      db.exec(`
        CREATE TABLE putaway_pda_assignments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          task_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          run_id INTEGER,
          published_at TEXT NOT NULL,
          published_by TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (task_id) REFERENCES putaway_tasks(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id)
        );
        CREATE UNIQUE INDEX ux_putaway_pda_task ON putaway_pda_assignments(task_id);
        CREATE INDEX ix_putaway_pda_wh_product
          ON putaway_pda_assignments(warehouse_id, product_id);
      `);
    },
  },
];
