import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError } from "../../db/validation.js";
import { aisleToNumber, expandAisleRange } from "../aisleSequence.js";
import {
  MAX_LABELS_PER_JOB,
  MAX_LOCATION_IDS_PER_REQUEST,
  MAX_PRODUCT_IDS_PER_REQUEST,
} from "./printConstants.js";
import type {
  LabelData,
  LabelJobConfig,
  LabelJobEstimate,
  LabelKind,
  LocationLabelData,
  ProductLocationLabelData,
} from "./labelTypes.js";
import { computeA4Grid } from "./labelValidation.js";

interface LocationRow {
  location_id: number;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string;
  location_code: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
}

interface ProductLocRow extends LocationRow {
  product_id: number;
  reference: string;
  barcode: string | null;
  product_name: string;
  quantity: number;
  batch_no: string | null;
}

/**
 * Loads trusted label payloads from SQLite. Never trusts Renderer field values.
 */
export class LabelDataService {
  constructor(private readonly db: SqliteDatabase) {}

  resolveLabels(config: LabelJobConfig): {
    labels: LabelData[];
    estimate: LabelJobEstimate;
  } {
    const { selection } = config;
    if (selection.productIds && selection.productIds.length > 0) {
      return this.resolveByProductIds(config);
    }

    const locations = this.resolveLocations(config);
    const warnings: string[] = [];
    let labels: LabelData[];

    if (config.labelKind === "location") {
      labels = locations.map((loc) => this.toLocationLabel(loc));
    } else {
      labels = this.loadProductLocationLabels(locations.map((l) => l.location_id));
      const covered = new Set(
        (labels as ProductLocationLabelData[]).map((l) => l.locationId),
      );
      const skipped = locations.filter((l) => !covered.has(l.location_id)).length;
      if (skipped > 0) {
        warnings.push(`${skipped} 个货位无产品库存关系，已跳过产品货位标签`);
      }
    }

    if (labels.length > MAX_LABELS_PER_JOB) {
      throw new ValidationError(
        `标签数量 ${labels.length} 超过上限 ${MAX_LABELS_PER_JOB}，请缩小范围`,
      );
    }

    const pageCount = this.estimatePageCount(config, labels.length);
    const estimate: LabelJobEstimate = {
      selectedLocationCount: locations.length,
      labelCount: labels.length,
      pageCount,
      skippedCount:
        config.labelKind === "product_location"
          ? Math.max(0, locations.length - new Set(labels.map((l) => l.locationId)).size)
          : 0,
      warnings,
    };

    return { labels, estimate };
  }

  /** Stage 17: estimate for Main-expanded label lists. */
  estimateForLabels(
    labels: LabelData[],
    config: LabelJobConfig,
  ): LabelJobEstimate {
    if (labels.length > MAX_LABELS_PER_JOB) {
      throw new ValidationError(
        `标签数量 ${labels.length} 超过上限 ${MAX_LABELS_PER_JOB}，请缩小范围`,
      );
    }
    return {
      selectedLocationCount: new Set(labels.map((l) => l.locationId)).size,
      labelCount: labels.length,
      pageCount: this.estimatePageCount(config, labels.length),
      skippedCount: 0,
      warnings: [],
    };
  }

