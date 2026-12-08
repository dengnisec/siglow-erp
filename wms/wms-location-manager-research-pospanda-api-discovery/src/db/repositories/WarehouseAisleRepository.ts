import type { SqliteDatabase } from "../../db/connection.js";
import { normalizeAisle, ValidationError } from "../../db/validation.js";

export interface WarehouseAisleRow {
  id: number;
  warehouse_id: number;
  aisle: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class WarehouseAisleRepository {
  constructor(private readonly db: SqliteDatabase) {}

  listByWarehouse(warehouseId: number): WarehouseAisleRow[] {
    return this.db
      .prepare(
        `SELECT * FROM warehouse_aisles
         WHERE warehouse_id = ?
         ORDER BY sort_order ASC, aisle COLLATE NOCASE`,
      )
      .all(warehouseId) as WarehouseAisleRow[];
  }

  find(warehouseId: number, aisle: string): WarehouseAisleRow | null {
    const normalized = normalizeAisle(aisle);
    const row = this.db
      .prepare(
        `SELECT * FROM warehouse_aisles
         WHERE warehouse_id = ? AND aisle = ?`,
      )
      .get(warehouseId, normalized) as WarehouseAisleRow | undefined;
    return row ?? null;
  }

  create(warehouseId: number, aisle: string): WarehouseAisleRow {
    const normalized = normalizeAisle(aisle);
    if (this.find(warehouseId, normalized)) {
      throw new ValidationError(`Aisle already exists: ${normalized}`);
    }
    const maxOrder = (
      this.db
        .prepare(
          `SELECT COALESCE(MAX(sort_order), -1) AS m
           FROM warehouse_aisles WHERE warehouse_id = ?`,
        )
        .get(warehouseId) as { m: number }
    ).m;
    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO warehouse_aisles
          (warehouse_id, aisle, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(warehouseId, normalized, maxOrder + 1, ts, ts);
    const created = this.findById(Number(result.lastInsertRowid));
    if (!created) throw new Error("Failed to read aisle after insert");
    return created;
  }

  findById(id: number): WarehouseAisleRow | null {
    const row = this.db
      .prepare(`SELECT * FROM warehouse_aisles WHERE id = ?`)
      .get(id) as WarehouseAisleRow | undefined;
    return row ?? null;
  }

  ensure(warehouseId: number, aisle: string): WarehouseAisleRow {
    const existing = this.find(warehouseId, aisle);
    if (existing) return existing;
    return this.create(warehouseId, aisle);
  }

  rename(warehouseId: number, fromAisle: string, toAisle: string): void {
    const from = normalizeAisle(fromAisle);
    const to = normalizeAisle(toAisle);
    if (from === to) return;
    if (this.find(warehouseId, to)) {
      throw new ValidationError(`Aisle already exists: ${to}`);
    }
    const row = this.find(warehouseId, from);
    if (!row) throw new ValidationError(`Aisle not found: ${from}`);
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE warehouse_aisles
         SET aisle = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(to, ts, row.id);
  }

  delete(warehouseId: number, aisle: string): boolean {
    const normalized = normalizeAisle(aisle);
    const result = this.db
      .prepare(
        `DELETE FROM warehouse_aisles
         WHERE warehouse_id = ? AND aisle = ?`,
      )
      .run(warehouseId, normalized);
    return result.changes > 0;
  }

  reorder(warehouseId: number, aisleOrder: string[]): void {
    const normalized = aisleOrder.map((a) => normalizeAisle(a));
    const existing = this.listByWarehouse(warehouseId);
    if (normalized.length !== existing.length) {
      throw new ValidationError("aisle order must include every aisle once");
    }
    const set = new Set(normalized);
    if (set.size !== normalized.length) {
      throw new ValidationError("aisle order contains duplicates");
    }
    for (const row of existing) {
      if (!set.has(row.aisle)) {
        throw new ValidationError(`missing aisle in order: ${row.aisle}`);
      }
    }
    const ts = nowIso();
    const update = this.db.prepare(
      `UPDATE warehouse_aisles
       SET sort_order = ?, updated_at = ?
       WHERE warehouse_id = ? AND aisle = ?`,
    );
    const run = this.db.transaction(() => {
      normalized.forEach((aisle, index) => {
        update.run(index, ts, warehouseId, aisle);
      });
    });
    run();
  }
}
