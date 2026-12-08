import type Database from "better-sqlite3";

export interface Migration {
  id: string;
  up: (db: Database.Database) => void;
}

/**
 * Stage 1 schema: warehouses + locations.
 * Location structure is stored as aisle/zone/level/position columns.
 * location_code is a derived display/query field only.
 */
export const migrations: Migration[] = [
  {
    id: "001_warehouses_locations",
    up(db) {
      db.exec(`
        CREATE TABLE warehouses (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL,
          name TEXT NOT NULL,
          remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX ux_warehouses_code ON warehouses(code);

        CREATE TABLE locations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          aisle TEXT NOT NULL,
          zone INTEGER NOT NULL,
          level INTEGER NOT NULL,
          position INTEGER NOT NULL,
          location_code TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE
        );

        CREATE UNIQUE INDEX ux_locations_coords
          ON locations(warehouse_id, aisle, zone, level, position);

        CREATE UNIQUE INDEX ux_locations_warehouse_code
          ON locations(warehouse_id, location_code);

        CREATE INDEX ix_locations_warehouse_id
          ON locations(warehouse_id);
      `);
    },
  },
];