  private resolveByProductIds(config: LabelJobConfig): {
    labels: LabelData[];
    estimate: LabelJobEstimate;
  } {
    if (config.labelKind !== "product_location") {
      throw new ValidationError(
        "productIds selection requires labelKind product_location",
      );
    }
    const productIds = config.selection.productIds ?? [];
    if (productIds.length > MAX_PRODUCT_IDS_PER_REQUEST) {
      throw new ValidationError(
        `productIds exceeds maximum of ${MAX_PRODUCT_IDS_PER_REQUEST}`,
      );
    }

    this.assertProductsExist(productIds);
    const labels = this.loadProductLocationLabelsByProductIds(productIds);
    const warnings: string[] = [];
    const covered = new Set(labels.map((l) => l.productId));
    const skipped = productIds.filter((id) => !covered.has(id)).length;
    if (skipped > 0) {
      warnings.push(`${skipped} 个产品无货位库存，已跳过`);
    }

    if (labels.length > MAX_LABELS_PER_JOB) {
      throw new ValidationError(
        `标签数量 ${labels.length} 超过上限 ${MAX_LABELS_PER_JOB}，请缩小范围`,
      );
    }

    return {
      labels,
      estimate: {
        selectedLocationCount: new Set(labels.map((l) => l.locationId)).size,
        labelCount: labels.length,
        pageCount: this.estimatePageCount(config, labels.length),
        skippedCount: skipped,
        warnings,
      },
    };
  }

