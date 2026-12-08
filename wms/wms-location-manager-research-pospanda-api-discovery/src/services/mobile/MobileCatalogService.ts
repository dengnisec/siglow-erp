import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import {
  recordCatalogTombstone,
} from "../../db/catalogTombstones.js";
import { normalizeBarcode, ValidationError } from "../../db/validation.js";
import { MobileApiError } from "./mobileTypes.js";

export const CATALOG_SCHEMA_VERSION = 1;

export interface CatalogManifest {
  ok: true;
  schemaVersion: number;
  catalogVersion: string;
  generatedAt: string;
  productCount: number;
  barcodeCount: number;
  locationCount: number;
  fullSyncRequired: boolean;
}

export interface CatalogLocationDto {
  locationCode: string;
  isPrimary: boolean;
}

export interface CatalogProductDto {
  productId: string;
  sku: string;
  name: string;
  primaryBarcode: string | null;
  barcodes: string[];
  locations: CatalogLocationDto[];
  active: boolean;
  updatedAt: string;
}

export interface CatalogTombstoneDto {
  entityType: "product" | "barcode" | "location_binding";
  entityId: string;
  deleted: true;
  updatedAt: string;
}

export interface CatalogProductsPage {
  ok: true;
  schemaVersion: number;
  catalogVersion: string;
  generatedAt: string;
  mode: "full" | "incremental";
  cursor: string | null;
  nextCursor: string | null;
  hasMore: boolean;
  products: CatalogProductDto[];
  tombstones: CatalogTombstoneDto[];
}

function nowIso(): string {
  return new Date().toISOString();
}

export class MobileCatalogService {
  constructor(private readonly db: SqliteDatabase) {}

  recordTombstone(
    entityType: CatalogTombstoneDto["entityType"],
    entityId: string,
    deletedAt = nowIso(),
  ): void {
    recordCatalogTombstone(this.db, entityType, entityId, deletedAt);
  }

