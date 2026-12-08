import type { SqliteDatabase } from "../connection.js";
import {
  locationBindingEntityId,
  recordCatalogTombstone,
} from "../catalogTombstones.js";
import type {
  CreateProductLocationInput,
  ProductLocation,
  ZeroQuantityFilter,
} from "../types.js";
import {
  InsufficientStockError,
  NotFoundError,
  normalizeBatchNo,
  validateNonNegativeInt,
  validateQuantityDelta,
  ValidationError,
} from "../validation.js";

function nowIso(): string {
  return new Date().toISOString();
}

function mapProductLocation(row: Record<string, unknown>): ProductLocation {
  return {
    id: row.id as number,
    product_id: row.product_id as number,
    location_id: row.location_id as number,
    quantity: row.quantity as number,
    batch_no: (row.batch_no as string | null) ?? null,
    revision: (row.revision as number) ?? 0,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

/**
 * Product↔location stock persistence. No UI dependencies.
 *
 * Uniqueness: product_id + location_id + ifnull(batch_no, '')
 * batch_no is case-sensitive after trim; empty → NULL.
 *
 * Quantity and revision update atomically in a single SQL statement.
 * New rows start at revision = 1. Unchanged quantity does not bump revision.
 */
export class ProductLocationRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateProductLocationInput): ProductLocation {
    const quantity = validateNonNegativeInt("quantity", input.quantity);
    const batchNo = normalizeBatchNo(input.batch_no);
    const ts = nowIso();

    const run = this.db.transaction(() => {
      this.assertProductExists(input.product_id);
      this.assertLocationExists(input.location_id);

      try {
        const result = this.db
          .prepare(
            `INSERT INTO product_locations (
               product_id, location_id, quantity, batch_no, revision,
               created_at, updated_at
             ) VALUES (?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(
            input.product_id,
            input.location_id,
            quantity,
            batchNo,
            ts,
            ts,
          );
        return Number(result.lastInsertRowid);
      } catch (error) {
        this.rethrowUniqueViolation(error);
        throw error;
      }
    });

    const id = run();
    const created = this.findById(id);
    if (!created) {
      throw new Error("Failed to read product_location after insert");
    }
    return created;
  }

  findById(id: number): ProductLocation | null {
    const row = this.db
      .prepare("SELECT * FROM product_locations WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapProductLocation(row) : null;
  }

  findByProductLocationBatch(
    productId: number,
    locationId: number,
    batchNo?: string | null,
  ): ProductLocation | null {
    const normalizedBatch = normalizeBatchNo(batchNo);
    const row = this.db
      .prepare(
        `SELECT * FROM product_locations
         WHERE product_id = ?
           AND location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(productId, locationId, normalizedBatch) as
      | Record<string, unknown>
      | undefined;
    return row ? mapProductLocation(row) : null;
  }

  listByProduct(productId: number): ProductLocation[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM product_locations
         WHERE product_id = ?
         ORDER BY location_id, ifnull(batch_no, '')`,
      )
      .all(productId) as Record<string, unknown>[];
    return rows.map(mapProductLocation);
  }

  listByLocation(locationId: number): ProductLocation[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM product_locations
         WHERE location_id = ?
         ORDER BY product_id, ifnull(batch_no, '')`,
      )
      .all(locationId) as Record<string, unknown>[];
    return rows.map(mapProductLocation);
  }

  /**
   * Absolute quantity set. Bumps revision only when quantity actually changes.
   * quantity and revision update in one SQL statement.
   */
  setQuantity(id: number, quantity: number): ProductLocation {
    const next = validateNonNegativeInt("quantity", quantity);
    const ts = nowIso();

    const run = this.db.transaction(() => {
      const existing = this.findById(id);
      if (!existing) {
        throw new ValidationError(`ProductLocation not found: ${id}`);
      }
      if (existing.quantity === next) {
        return id;
      }
      this.db
        .prepare(
          `UPDATE product_locations
           SET quantity = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND quantity <> ?`,
        )
        .run(next, ts, id, next);
      return id;
    });

    run();
    const updated = this.findById(id);
    if (!updated) {
      throw new Error("Failed to read product_location after setQuantity");
    }
    return updated;
  }

  /**
   * Atomic stock adjust: quantity and revision in one UPDATE.
   * Fails without changing the row if the result would be negative.
   */
  adjustQuantity(id: number, delta: number): ProductLocation {
    const amount = validateQuantityDelta(delta);
    const ts = nowIso();

    const run = this.db.transaction(() => {
      const existing = this.findById(id);
      if (!existing) {
        throw new NotFoundError(`ProductLocation not found: ${id}`);
      }

      const result = this.db
        .prepare(
          `UPDATE product_locations
           SET quantity = quantity + ?,
               revision = revision + 1,
               updated_at = ?
           WHERE id = ?
             AND quantity + ? >= 0`,
        )
        .run(amount, ts, id, amount);

      if (result.changes === 0) {
        throw new InsufficientStockError(
          `Insufficient stock: cannot apply delta ${amount} to quantity ${existing.quantity}`,
        );
      }

      return id;
    });

    run();
    const updated = this.findById(id);
    if (!updated) {
      throw new Error("Failed to read product_location after adjustQuantity");
    }
    return updated;
  }

  increaseQuantity(id: number, amount: number): ProductLocation {
    const value = validateNonNegativeInt("amount", amount);
    if (value === 0) {
      throw new ValidationError("increase amount must be > 0");
    }
    return this.adjustQuantity(id, value);
  }

  decreaseQuantity(id: number, amount: number): ProductLocation {
    const value = validateNonNegativeInt("amount", amount);
    if (value === 0) {
      throw new ValidationError("decrease amount must be > 0");
    }
    return this.adjustQuantity(id, -value);
  }

  deleteById(id: number): boolean {
    const run = this.db.transaction(() => {
      this.tombstoneBindingsByIds([id]);
      const result = this.db
        .prepare("DELETE FROM product_locations WHERE id = ?")
        .run(id);
      return result.changes > 0;
    });
    return run();
  }

  /**
   * Explicit cleanup for zero-quantity relationships.
   * Optional filters by product and/or location.
   */
  deleteZeroQuantityRows(filter: ZeroQuantityFilter = {}): number {
    const run = this.db.transaction(() => {
      const clauses = ["quantity = 0"];
      const params: number[] = [];

      if (filter.productId !== undefined) {
        clauses.push("product_id = ?");
        params.push(filter.productId);
      }
      if (filter.locationId !== undefined) {
        clauses.push("location_id = ?");
        params.push(filter.locationId);
      }

      const where = clauses.join(" AND ");
      const rows = this.db
        .prepare(`SELECT id FROM product_locations WHERE ${where}`)
        .all(...params) as Array<{ id: number }>;
      this.tombstoneBindingsByIds(rows.map((r) => r.id));
      return this.db.prepare(`DELETE FROM product_locations WHERE ${where}`).run(
        ...params,
      ).changes;
    });
    return run();
  }

  private tombstoneBindingsByIds(ids: number[]): void {
    if (ids.length === 0) return;
    const ts = nowIso();
    const placeholders = ids.map(() => "?").join(",");
    const bindings = this.db
      .prepare(
        `SELECT pl.product_id AS product_id, l.location_code AS location_code
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE pl.id IN (${placeholders})`,
      )
      .all(...ids) as Array<{ product_id: number; location_code: string }>;
    const seen = new Set<string>();
    for (const b of bindings) {
      const entityId = locationBindingEntityId(b.product_id, b.location_code);
      if (seen.has(entityId)) continue;
      seen.add(entityId);
      recordCatalogTombstone(this.db, "location_binding", entityId, ts);
    }
  }

  private assertProductExists(productId: number): void {
    const row = this.db
      .prepare("SELECT id FROM products WHERE id = ?")
      .get(productId) as { id: number } | undefined;
    if (!row) {
      throw new ValidationError(`Product not found: ${productId}`);
    }
  }

  private assertLocationExists(locationId: number): void {
    const row = this.db
      .prepare("SELECT id FROM locations WHERE id = ?")
      .get(locationId) as { id: number } | undefined;
    if (!row) {
      throw new ValidationError(`Location not found: ${locationId}`);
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
        "ProductLocation already exists for product_id + location_id + batch_no",
      );
    }
  }
}
