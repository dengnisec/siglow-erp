import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 17.1: warehouse floor-map layout (geometry separate from locations).
 * Does not alter locations / product_locations / inventory.
 */
export const migrations: Migration[] = [
  {
    id: "017_warehouse_map_layout",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS warehouse_map_layouts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          canvas_width REAL NOT NULL,
          canvas_height REAL NOT NULL,
          background_type TEXT NOT NULL DEFAULT 'none',
          background_image_path TEXT,
          orientation TEXT NOT NULL DEFAULT 'horizontal',
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_layouts_warehouse
          ON warehouse_map_layouts(warehouse_id);
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_layouts_active
          ON warehouse_map_layouts(warehouse_id, is_active);

        CREATE TABLE IF NOT EXISTS warehouse_map_blocks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          layout_id INTEGER NOT NULL,
          block_type TEXT NOT NULL,
          entity_type TEXT,
          entity_key TEXT,
          block_code TEXT,
          label TEXT,
          x REAL NOT NULL,
          y REAL NOT NULL,
          width REAL NOT NULL,
          height REAL NOT NULL,
          rotation REAL NOT NULL DEFAULT 0,
          z_index INTEGER NOT NULL DEFAULT 0,
          metadata_json TEXT,
          is_locked INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (layout_id) REFERENCES warehouse_map_layouts(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_blocks_layout
          ON warehouse_map_blocks(layout_id);
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_blocks_type
          ON warehouse_map_blocks(layout_id, block_type);

        CREATE TABLE IF NOT EXISTS warehouse_map_location_bindings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          layout_id INTEGER NOT NULL,
          block_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          local_row INTEGER NOT NULL,
          local_column INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (layout_id) REFERENCES warehouse_map_layouts(id) ON DELETE CASCADE,
          FOREIGN KEY (block_id) REFERENCES warehouse_map_blocks(id) ON DELETE CASCADE,
          FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
          UNIQUE (layout_id, location_id)
        );
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_bindings_block
          ON warehouse_map_location_bindings(block_id);
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_bindings_location
          ON warehouse_map_location_bindings(location_id);

        CREATE TABLE IF NOT EXISTS warehouse_map_view_state (
          warehouse_id INTEGER PRIMARY KEY,
          scale REAL NOT NULL DEFAULT 1,
          offset_x REAL NOT NULL DEFAULT 0,
          offset_y REAL NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE
        );
      `);
    },
  },
];
