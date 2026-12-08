import type { Migration } from "./001_warehouses_locations.js";

/**
 * Pillar / passage slots are not storable: ensure status=blocked and
 * location_role=non_pickable for any already-marked rows.
 */
export const migrations: Migration[] = [
  {
    id: "047_structure_kind_not_storable",
    up(db) {
      db.exec(`
        UPDATE locations
        SET status = 'blocked',
            location_role = 'non_pickable',
            updated_at = datetime('now')
        WHERE structure_kind IN ('pillar', 'passage');
      `);
    },
  },
];
