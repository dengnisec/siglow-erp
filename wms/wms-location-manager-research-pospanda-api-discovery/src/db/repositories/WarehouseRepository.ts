import type { SqliteDatabase } from "../connection.js";
import type {
  CreateWarehouseInput,
  UpdateWarehouseInput,
  Warehouse,
} from "../types.js";
import {
  normalizeWarehouseCode,
  normalizeWarehouseName,
  ValidationError,
} from "../validation.js";

function nowIso(): string {
  return new Date().toISOString();
}

function mapWarehouse(row: Record<string, unknown>): Warehouse {
  return {
    id: row.id as number,
    code: row.code as string,
    name: row.name as string,
    remark: (row.remark as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

/**
 * Warehouse persistence. No UI dependencies.
 * Deleting a warehouse explicitly removes its locations first (transaction),
 * with ON DELETE CASCADE as a safety net when foreign_keys is ON.
 */
export class WarehouseRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateWarehouseInput): Warehouse {
    const code = normalizeWarehouseCode(input.code);
    const name = normalizeWarehouseName(input.name);
    const remark = input.remark ?? null;
    const ts = nowIso();

    const result = this.db
      .prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(code, name, remark, ts, ts);

    const created = this.findById(Number(result.lastInsertRowid));
    if (!created) {
      throw new Error("Failed to read warehouse after insert");
    }
    return created;
  }

  findById(id: number): Warehouse | null {
    const row = this.db
      .prepare("SELECT * FROM warehouses WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapWarehouse(row) : null;
  }

  findByCode(code: string): Warehouse | null {
    const normalized = normalizeWarehouseCode(code);
    const row = this.db
      .prepare("SELECT * FROM warehouses WHERE code = ?")
      .get(normalized) as Record<string, unknown> | undefined;
    return row ? mapWarehouse(row) : null;
  }

  listAll(): Warehouse[] {
    const rows = this.db
      .prepare("SELECT * FROM warehouses ORDER BY code COLLATE NOCASE")
      .all() as Record<string, unknown>[];
    return rows.map(mapWarehouse);
  }

  update(id: number, input: UpdateWarehouseInput): Warehouse {
    const existing = this.findById(id);
    if (!existing) {
      throw new ValidationError(`Warehouse not found: ${id}`);
    }

    const code =
      input.code !== undefined
        ? normalizeWarehouseCode(input.code)
        : existing.code;
    const name =
      input.name !== undefined
        ? normalizeWarehouseName(input.name)
        : existing.name;
    const remark =
      input.remark !== undefined ? input.remark : existing.remark;
    const ts = nowIso();

    this.db
      .prepare(
        `UPDATE warehouses
         SET code = ?, name = ?, remark = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(code, name, remark, ts, id);

    const updated = this.findById(id);
    if (!updated) {
      throw new Error("Failed to read warehouse after update");
    }
    return updated;
  }

  /**
   * Deletes warehouse and related locations in one transaction.
   * Also removes location/warehouse dependents that lack ON DELETE CASCADE
   * (ledger rows, order lines, stocktake docs) so unprotected warehouses
   * can actually be removed after associations are cleared.
   */
  deleteById(id: number): { deleted: boolean; locationsRemoved: number } {
    const existing = this.findById(id);
    if (!existing) {
      return { deleted: false, locationsRemoved: 0 };
    }

    const run = this.db.transaction(() => {
      const locIds = (
        this.db
          .prepare("SELECT id FROM locations WHERE warehouse_id = ?")
          .all(id) as Array<{ id: number }>
      ).map((row) => row.id);

      if (locIds.length > 0) {
        const chunkSize = 400;
        for (let i = 0; i < locIds.length; i += chunkSize) {
          const chunk = locIds.slice(i, i + chunkSize);
          const placeholders = chunk.map(() => "?").join(",");
          this.db
            .prepare(
              `DELETE FROM inventory_transactions
               WHERE location_id IN (${placeholders})`,
            )
            .run(...chunk);
          this.db
            .prepare(
              `DELETE FROM inbound_order_items
               WHERE location_id IN (${placeholders})`,
            )
            .run(...chunk);
          this.db
            .prepare(
              `DELETE FROM outbound_order_items
               WHERE location_id IN (${placeholders})`,
            )
            .run(...chunk);
          this.db
            .prepare(
              `DELETE FROM transfer_order_items
               WHERE source_location_id IN (${placeholders})
                  OR target_location_id IN (${placeholders})`,
            )
            .run(...chunk, ...chunk);
          this.db
            .prepare(
              `DELETE FROM stocktake_items
               WHERE location_id IN (${placeholders})`,
            )
            .run(...chunk);
        }
      }

      this.db
        .prepare("DELETE FROM stocktake_orders WHERE warehouse_id = ?")
        .run(id);

      const locResult = this.db
        .prepare("DELETE FROM locations WHERE warehouse_id = ?")
        .run(id);
      this.db.prepare("DELETE FROM warehouses WHERE id = ?").run(id);
      return locResult.changes;
    });

    const locationsRemoved = run();
    return { deleted: true, locationsRemoved };
  }

  countLocations(warehouseId: number): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM locations WHERE warehouse_id = ?",
      )
      .get(warehouseId) as { cnt: number };
    return row.cnt;
  }
}
