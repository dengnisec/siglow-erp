import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 17.2: map backgrounds, draft/publish versions, calibration fields.
 */
export const migrations: Migration[] = [
  {
    id: "018_warehouse_map_background_and_versions",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS warehouse_map_backgrounds (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          original_filename TEXT NOT NULL,
          stored_filename TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          file_hash TEXT NOT NULL,
          pixel_width INTEGER,
          pixel_height INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_backgrounds_warehouse
          ON warehouse_map_backgrounds(warehouse_id);
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_backgrounds_hash
          ON warehouse_map_backgrounds(file_hash);

        CREATE TABLE IF NOT EXISTS warehouse_map_layout_versions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          layout_id INTEGER NOT NULL,
          version_number INTEGER NOT NULL,
          status TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          background_snapshot_json TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          note TEXT,
          source_version_id INTEGER,
          FOREIGN KEY (layout_id) REFERENCES warehouse_map_layouts(id) ON DELETE CASCADE,
          FOREIGN KEY (source_version_id) REFERENCES warehouse_map_layout_versions(id)
        );
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_layout_versions_layout
          ON warehouse_map_layout_versions(layout_id, version_number);
      `);

      const layoutCols = db
        .prepare(`PRAGMA table_info(warehouse_map_layouts)`)
        .all() as Array<{ name: string }>;
      const names = new Set(layoutCols.map((c) => c.name));

      const addCol = (sql: string) => {
        try {
          db.exec(sql);
        } catch {
          /* column may exist */
        }
      };

      if (!names.has("publish_status")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN publish_status TEXT NOT NULL DEFAULT 'PUBLISHED'`,
        );
        db.exec(
          `UPDATE warehouse_map_layouts SET publish_status = 'PUBLISHED' WHERE is_active = 1`,
        );
        db.exec(
          `UPDATE warehouse_map_layouts SET publish_status = 'ARCHIVED' WHERE is_active = 0`,
        );
      }
      if (!names.has("background_id")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN background_id INTEGER REFERENCES warehouse_map_backgrounds(id)`,
        );
      }
      if (!names.has("background_x")) {
        addCol(`ALTER TABLE warehouse_map_layouts ADD COLUMN background_x REAL NOT NULL DEFAULT 0`);
      }
      if (!names.has("background_y")) {
        addCol(`ALTER TABLE warehouse_map_layouts ADD COLUMN background_y REAL NOT NULL DEFAULT 0`);
      }
      if (!names.has("background_width")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN background_width REAL`,
        );
      }
      if (!names.has("background_height")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN background_height REAL`,
        );
      }
      if (!names.has("background_rotation")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN background_rotation REAL NOT NULL DEFAULT 0`,
        );
      }
      if (!names.has("background_opacity")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN background_opacity REAL NOT NULL DEFAULT 0.4`,
        );
      }
      if (!names.has("background_visible")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN background_visible INTEGER NOT NULL DEFAULT 1`,
        );
      }
      if (!names.has("background_locked")) {
        addCol(
          `ALTER TABLE warehouse_map_layouts ADD COLUMN background_locked INTEGER NOT NULL DEFAULT 1`,
        );
      }
      if (!names.has("calibration_json")) {
        addCol(`ALTER TABLE warehouse_map_layouts ADD COLUMN calibration_json TEXT`);
      }
      if (!names.has("units_per_meter")) {
        addCol(`ALTER TABLE warehouse_map_layouts ADD COLUMN units_per_meter REAL`);
      }
    },
  },
];
