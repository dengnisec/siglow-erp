import type { SqliteDatabase } from "../db/connection.js";
import { ValidationError } from "../db/validation.js";
import { aisleToNumber } from "./aisleSequence.js";
import {
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_RESULTS,
  MIN_FUZZY_NAME_LENGTH,
} from "./searchConstants.js";
import type {
  ProductLocationSummary,
  ProductMatchKind,
  ProductSearchResult,
} from "./productSearchTypes.js";

interface ProductRow {
  id: number;
  reference: string;
  barcode: string | null;
  name: string;
  match_priority: number;
}

interface LocationAggRow {
  product_id: number;
  location_id: number;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string;
  location_code: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  quantity: number;
  batch_count: number;
}

const PRIORITY: Record<ProductMatchKind, number> = {
  reference_exact: 1,
  barcode_exact: 2,
  name_exact: 3,
  name_prefix: 4,
  name_contains: 5,
};

/**
 * Trim + collapse internal whitespace. Returns null when empty after normalize.
 */
export function normalizeSearchQuery(raw: unknown): string | null {
  if (typeof raw !== "string") {
    throw new ValidationError("search query must be a string");
  }
  const normalized = raw.trim().replace(/\s+/g, " ");
  return normalized === "" ? null : normalized;
}

function escapeLike(value: string): string {
  return value.replace(/([\\%_])/g, "\\$1");
}

function sortLocationSummaries(
  rows: ProductLocationSummary[],
): ProductLocationSummary[] {
  return [...rows].sort((a, b) => {
    const wh = a.warehouseCode.localeCompare(b.warehouseCode, undefined, {
      sensitivity: "base",
    });
    if (wh !== 0) return wh;
    const aisle = aisleToNumber(a.aisle) - aisleToNumber(b.aisle);
    if (aisle !== 0) return aisle;
    if (a.zone !== b.zone) return a.zone - b.zone;
    if (a.level !== b.level) return b.level - a.level;
    return a.position - b.position;
  });
}

/**
 * Product search business service. No UI / IPC dependencies.
 *
 * Match priority: reference exact → barcode exact → name exact →
 * name prefix → name contains. One product appears once.
 */
export class ProductSearchService {
  constructor(private readonly db: SqliteDatabase) {}

  search(rawQuery: unknown): ProductSearchResult[] {
    const query = normalizeSearchQuery(rawQuery);
    if (query === null) {
      return [];
    }
    if (query.length > MAX_SEARCH_QUERY_LENGTH) {
      throw new ValidationError(
        `search query must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`,
      );
    }

    const products = this.findMatchingProducts(query);
    if (products.length === 0) {
      return [];
    }

    const locationMap = this.loadLocationAggregates(products.map((p) => p.id));

    return products.map((product) => {
      const locations = sortLocationSummaries(
        locationMap.get(product.id) ?? [],
      );
      const totalQuantity = locations.reduce((sum, loc) => sum + loc.quantity, 0);
      return {
        productId: product.id,
        reference: product.reference,
        barcode: product.barcode,
        name: product.name,
        totalQuantity,
        locationCount: locations.length,
        locations,
      };
    });
  }

  /**
   * Stage 6 scanner path: barcode exact match only (no name fuzzy).
   * Returns null when no product has this barcode.
   */
  findByBarcodeExact(rawBarcode: unknown): ProductSearchResult | null {
    const barcode = normalizeSearchQuery(rawBarcode);
    if (barcode === null) {
      return null;
    }
    if (barcode.length > MAX_SEARCH_QUERY_LENGTH) {
      throw new ValidationError(
        `barcode must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`,
      );
    }

    const row = this.db
      .prepare(
        `SELECT id, reference, barcode, name
         FROM products
         WHERE barcode IS NOT NULL AND barcode = ?`,
      )
      .get(barcode) as
      | { id: number; reference: string; barcode: string | null; name: string }
      | undefined;

    if (!row) {
      return null;
    }

    const locationMap = this.loadLocationAggregates([row.id]);
    const locations = sortLocationSummaries(locationMap.get(row.id) ?? []);
    const totalQuantity = locations.reduce((sum, loc) => sum + loc.quantity, 0);
    return {
      productId: row.id,
      reference: row.reference,
      barcode: row.barcode,
      name: row.name,
      totalQuantity,
      locationCount: locations.length,
      locations,
    };
  }

