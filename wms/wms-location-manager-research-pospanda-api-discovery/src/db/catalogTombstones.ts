import type { SqliteDatabase } from "./connection.js";

export type CatalogTombstoneEntityType =
  | "product"
  | "barcode"
  | "location_binding";

function nowIso(): string {
  return new Date().toISOString();
}

/** Bump catalog sync meta so clients can detect mutations. */
export function bumpCatalogSyncMeta(
  db: SqliteDatabase,
  at = nowIso(),
): void {
  try {
    db.prepare(
      `INSERT INTO catalog_sync_meta (key, value, updated_at)
       VALUES ('last_mutation_at', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(at, at);
  } catch {
    // catalog_sync_meta may not exist on older schemas
  }
}

/**
 * Record a catalog deletion/unbind event for mobile incremental sync.
 * Safe no-op when catalog_tombstones is missing.
 */
export function recordCatalogTombstone(
  db: SqliteDatabase,
  entityType: CatalogTombstoneEntityType,
  entityId: string,
  deletedAt = nowIso(),
): void {
  try {
    db.prepare(
      `INSERT INTO catalog_tombstones (entity_type, entity_id, deleted_at)
       VALUES (?, ?, ?)
       ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
    ).run(entityType, entityId, deletedAt);
    bumpCatalogSyncMeta(db, deletedAt);
  } catch {
    // catalog_tombstones may not exist on older schemas
  }
}

/** Build location_binding entity id: productId:locationCode */
export function locationBindingEntityId(
  productId: number | string,
  locationCode: string,
): string {
  return `${productId}:${locationCode}`;
}
