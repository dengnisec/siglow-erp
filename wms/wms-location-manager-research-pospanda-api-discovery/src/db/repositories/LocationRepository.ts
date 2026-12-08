import type { SqliteDatabase } from "../connection.js";
import { buildLocationCode } from "../locationCode.js";
import type {
  CreateLocationInput,
  Location,
  LocationStatus,
  UpdateLocationInput,
} from "../types.js";
import {
  normalizeAisle,
  validateLocationParts,
  validateLocationStatus,
  ValidationError,
} from "../validation.js";

function nowIso(): string {
  return new Date().toISOString();
}

function mapLocation(row: Record<string, unknown>): Location {
  const kind = row.structure_kind;
  const structure_kind =
    kind === "pillar" || kind === "passage" || kind === "none"
      ? kind
      : "none";
  return {
    id: row.id as number,
    warehouse_id: row.warehouse_id as number,
    aisle: row.aisle as string,
    zone: row.zone as number,
    level: row.level as number,
    position: row.position as number,
    location_code: row.location_code as string,
    status: row.status as LocationStatus,
    structure_kind,
    remark: (row.remark as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

/**
 * Location persistence. No UI dependencies.
 * location_code is always produced by buildLocationCode — never concatenated here.
 */
export class LocationRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateLocationInput): Location {
    this.assertWarehouseExists(input.warehouse_id);

    const parts = validateLocationParts({
      aisle: input.aisle,
      zone: input.zone,
      level: input.level,
      position: input.position,
    });
    const locationCode = buildLocationCode(
      parts.aisle,
      parts.zone,
      parts.level,
      parts.position,
    );
    const status = validateLocationStatus(
      input.status ?? "active",
    ) as LocationStatus;
    const remark = input.remark ?? null;
    const ts = nowIso();

    try {
      const result = this.db
        .prepare(
          `INSERT INTO locations (
             warehouse_id, aisle, zone, level, position,
             location_code, status, remark, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.warehouse_id,
          parts.aisle,
          parts.zone,
          parts.level,
          parts.position,
          locationCode,
          status,
          remark,
          ts,
          ts,
        );

      const created = this.findById(Number(result.lastInsertRowid));
      if (!created) {
        throw new Error("Failed to read location after insert");
      }
      return created;
    } catch (error) {
      this.rethrowUniqueViolation(error);
      throw error;
    }
  }

  findById(id: number): Location | null {
    const row = this.db
      .prepare("SELECT * FROM locations WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapLocation(row) : null;
  }

  findByCode(warehouseId: number, locationCode: string): Location | null {
    const row = this.db
      .prepare(
        `SELECT * FROM locations
         WHERE warehouse_id = ? AND location_code = ?`,
      )
      .get(warehouseId, locationCode.trim().toUpperCase()) as
      | Record<string, unknown>
      | undefined;
    return row ? mapLocation(row) : null;
  }

  findByCoordinates(
    warehouseId: number,
    aisle: string,
    zone: number,
    level: number,
    position: number,
  ): Location | null {
    const parts = validateLocationParts({ aisle, zone, level, position });
    const row = this.db
      .prepare(
        `SELECT * FROM locations
         WHERE warehouse_id = ?
           AND aisle = ?
           AND zone = ?
           AND level = ?
           AND position = ?`,
      )
      .get(
        warehouseId,
        parts.aisle,
        parts.zone,
        parts.level,
        parts.position,
      ) as Record<string, unknown> | undefined;
    return row ? mapLocation(row) : null;
  }

  listByWarehouse(warehouseId: number): Location[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM locations
         WHERE warehouse_id = ?
         ORDER BY aisle, zone, level, position`,
      )
      .all(warehouseId) as Record<string, unknown>[];
    return rows.map(mapLocation);
  }

  /**
   * Distinct aisles present in DB for a warehouse — not hardcoded.
   */
  listAisles(warehouseId: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT aisle FROM locations
         WHERE warehouse_id = ?
         ORDER BY aisle`,
      )
      .all(warehouseId) as Array<{ aisle: string }>;
    return rows.map((r) => r.aisle);
  }

  /**
   * Distinct zones for a warehouse+aisle — driven by Location rows only.
   */
  listZones(warehouseId: number, aisle: string): number[] {
    const normalizedAisle = normalizeAisle(aisle);
    const rows = this.db
      .prepare(
        `SELECT DISTINCT zone FROM locations
         WHERE warehouse_id = ? AND aisle = ?
         ORDER BY zone`,
      )
      .all(warehouseId, normalizedAisle) as Array<{ zone: number }>;
    return rows.map((r) => r.zone);
  }

  update(id: number, input: UpdateLocationInput): Location {
    const existing = this.findById(id);
    if (!existing) {
      throw new ValidationError(`Location not found: ${id}`);
    }

    const parts = validateLocationParts({
      aisle: input.aisle ?? existing.aisle,
      zone: input.zone ?? existing.zone,
      level: input.level ?? existing.level,
      position: input.position ?? existing.position,
    });
    const locationCode = buildLocationCode(
      parts.aisle,
      parts.zone,
      parts.level,
      parts.position,
    );
    const status = validateLocationStatus(
      input.status ?? existing.status,
    ) as LocationStatus;
    const remark =
      input.remark !== undefined ? input.remark : existing.remark;
    const ts = nowIso();

    try {
      this.db
        .prepare(
          `UPDATE locations
           SET aisle = ?, zone = ?, level = ?, position = ?,
               location_code = ?, status = ?, remark = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          parts.aisle,
          parts.zone,
          parts.level,
          parts.position,
          locationCode,
          status,
          remark,
          ts,
          id,
        );
    } catch (error) {
      this.rethrowUniqueViolation(error);
      throw error;
    }

    const updated = this.findById(id);
    if (!updated) {
      throw new Error("Failed to read location after update");
    }
    return updated;
  }

  deleteById(id: number): boolean {
    const result = this.db
      .prepare("DELETE FROM locations WHERE id = ?")
      .run(id);
    return result.changes > 0;
  }

  /**
   * Insert one location. Returns true if created, false if coords already exist.
   * Other constraint/DB errors propagate (caller transaction should roll back).
   * Uses Stage 1 buildLocationCode — does not concatenate codes locally.
   */
  tryInsert(input: CreateLocationInput): boolean {
    this.assertWarehouseExists(input.warehouse_id);

    const parts = validateLocationParts({
      aisle: input.aisle,
      zone: input.zone,
      level: input.level,
      position: input.position,
    });
    const locationCode = buildLocationCode(
      parts.aisle,
      parts.zone,
      parts.level,
      parts.position,
    );
    const status = validateLocationStatus(
      input.status ?? "active",
    ) as LocationStatus;
    const remark = input.remark ?? null;
    const ts = nowIso();

    const result = this.db
      .prepare(
        `INSERT INTO locations (
           warehouse_id, aisle, zone, level, position,
           location_code, status, remark, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(warehouse_id, aisle, zone, level, position) DO NOTHING`,
      )
      .run(
        input.warehouse_id,
        parts.aisle,
        parts.zone,
        parts.level,
        parts.position,
        locationCode,
        status,
        remark,
        ts,
        ts,
      );

    return result.changes > 0;
  }

  private assertWarehouseExists(warehouseId: number): void {
    const row = this.db
      .prepare("SELECT id FROM warehouses WHERE id = ?")
      .get(warehouseId) as { id: number } | undefined;
    if (!row) {
      throw new ValidationError(`Warehouse not found: ${warehouseId}`);
    }
  }

  private rethrowUniqueViolation(error: unknown): void {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code: string }).code === "SQLITE_CONSTRAINT_UNIQUE"
    ) {
      throw new ValidationError(
        "Location already exists for warehouse_id + aisle + zone + level + position",
      );
    }
  }
}
