import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 17.3: map guides, export templates, publish diff summary, backup metadata.
 */
export const migrations: Migration[] = [
  {
    id: "019_warehouse_map_diff_export_backup",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS warehouse_map_guides (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          layout_id INTEGER NOT NULL,
          orientation TEXT NOT NULL,
          position REAL NOT NULL,
          label TEXT,
          is_locked INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (layout_id) REFERENCES warehouse_map_layouts(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_guides_layout
          ON warehouse_map_guides(layout_id);

        CREATE TABLE IF NOT EXISTS warehouse_map_export_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          settings_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS ix_warehouse_map_export_templates_wh
          ON warehouse_map_export_templates(warehouse_id);

        CREATE TABLE IF NOT EXISTS warehouse_map_backup_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          backup_path TEXT NOT NULL,
          app_version TEXT NOT NULL,
          schema_version TEXT NOT NULL,
          manifest_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          created_by TEXT
        );
      `);

      const cols = db
        .prepare(`PRAGMA table_info(warehouse_map_layout_versions)`)
        .all() as Array<{ name: string }>;
      const names = new Set(cols.map((c) => c.name));
      if (!names.has("diff_summary_json")) {
        try {
          db.exec(
            `ALTER TABLE warehouse_map_layout_versions ADD COLUMN diff_summary_json TEXT`,
          );
        } catch {
          /* ignore */
        }
      }
      if (!names.has("publish_note")) {
        try {
          db.exec(
            `ALTER TABLE warehouse_map_layout_versions ADD COLUMN publish_note TEXT`,
          );
        } catch {
          /* ignore */
        }
      }
    },
  },
];