  markProductInactive(productId: number): void {
    const ts = nowIso();
    const result = this.db
      .prepare(
        `UPDATE products SET is_active = 0, archived_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(ts, ts, productId);
    if (result.changes === 0) {
      throw new MobileApiError("VALIDATION_ERROR", "产品不存在", 404);
    }
    // Inactive products remain in full/incremental sync as active:false;
    // also emit a product tombstone so clients that only track deletions can drop them.
    this.recordTombstone("product", String(productId), ts);
  }

  /** Delete a product_barcodes alias row and record a barcode tombstone. */
  deleteBarcodeAlias(barcode: string): { deleted: boolean } {
    const normalized = normalizeBarcode(barcode);
    if (!normalized) {
      throw new ValidationError("barcode is required");
    }
    const run = this.db.transaction(() => {
      const row = this.db
        .prepare(`SELECT id, barcode FROM product_barcodes WHERE barcode = ?`)
        .get(normalized) as { id: number; barcode: string } | undefined;
      if (!row) return false;
      const ts = nowIso();
      this.db.prepare(`DELETE FROM product_barcodes WHERE id = ?`).run(row.id);
      this.recordTombstone("barcode", row.barcode, ts);
      return true;
    });
    return { deleted: run() };
  }

  getManifest(opts?: { clientVersion?: string | null }): CatalogManifest {
    const stats = this.stats();
    const catalogVersion = this.computeCatalogVersion(stats);
    const clientVersion = opts?.clientVersion?.trim() || null;
    return {
      ok: true,
      schemaVersion: CATALOG_SCHEMA_VERSION,
      catalogVersion,
      generatedAt: nowIso(),
      productCount: stats.productCount,
      barcodeCount: stats.barcodeCount,
      locationCount: stats.locationCount,
      fullSyncRequired:
        !clientVersion || clientVersion !== catalogVersion
          ? false
          : false,
    };
  }

  listProducts(input: {
    mode?: "full" | "incremental";
    since?: string | null;
    cursor?: string | null;
    limit?: number;
    catalogVersion?: string | null;
  }): CatalogProductsPage {
    const limit = Math.min(Math.max(input.limit ?? 500, 1), 2000);
    const stats = this.stats();
    const catalogVersion = this.computeCatalogVersion(stats);
    const mode =
      input.mode === "incremental" || input.since
        ? "incremental"
        : "full";
    const since = input.since?.trim() || null;
    const afterId = this.parseCursor(input.cursor);

    const products = this.fetchProductPage({
      afterId,
      limit,
      since: mode === "incremental" ? since : null,
    });
    const hasMore = products.length > limit;
    const page = hasMore ? products.slice(0, limit) : products;
    const nextCursor =
      hasMore && page.length > 0
        ? String(page[page.length - 1]!.productId)
        : null;

    let tombstones: CatalogTombstoneDto[] = [];
    if (mode === "incremental" && since) {
      tombstones = (
        this.db
          .prepare(
            `SELECT entity_type, entity_id, deleted_at
             FROM catalog_tombstones
             WHERE deleted_at > ?
             ORDER BY deleted_at ASC, id ASC
             LIMIT ?`,
          )
          .all(since, limit) as Array<{
          entity_type: string;
          entity_id: string;
          deleted_at: string;
        }>
      ).map((t) => ({
        entityType: t.entity_type as CatalogTombstoneDto["entityType"],
        entityId: t.entity_id,
        deleted: true as const,
        updatedAt: t.deleted_at,
      }));
    }

    return {
      ok: true,
      schemaVersion: CATALOG_SCHEMA_VERSION,
      catalogVersion,
      generatedAt: nowIso(),
      mode,
      cursor: input.cursor ?? null,
      nextCursor,
      hasMore: Boolean(nextCursor),
      products: page,
      tombstones,
    };
  }

  /** Search for mobile resolution picker (SKU/name/barcode/alias/id). */
  searchProducts(query: string, limit = 30): Array<{
    productId: number;
    sku: string;
    name: string;
    primaryBarcode: string | null;
    aliasBarcodes: string[];
    primaryLocation: string | null;
    active: boolean;
  }> {
    const q = query.trim();
    if (!q) return [];
    const like = `%${q.replace(/([\\%_])/g, "\\$1")}%`;
    const idNum = Number(q);
    const rows = this.db
      .prepare(
        `SELECT DISTINCT p.id, p.reference, p.name, p.barcode, p.is_active, p.updated_at
         FROM products p
         LEFT JOIN product_barcodes pb ON pb.product_id = p.id
         WHERE p.reference LIKE ? ESCAPE '\\'
            OR p.name LIKE ? ESCAPE '\\'
            OR IFNULL(p.barcode, '') LIKE ? ESCAPE '\\'
            OR IFNULL(pb.barcode, '') LIKE ? ESCAPE '\\'
            OR (? != 0 AND p.id = ?)
         ORDER BY
           CASE
             WHEN p.reference = ? THEN 0
             WHEN p.barcode = ? THEN 1
             WHEN pb.barcode = ? THEN 2
             ELSE 3
           END,
           p.reference
         LIMIT ?`,
      )
      .all(like, like, like, like, Number.isFinite(idNum) ? 1 : 0, idNum || 0, q, q, q, limit) as Array<{
      id: number;
      reference: string;
      name: string;
      barcode: string | null;
      is_active: number;
    }>;

    return rows.map((r) => {
      const aliases = (
        this.db
          .prepare(
            `SELECT barcode FROM product_barcodes WHERE product_id = ? ORDER BY id`,
          )
          .all(r.id) as Array<{ barcode: string }>
      ).map((a) => a.barcode);
      const loc = this.db
        .prepare(
          `SELECT l.location_code AS code
           FROM product_locations pl
           JOIN locations l ON l.id = pl.location_id
           WHERE pl.product_id = ?
           ORDER BY pl.quantity DESC, l.location_code ASC
           LIMIT 1`,
        )
        .get(r.id) as { code: string } | undefined;
      return {
        productId: r.id,
        sku: r.reference,
        name: r.name,
        primaryBarcode: r.barcode,
        aliasBarcodes: aliases,
        primaryLocation: loc?.code ?? null,
        active: r.is_active !== 0,
      };
    });
  }

  private fetchProductPage(input: {
    afterId: number;
    limit: number;
    since: string | null;
  }): CatalogProductDto[] {
    const params: unknown[] = [];
    let where = `WHERE p.id > ?`;
    params.push(input.afterId);
    if (input.since) {
      where += ` AND p.updated_at > ?`;
      params.push(input.since);
    }
    params.push(input.limit + 1);

    const rows = this.db
      .prepare(
        `SELECT p.id, p.reference, p.name, p.barcode, p.is_active, p.updated_at
         FROM products p
         ${where}
         ORDER BY p.id ASC
         LIMIT ?`,
      )
      .all(...params) as Array<{
      id: number;
      reference: string;
      name: string;
      barcode: string | null;
      is_active: number;
      updated_at: string;
    }>;

    return rows.map((r) => {
      const aliases = (
        this.db
          .prepare(
            `SELECT barcode FROM product_barcodes WHERE product_id = ? ORDER BY id`,
          )
          .all(r.id) as Array<{ barcode: string }>
      ).map((a) => a.barcode);
      const barcodes = [
        ...(r.barcode ? [r.barcode] : []),
        ...aliases.filter((b) => b !== r.barcode),
      ];
      const locations = (
        this.db
          .prepare(
            `SELECT l.location_code AS code, pl.quantity AS qty
             FROM product_locations pl
             JOIN locations l ON l.id = pl.location_id
             WHERE pl.product_id = ?
             ORDER BY pl.quantity DESC, l.location_code ASC`,
          )
          .all(r.id) as Array<{ code: string; qty: number }>
      ).map((l, idx) => ({
        locationCode: l.code,
        isPrimary: idx === 0,
      }));
      return {
        productId: String(r.id),
        sku: r.reference,
        name: r.name,
        primaryBarcode: r.barcode,
        barcodes,
        locations,
        active: r.is_active !== 0,
        updatedAt: r.updated_at,
      };
    });
  }

  private parseCursor(cursor: string | null | undefined): number {
    if (!cursor) return 0;
    const n = Number(cursor);
    if (!Number.isInteger(n) || n < 0) {
      throw new MobileApiError("VALIDATION_ERROR", "cursor 无效", 400);
    }
    return n;
  }

  private stats(): {
    productCount: number;
    barcodeCount: number;
    locationCount: number;
    maxUpdatedAt: string;
  } {
    const productCount = (
      this.db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as {
        c: number;
      }
    ).c;
    const primaryBarcodes = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM products WHERE barcode IS NOT NULL AND barcode != ''`,
        )
        .get() as { c: number }
    ).c;
    const aliasBarcodes = (
      this.db.prepare(`SELECT COUNT(*) AS c FROM product_barcodes`).get() as {
        c: number;
      }
    ).c;
    const locationCount = (
      this.db.prepare(`SELECT COUNT(*) AS c FROM product_locations`).get() as {
        c: number;
      }
    ).c;
    const maxUpdatedAt =
      (
        this.db
          .prepare(`SELECT MAX(updated_at) AS m FROM products`)
          .get() as { m: string | null }
      ).m ?? "";
    const tombstoneMax =
      (
        this.db
          .prepare(`SELECT MAX(deleted_at) AS m FROM catalog_tombstones`)
          .get() as { m: string | null }
      ).m ?? "";
    return {
      productCount,
      barcodeCount: primaryBarcodes + aliasBarcodes,
      locationCount,
      maxUpdatedAt:
        tombstoneMax > maxUpdatedAt ? tombstoneMax : maxUpdatedAt,
    };
  }

  private computeCatalogVersion(stats: {
    productCount: number;
    barcodeCount: number;
    locationCount: number;
    maxUpdatedAt: string;
  }): string {
    const raw = `${stats.productCount}|${stats.barcodeCount}|${stats.locationCount}|${stats.maxUpdatedAt}`;
    return createHash("sha256").update(raw).digest("hex").slice(0, 16);
  }
}
