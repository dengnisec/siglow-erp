import type { SqliteDatabase } from "../../db/connection.js";

/** SQLite default max variable count is 999; stay safely under it. */
const IN_CHUNK_SIZE = 400;

export interface LocationProtection {
  locationId: number;
  hasProductAssociation: boolean;
  hasPositiveStock: boolean;
  /** Any product_locations row blocks delete / coord / code changes. */
  isProtected: boolean;
  canDelete: boolean;
  canChangeCoordinates: boolean;
}

/**
 * Safety snapshot for a location. Associations (even qty 0) protect the row.
 */
export function getLocationProtection(
  db: SqliteDatabase,
  locationId: number,
): LocationProtection {
  const row = db
    .prepare(
      `SELECT
         COUNT(pl.id) AS assoc_count,
         COALESCE(SUM(pl.quantity), 0) AS total_qty
       FROM product_locations pl
       WHERE pl.location_id = ?`,
    )
    .get(locationId) as { assoc_count: number; total_qty: number };

  const hasProductAssociation = Number(row.assoc_count) > 0;
  const hasPositiveStock = Number(row.total_qty) > 0;
  const isProtected = hasProductAssociation;
  return {
    locationId,
    hasProductAssociation,
    hasPositiveStock,
    isProtected,
    canDelete: !isProtected,
    canChangeCoordinates: !isProtected,
  };
}

export function getProtectedLocationIds(
  db: SqliteDatabase,
  locationIds: number[],
): Set<number> {
  const protectedIds = new Set<number>();
  if (locationIds.length === 0) return protectedIds;
  for (let i = 0; i < locationIds.length; i += IN_CHUNK_SIZE) {
    const chunk = locationIds.slice(i, i + IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT DISTINCT location_id AS id
         FROM product_locations
         WHERE location_id IN (${placeholders})`,
      )
      .all(...chunk) as Array<{ id: number }>;
    for (const row of rows) protectedIds.add(row.id);
  }
  return protectedIds;
}

export function countAssociationsInAisle(
  db: SqliteDatabase,
  warehouseId: number,
  aisle: string,
): { locationCount: number; protectedCount: number } {
  const locationCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM locations
         WHERE warehouse_id = ? AND aisle = ?`,
      )
      .get(warehouseId, aisle) as { c: number }
  ).c;
  const protectedCount = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT l.id) AS c
         FROM locations l
         INNER JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.warehouse_id = ? AND l.aisle = ?`,
      )
      .get(warehouseId, aisle) as { c: number }
  ).c;
  return { locationCount, protectedCount };
}
