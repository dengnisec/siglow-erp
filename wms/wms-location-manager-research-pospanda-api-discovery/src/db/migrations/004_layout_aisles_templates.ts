import type Database from "better-sqlite3";
import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 11: aisle registry + shelf templates (layout designer).
 * Does not alter products / product_locations.
 */
export const migrations: Migration[] = [
  {
    id: "004_layout_aisles_templates",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE warehouse_aisles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          aisle TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE
        );

        CREATE UNIQUE INDEX ux_warehouse_aisles_wh_aisle
          ON warehouse_aisles(warehouse_id, aisle);

        CREATE INDEX ix_warehouse_aisles_warehouse_id
          ON warehouse_aisles(warehouse_id);

        CREATE TABLE shelf_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          levels INTEGER NOT NULL,
          positions INTEGER NOT NULL,
          default_status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX ux_shelf_templates_name ON shelf_templates(name);
      `);

      // Backfill aisles from existing locations (preserve discovery order by aisle).
      const warehouses = db
        .prepare(`SELECT id FROM warehouses`)
        .all() as Array<{ id: number }>;
      const insertAisle = db.prepare(
        `INSERT OR IGNORE INTO warehouse_aisles
          (warehouse_id, aisle, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      const ts = new Date().toISOString();
      for (const wh of warehouses) {
        const aisles = db
          .prepare(
            `SELECT DISTINCT aisle FROM locations
             WHERE warehouse_id = ?
             ORDER BY aisle COLLATE NOCASE`,
          )
          .all(wh.id) as Array<{ aisle: string }>;
        aisles.forEach((row, index) => {
          insertAisle.run(wh.id, row.aisle, index, ts, ts);
        });
      }
    },
  },
];