  private findMatchingProducts(query: string): ProductRow[] {
    const allowFuzzy = query.length >= MIN_FUZZY_NAME_LENGTH;
    const likePrefix = `${escapeLike(query)}%`;
    const likeContains = `%${escapeLike(query)}%`;

    // Single UNION query — best priority per product, then limit.
    const rows = this.db
      .prepare(
        `
        WITH matches AS (
          SELECT id, reference, barcode, name, ? AS match_priority
          FROM products
          WHERE reference = ?

          UNION ALL

          SELECT id, reference, barcode, name, ?
          FROM products
          WHERE barcode IS NOT NULL AND barcode = ?

          UNION ALL

          SELECT id, reference, barcode, name, ?
          FROM products
          WHERE name = ? COLLATE NOCASE

          UNION ALL

          SELECT id, reference, barcode, name, ?
          FROM products
          WHERE ? = 1
            AND name LIKE ? ESCAPE '\\' COLLATE NOCASE
            AND name != ? COLLATE NOCASE

          UNION ALL

          SELECT id, reference, barcode, name, ?
          FROM products
          WHERE ? = 1
            AND name LIKE ? ESCAPE '\\' COLLATE NOCASE
            AND name NOT LIKE ? ESCAPE '\\' COLLATE NOCASE
            AND name != ? COLLATE NOCASE
        ),
        ranked AS (
          SELECT
            id,
            reference,
            barcode,
            name,
            MIN(match_priority) AS match_priority
          FROM matches
          GROUP BY id, reference, barcode, name
        )
        SELECT id, reference, barcode, name, match_priority
        FROM ranked
        ORDER BY match_priority ASC, reference COLLATE NOCASE ASC
        LIMIT ?
        `,
      )
      .all(
        PRIORITY.reference_exact,
        query,
        PRIORITY.barcode_exact,
        query,
        PRIORITY.name_exact,
        query,
        PRIORITY.name_prefix,
        allowFuzzy ? 1 : 0,
        likePrefix,
        query,
        PRIORITY.name_contains,
        allowFuzzy ? 1 : 0,
        likeContains,
        likePrefix,
        query,
        MAX_SEARCH_RESULTS,
      ) as ProductRow[];

    return rows;
  }

  private loadLocationAggregates(
    productIds: number[],
  ): Map<number, ProductLocationSummary[]> {
    const map = new Map<number, ProductLocationSummary[]>();
    if (productIds.length === 0) {
      return map;
    }

    const placeholders = productIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `
        SELECT
          pl.product_id AS product_id,
          l.id AS location_id,
          l.warehouse_id AS warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          l.location_code AS location_code,
          l.aisle AS aisle,
          l.zone AS zone,
          l.level AS level,
          l.position AS position,
          COALESCE(SUM(pl.quantity), 0) AS quantity,
          COUNT(*) AS batch_count
        FROM product_locations pl
        INNER JOIN locations l ON l.id = pl.location_id
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        WHERE pl.product_id IN (${placeholders})
        GROUP BY
          pl.product_id,
          l.id,
          l.warehouse_id,
          w.code,
          w.name,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position
        `,
      )
      .all(...productIds) as LocationAggRow[];

    for (const row of rows) {
      const list = map.get(row.product_id) ?? [];
      list.push({
        locationId: row.location_id,
        warehouseId: row.warehouse_id,
        warehouseCode: row.warehouse_code,
        warehouseName: row.warehouse_name,
        locationCode: row.location_code,
        aisle: row.aisle,
        zone: row.zone,
        level: row.level,
        position: row.position,
        quantity: Number(row.quantity),
        batchCount: Number(row.batch_count),
      });
      map.set(row.product_id, list);
    }

    return map;
  }
}