  private assertProductsExist(ids: number[]): void {
    if (ids.length === 0) return;
    const ph = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT id FROM products WHERE id IN (${ph})`)
      .all(...ids) as Array<{ id: number }>;
    if (rows.length !== ids.length) {
      const found = new Set(rows.map((r) => r.id));
      const missing = ids.filter((id) => !found.has(id));
      throw new NotFoundError(
        `product not found: ${missing.slice(0, 5).join(", ")}`,
      );
    }
  }

  private loadProductLocationLabelsByProductIds(
    productIds: number[],
  ): ProductLocationLabelData[] {
    if (productIds.length === 0) return [];
    const ph = productIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `
        SELECT
          l.id AS location_id,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          p.id AS product_id,
          p.reference,
          p.barcode,
          p.name AS product_name,
          pl.quantity,
          pl.batch_no
        FROM product_locations pl
        INNER JOIN products p ON p.id = pl.product_id
        INNER JOIN locations l ON l.id = pl.location_id
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        WHERE pl.product_id IN (${ph})
        `,
      )
      .all(...productIds) as ProductLocRow[];

    return this.sortProductLabels(rows.map((row) => this.toProductLabel(row)));
  }

  private estimatePageCount(config: LabelJobConfig, labelCount: number): number {
    if (labelCount === 0) return 0;
    if (config.pageMode === "single_label") {
      return labelCount;
    }
    const w = config.size.widthMm;
    const h = config.size.heightMm;
    const grid = computeA4Grid(w, h, config.a4!);
    const slots = labelCount + (config.a4?.startOffset ?? 0);
    return Math.ceil(slots / grid.perPage);
  }

  private resolveLocations(config: LabelJobConfig): LocationRow[] {
    const { selection } = config;
    if (selection.locationIds && selection.locationIds.length > 0) {
      if (selection.locationIds.length > MAX_LOCATION_IDS_PER_REQUEST) {
        throw new ValidationError(
          `locationIds exceeds maximum of ${MAX_LOCATION_IDS_PER_REQUEST}`,
        );
      }
      return this.loadLocationsByIds(selection.locationIds);
    }

    if (selection.warehouseId === undefined) {
      throw new ValidationError("warehouseId is required when locationIds omitted");
    }

    const exists = this.db
      .prepare("SELECT id FROM warehouses WHERE id = ?")
      .get(selection.warehouseId) as { id: number } | undefined;
    if (!exists) {
      throw new NotFoundError(`warehouse not found: ${selection.warehouseId}`);
    }

    let aisles: string[] | null = null;
    if (selection.aisleStart && selection.aisleEnd) {
      aisles = expandAisleRange(selection.aisleStart, selection.aisleEnd);
    }

    const params: unknown[] = [selection.warehouseId];
    let sql = `
      SELECT
        l.id AS location_id,
        l.warehouse_id,
        w.code AS warehouse_code,
        w.name AS warehouse_name,
        l.location_code,
        l.aisle,
        l.zone,
        l.level,
        l.position
      FROM locations l
      INNER JOIN warehouses w ON w.id = l.warehouse_id
      WHERE l.warehouse_id = ?
    `;

    if (aisles) {
      const ph = aisles.map(() => "?").join(", ");
      sql += ` AND l.aisle IN (${ph})`;
      params.push(...aisles);
    }
    if (selection.zoneStart !== undefined && selection.zoneEnd !== undefined) {
      sql += " AND l.zone >= ? AND l.zone <= ?";
      params.push(selection.zoneStart, selection.zoneEnd);
    }

    const rows = this.db.prepare(sql).all(...params) as LocationRow[];
    return this.sortLocations(rows);
  }

  private loadLocationsByIds(ids: number[]): LocationRow[] {
    if (ids.length === 0) return [];
    const ph = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `
        SELECT
          l.id AS location_id,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position
        FROM locations l
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        WHERE l.id IN (${ph})
        `,
      )
      .all(...ids) as LocationRow[];

    if (rows.length !== ids.length) {
      const found = new Set(rows.map((r) => r.location_id));
      const missing = ids.filter((id) => !found.has(id));
      throw new NotFoundError(
        `location not found: ${missing.slice(0, 5).join(", ")}`,
      );
    }
    return this.sortLocations(rows);
  }

  private loadProductLocationLabels(locationIds: number[]): ProductLocationLabelData[] {
    if (locationIds.length === 0) return [];
    const ph = locationIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `
        SELECT
          l.id AS location_id,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          p.id AS product_id,
          p.reference,
          p.barcode,
          p.name AS product_name,
          pl.quantity,
          pl.batch_no
        FROM product_locations pl
        INNER JOIN products p ON p.id = pl.product_id
        INNER JOIN locations l ON l.id = pl.location_id
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        WHERE l.id IN (${ph})
        `,
      )
      .all(...locationIds) as ProductLocRow[];

    const labels = rows.map((row) => this.toProductLabel(row));
    return this.sortProductLabels(labels);
  }

  private toLocationLabel(row: LocationRow): LocationLabelData {
    return {
      type: "location",
      locationId: row.location_id,
      warehouseCode: row.warehouse_code,
      warehouseName: row.warehouse_name,
      locationCode: row.location_code,
      aisle: row.aisle,
      zone: row.zone,
      level: row.level,
      position: row.position,
    };
  }

  private toProductLabel(row: ProductLocRow): ProductLocationLabelData {
    return {
      type: "product_location",
      productId: row.product_id,
      reference: row.reference,
      barcode: row.barcode,
      productName: row.product_name,
      locationId: row.location_id,
      locationCode: row.location_code,
      warehouseCode: row.warehouse_code,
      aisle: row.aisle,
      zone: row.zone,
      level: row.level,
      position: row.position,
      quantity: row.quantity,
      batchNo: row.batch_no,
    };
  }

  private sortLocations(rows: LocationRow[]): LocationRow[] {
    return [...rows].sort((a, b) => {
      const wh = a.warehouse_code.localeCompare(b.warehouse_code, undefined, {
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

  private sortProductLabels(
    labels: ProductLocationLabelData[],
  ): ProductLocationLabelData[] {
    return [...labels].sort((a, b) => {
      const wh = a.warehouseCode.localeCompare(b.warehouseCode, undefined, {
        sensitivity: "base",
      });
      if (wh !== 0) return wh;
      const aisle = aisleToNumber(a.aisle) - aisleToNumber(b.aisle);
      if (aisle !== 0) return aisle;
      if (a.zone !== b.zone) return a.zone - b.zone;
      if (a.level !== b.level) return b.level - a.level;
      if (a.position !== b.position) return a.position - b.position;
      const ref = a.reference.localeCompare(b.reference, undefined, {
        sensitivity: "base",
      });
      if (ref !== 0) return ref;
      return (a.batchNo ?? "").localeCompare(b.batchNo ?? "");
    });
  }
}

export type { LabelKind };
