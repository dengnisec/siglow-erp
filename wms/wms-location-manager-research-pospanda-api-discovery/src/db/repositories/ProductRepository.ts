import type { SqliteDatabase } from "../connection.js";
import { recordCatalogTombstone } from "../catalogTombstones.js";
import type {
  CreateProductInput,
  Product,
  UpdateProductInput,
} from "../types.js";
import {
  normalizeBarcode,
  normalizeProductName,
  normalizeProductReference,
  ValidationError,
} from "../validation.js";

function nowIso(): string {
  return new Date().toISOString();
}

function mapProduct(row: Record<string, unknown>): Product {
  return {
    id: row.id as number,
    reference: row.reference as string,
    barcode: (row.barcode as string | null) ?? null,
    name: row.name as string,
    is_active: row.is_active == null ? 1 : Number(row.is_active),
    archived_at: (row.archived_at as string | null) ?? null,
    archived_by: (row.archived_by as string | null) ?? null,
    archive_reason: (row.archive_reason as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

/**
 * Product persistence (minimal Stage 2). No UI dependencies.
 * Deleting a product explicitly removes product_locations first;
 * ON DELETE CASCADE remains as a safety net.
 */
export class ProductRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateProductInput): Product {
    const reference = normalizeProductReference(input.reference);
    const name = normalizeProductName(input.name);
    const barcode = normalizeBarcode(input.barcode);
    const ts = nowIso();

    const run = this.db.transaction(() => {
      try {
        const result = this.db
          .prepare(
            `INSERT INTO products (reference, barcode, name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(reference, barcode, name, ts, ts);
        return Number(result.lastInsertRowid);
      } catch (error) {
        this.rethrowUniqueViolation(error);
        throw error;
      }
    });

    const id = run();
    const created = this.findById(id);
    if (!created) {
      throw new Error("Failed to read product after insert");
    }
    return created;
  }

  findById(id: number): Product | null {
    const row = this.db
      .prepare("SELECT * FROM products WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapProduct(row) : null;
  }

  findByReference(reference: string): Product | null {
    const normalized = normalizeProductReference(reference);
    const row = this.db
      .prepare("SELECT * FROM products WHERE reference = ?")
      .get(normalized) as Record<string, unknown> | undefined;
    return row ? mapProduct(row) : null;
  }

  findByBarcode(barcode: string): Product | null {
    const normalized = normalizeBarcode(barcode);
    if (normalized === null) {
      throw new ValidationError("barcode is required for barcode lookup");
    }
    const row = this.db
      .prepare("SELECT * FROM products WHERE barcode = ?")
      .get(normalized) as Record<string, unknown> | undefined;
    return row ? mapProduct(row) : null;
  }

  listAll(): Product[] {
    const rows = this.db
      .prepare("SELECT * FROM products ORDER BY reference COLLATE NOCASE")
      .all() as Record<string, unknown>[];
    return rows.map(mapProduct);
  }

  update(id: number, input: UpdateProductInput): Product {
    const run = this.db.transaction(() => {
      const existing = this.findById(id);
      if (!existing) {
        throw new ValidationError(`Product not found: ${id}`);
      }

      const reference =
        input.reference !== undefined
          ? normalizeProductReference(input.reference)
          : existing.reference;
      const name =
        input.name !== undefined
          ? normalizeProductName(input.name)
          : existing.name;
      const barcode =
        input.barcode !== undefined
          ? normalizeBarcode(input.barcode)
          : existing.barcode;
      const ts = nowIso();

      if (
        input.barcode !== undefined &&
        existing.barcode &&
        existing.barcode !== barcode
      ) {
        recordCatalogTombstone(this.db, "barcode", existing.barcode, ts);
      }

      try {
        this.db
          .prepare(
            `UPDATE products
             SET reference = ?, barcode = ?, name = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(reference, barcode, name, ts, id);
      } catch (error) {
        this.rethrowUniqueViolation(error);
        throw error;
      }

      return id;
    });

    run();
    const updated = this.findById(id);
    if (!updated) {
      throw new Error("Failed to read product after update");
    }
    return updated;
  }

  /**
   * Stage 18.2: physical delete refused when stock, ledger, or order history exists.
   * Prefer archiveProduct(). Never silently clears product_locations stock.
   */
  deleteById(id: number): {
    deleted: boolean;
    productLocationsRemoved: number;
  } {
    const existing = this.findById(id);
    if (!existing) {
      return { deleted: false, productLocationsRemoved: 0 };
    }

    const stockCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM product_locations WHERE product_id = ?`,
        )
        .get(id) as { c: number }
    ).c;
    if (stockCount > 0) {
      throw new ValidationError("PRODUCT_HAS_STOCK");
    }

    const txCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM inventory_transactions WHERE product_id = ?`,
        )
        .get(id) as { c: number }
    ).c;
    if (txCount > 0) {
      throw new ValidationError("PRODUCT_HAS_HISTORY");
    }

    if (this.countBusinessReferences(id) > 0) {
      throw new ValidationError("PRODUCT_HAS_BUSINESS_HISTORY");
    }

    const run = this.db.transaction(() => {
      const ts = nowIso();
      recordCatalogTombstone(this.db, "product", String(id), ts);
      if (existing.barcode) {
        recordCatalogTombstone(this.db, "barcode", existing.barcode, ts);
      }
      const aliases = this.db
        .prepare(`SELECT barcode FROM product_barcodes WHERE product_id = ?`)
        .all(id) as Array<{ barcode: string }>;
      for (const a of aliases) {
        recordCatalogTombstone(this.db, "barcode", a.barcode, ts);
      }
      this.db.prepare("DELETE FROM products WHERE id = ?").run(id);
      return 0;
    });

    return { deleted: true, productLocationsRemoved: run() };
  }

  /** Archive when qty=0 (history may remain). Blocks when qty > 0. */
  archiveProduct(input: {
    id: number;
    archivedBy?: string | null;
    reason?: string | null;
  }): Product {
    const existing = this.findById(input.id);
    if (!existing) {
      throw new ValidationError(`Product not found: ${input.id}`);
    }
    if (existing.is_active === 0) {
      return existing;
    }

    const qtySum = (
      this.db
        .prepare(
          `SELECT COALESCE(SUM(quantity), 0) AS q FROM product_locations WHERE product_id = ?`,
        )
        .get(input.id) as { q: number }
    ).q;
    if (qtySum > 0) {
      throw new ValidationError("PRODUCT_HAS_STOCK");
    }

    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE products
         SET is_active = 0,
             archived_at = ?,
             archived_by = ?,
             archive_reason = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        ts,
        input.archivedBy ?? null,
        input.reason?.trim() || null,
        ts,
        input.id,
      );
    return this.findById(input.id)!;
  }

  listActive(): Product[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM products WHERE is_active = 1 ORDER BY reference COLLATE NOCASE`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapProduct);
  }

  private countBusinessReferences(productId: number): number {
    const tables = [
      "inbound_order_items",
      "outbound_order_items",
      "transfer_order_items",
      "stocktake_items",
    ];
    let total = 0;
    for (const table of tables) {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE product_id = ?`)
        .get(productId) as { c: number };
      total += Number(row.c);
    }
    return total;
  }

  private rethrowUniqueViolation(error: unknown): void {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code: string }).code === "SQLITE_CONSTRAINT_UNIQUE"
    ) {
      const message = String((error as { message?: string }).message ?? "");
      if (message.includes("ux_products_barcode") || message.includes("barcode")) {
        throw new ValidationError("Product barcode already exists");
      }
      throw new ValidationError("Product reference already exists");
    }
  }
}
