import type { Migration } from "./001_warehouses_locations.js";

/**
 * Structural marks for warehouse design:
 * - none: normal storage slot
 * - pillar: vertical column (same aisle/zone/position across levels)
 * - passage: walkway slot (may cover only some levels)
 *
 * Does not change location_role CHECK; callers set role to non_pickable when marked.
 */
export const migrations: Migration[] = [
  {
    id: "046_location_structure_kind",
    up(db) {
      db.exec(`
        ALTER TABLE locations ADD COLUMN structure_kind TEXT NOT NULL DEFAULT 'none'
          CHECK (structure_kind IN ('none', 'pillar', 'passage'));

        CREATE INDEX IF NOT EXISTS ix_locations_structure_kind
          ON locations(warehouse_id, structure_kind);
      `);
    },
  },
];
