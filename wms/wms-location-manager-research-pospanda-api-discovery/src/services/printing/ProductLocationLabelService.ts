import type { SqliteDatabase } from "../../db/connection.js";
import {
  normalizeBatchNo,
  ValidationError,
} from "../../db/validation.js";
import { BUILTIN_LABEL_SIZES_MM } from "./printConstants.js";
import {
  parseQueueSortDirection,
  parseQueueSortField,
  sortQueueItems,
  type QueueSortDirection,
  type QueueSortField,
} from "./queueSort.js";
import type { ProductLocationLabelData } from "./labelTypes.js";
import {
  DEFAULT_PL_PAGE_SIZE,
  MAX_LABEL_QTY,
  MAX_PL_PAGE_SIZE,
  MAX_TOTAL_LABELS,
  makePlKey,
  parsePlKey,
  type BatchSelection,
  type LabelPrintJobRow,
  type LabelQuantityMap,
  type LocationLabelFilter,
  type ProductLocationLabelFilterOptions,
  type ProductLocationLabelItem,
  type ProductLocationLabelItemsPage,
  type ProductLocationLabelTemplateDef,
  type ResolveSelectionResult,
} from "./productLocationLabelTypes.js";

const SORT_WHITELIST = new Set([
  "location",
  "product",
  "warehouse",
  "added",
]);

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

/**
 * Stage 17: product-location label browsing, selection resolve, job history.
 * Does not mutate inventory. PDF/print reuse LabelPrintService.
 */
export class ProductLocationLabelService {
  constructor(private readonly db: SqliteDatabase) {}

  listTemplates(): ProductLocationLabelTemplateDef[] {
    return BUILTIN_LABEL_SIZES_MM.map((s) => ({
      id: `pl_${s.id}`,
      nameKey: `productLocationLabels.template.${s.id}`,
      widthMm: s.widthMm,
      heightMm: s.heightMm,
      orientation: "portrait" as const,
      showProductName: true,
      showBarcode: true,
      showQrCode: true,
      showWarehouse: true,
      showBatch: true,
      showQuantity: true,
    }));
  }

  filterOptions(): ProductLocationLabelFilterOptions {
    const warehouses = this.db
      .prepare(
        `SELECT id, code, name FROM warehouses ORDER BY code ASC`,
      )
      .all() as Array<{ id: number; code: string; name: string }>;
    const aisles = this.db
      .prepare(
        `SELECT DISTINCT aisle FROM locations WHERE status = 'active' ORDER BY aisle ASC`,
      )
      .all() as Array<{ aisle: string }>;
    return {
      warehouses,
      aisles: aisles.map((a) => a.aisle),
    };
  }

  parseFilter(raw: unknown): LocationLabelFilter {
    if (raw == null) return { activeOnly: true, includeZeroQty: false };
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new ValidationError("INVALID_FILTER");
    }
    const body = raw as Record<string, unknown>;
    const filter: LocationLabelFilter = {
      activeOnly: body.activeOnly === false ? false : true,
      includeZeroQty: body.includeZeroQty === true,
    };
    if (typeof body.query === "string") filter.query = body.query.trim();
    if (typeof body.reference === "string") {
      filter.reference = body.reference.trim();
    }
    if (typeof body.barcode === "string") filter.barcode = body.barcode.trim();
    if (typeof body.aisle === "string") filter.aisle = body.aisle.trim();
    if (typeof body.locationCode === "string") {
      filter.locationCode = body.locationCode.trim();
    }
    if (typeof body.batch === "string") filter.batch = body.batch.trim();
    if (
      typeof body.warehouseId === "number" &&
      Number.isInteger(body.warehouseId) &&
      body.warehouseId > 0
    ) {
      filter.warehouseId = body.warehouseId;
    } else if (body.warehouseId === null) {
      filter.warehouseId = null;
    }
    if (Array.isArray(body.productIds)) {
      filter.productIds = body.productIds.filter(
        (id): id is number =>
          typeof id === "number" && Number.isInteger(id) && id > 0,
      );
    }
    return filter;
  }

  parseSelection(raw: unknown): BatchSelection {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ValidationError("INVALID_SELECTION");
    }
    const body = raw as Record<string, unknown>;
    if (body.mode === "explicit") {
      if (!Array.isArray(body.includedKeys)) {
        throw new ValidationError("INCLUDED_KEYS_REQUIRED");
      }
      const includedKeys = [
        ...new Set(
          body.includedKeys.filter(
            (k): k is string => typeof k === "string" && k.includes("|"),
          ),
        ),
      ];
      return { mode: "explicit", includedKeys };
    }
    if (body.mode === "allFiltered") {
      const filterSnapshot = this.parseFilter(body.filterSnapshot);
      const excludedKeys = Array.isArray(body.excludedKeys)
        ? [
            ...new Set(
              body.excludedKeys.filter(
                (k): k is string => typeof k === "string" && k.includes("|"),
              ),
            ),
          ]
        : [];
      return { mode: "allFiltered", filterSnapshot, excludedKeys };
    }
    throw new ValidationError("INVALID_SELECTION_MODE");
  }

  listItemsPage(input: {
    filter?: unknown;
    page?: number;
    pageSize?: number;
    sort?: string;
  }): ProductLocationLabelItemsPage {
    const filter = this.parseFilter(input.filter);
    const pageSize = Math.min(
      MAX_PL_PAGE_SIZE,
      Math.max(1, input.pageSize ?? DEFAULT_PL_PAGE_SIZE),
    );
    const page = Math.max(1, input.page ?? 1);
    const sort = input.sort ?? "location";
    if (!SORT_WHITELIST.has(sort)) {
      throw new ValidationError("INVALID_SORT");
    }

    const { whereSql, params } = this.buildWhere(filter);
    const totalRows = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM product_locations pl
           JOIN products p ON p.id = pl.product_id
           JOIN locations l ON l.id = pl.location_id
           JOIN warehouses w ON w.id = l.warehouse_id
           WHERE ${whereSql}`,
        )
        .get(...params) as { c: number }
    ).c;

    const pageCount = Math.max(1, Math.ceil(totalRows / pageSize));
    const safePage = Math.min(page, pageCount);
    const offset = (safePage - 1) * pageSize;
    const orderSql = this.orderSql(sort);

    const rows = this.db
      .prepare(
        `SELECT
           pl.product_id, pl.location_id, pl.batch_no, pl.quantity,
           p.reference, p.barcode, p.name AS product_name,
           w.id AS warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
           l.location_code, l.aisle, l.status AS location_status
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         JOIN locations l ON l.id = pl.location_id
         JOIN warehouses w ON w.id = l.warehouse_id
         WHERE ${whereSql}
         ${orderSql}
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    return {
      page: safePage,
      pageSize,
      totalRows,
      pageCount,
      filter,
      rows: rows.map((r) => this.mapItem(r)),
    };
  }

  resolveSelection(selectionRaw: unknown): ResolveSelectionResult {
    const selection = this.parseSelection(selectionRaw);
    if (selection.mode === "explicit") {
      return this.resolveKeys(selection.includedKeys);
    }
    const excluded = new Set(selection.excludedKeys);
    const { whereSql, params } = this.buildWhere(selection.filterSnapshot);
    const rows = this.db
      .prepare(
        `SELECT
           pl.product_id, pl.location_id, pl.batch_no, pl.quantity,
           p.reference, p.barcode, p.name AS product_name,
           w.id AS warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
           l.location_code, l.aisle, l.status AS location_status
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         JOIN locations l ON l.id = pl.location_id
         JOIN warehouses w ON w.id = l.warehouse_id
         WHERE ${whereSql}
         ORDER BY w.code ASC, l.location_code ASC, p.reference ASC, ifnull(pl.batch_no, '') ASC`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    const items = rows
      .map((r) => this.mapItem(r))
      .filter((item) => !excluded.has(item.key));
    return {
      items,
      selectionCount: items.length,
      missingKeys: [],
      changes: [],
    };
  }

  /**
   * Re-read DB for queue keys; sort by Main-side fields; expand by quantities.
   */
  expandQueue(input: {
    selection: unknown;
    queueOrder?: string[];
    quantities?: LabelQuantityMap;
    defaultQuantity?: number;
    sortField?: QueueSortField | string;
    sortDirection?: QueueSortDirection | string;
  }): {
    labels: ProductLocationLabelData[];
    items: ProductLocationLabelItem[];
    totalLabels: number;
    selectionCount: number;
    changes: string[];
    missingKeys: string[];
    sortField: QueueSortField;
    sortDirection: QueueSortDirection;
  } {
    const sortField = parseQueueSortField(input.sortField);
    const sortDirection = parseQueueSortDirection(input.sortDirection);
    const resolved = this.resolveSelection(input.selection);
    const byKey = new Map(resolved.items.map((i) => [i.key, i]));
    let order =
      input.queueOrder && input.queueOrder.length > 0
        ? input.queueOrder
        : resolved.items.map((i) => i.key);
    // Deduplicate order while preserving first occurrence (added order).
    order = [...new Set(order)];

    const missingKeys: string[] = [];
    const unordered: Array<ProductLocationLabelItem & { addedIndex: number }> =
      [];
    order.forEach((key, addedIndex) => {
      const item = byKey.get(key);
      if (!item) {
        const live = this.loadKey(key);
        if (!live) {
          missingKeys.push(key);
          return;
        }
        unordered.push({ ...live, addedIndex });
      } else {
        unordered.push({ ...item, addedIndex });
      }
    });

    if (missingKeys.length > 0) {
      throw new ValidationError(
        `PRODUCT_LOCATION_MISSING:${missingKeys.slice(0, 10).join(",")}`,
      );
    }

    const items = sortQueueItems(unordered, sortField, sortDirection);

    const defaultQty = this.parseQty(
      input.defaultQuantity ?? 1,
      "DEFAULT_QUANTITY",
    );
    const quantities = input.quantities ?? {};

    // Pre-sum quantities so 10001 is rejected before label expansion work.
    let plannedTotal = 0;
    for (const item of items) {
      plannedTotal += this.parseQty(
        quantities[item.key] ?? defaultQty,
        `qty:${item.key}`,
      );
    }
    if (plannedTotal > MAX_TOTAL_LABELS) {
      throw new ValidationError(
        `TOTAL_LABELS_EXCEEDED:actual=${plannedTotal},max=${MAX_TOTAL_LABELS}`,
      );
    }

    const labels: ProductLocationLabelData[] = [];
    for (const item of items) {
      const qty = this.parseQty(
        quantities[item.key] ?? defaultQty,
        `qty:${item.key}`,
      );
      if (
        (item.barcode == null || item.barcode.trim() === "") &&
        item.reference.trim() === ""
      ) {
        throw new ValidationError(`BARCODE_AND_REFERENCE_EMPTY:${item.key}`);
      }
      const label = this.toLabelData(item);
      for (let i = 0; i < qty; i += 1) labels.push(label);
    }

    return {
      labels,
      items,
      totalLabels: plannedTotal,
      selectionCount: items.length,
      changes: resolved.changes,
      missingKeys,
      sortField,
      sortDirection,
    };
  }

  quantityFromStock(qty: number): {
    labelQuantity: number;
    capped: boolean;
    zeroStock: boolean;
  } {
    if (!Number.isFinite(qty) || qty <= 0) {
      return { labelQuantity: 1, capped: false, zeroStock: true };
    }
    const n = Math.floor(qty);
    if (n > MAX_LABEL_QTY) {
      return { labelQuantity: MAX_LABEL_QTY, capped: true, zeroStock: false };
    }
    return { labelQuantity: n, capped: false, zeroStock: false };
  }

  recordJob(input: {
    templateId: string;
    outputMode: "single_label" | "a4_sheet";
    selectionCount: number;
    labelCount: number;
    result: "exported" | "printed" | "cancelled" | "failed";
    createdBy?: string | null;
    remark?: string | null;
  }): LabelPrintJobRow {
    if (input.result === "cancelled") {
      // Spec: cancel should not record success; still allow optional audit skip.
      throw new ValidationError("CANCELLED_NOT_RECORDED");
    }
    const day = dayStamp();
    const ts = nowIso();
    const jobNo = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO label_print_job_sequences (day, last_seq)
           VALUES (?, 1)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const seq = (
        this.db
          .prepare(
            `SELECT last_seq AS s FROM label_print_job_sequences WHERE day = ?`,
          )
          .get(day) as { s: number }
      ).s;
      return `LBL-${day}-${String(seq).padStart(4, "0")}`;
    })();

    const result = this.db
      .prepare(
        `INSERT INTO label_print_jobs (
           job_no, created_at, template_id, output_mode,
           selection_count, label_count, result, created_by, remark
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        jobNo,
        ts,
        input.templateId,
        input.outputMode,
        input.selectionCount,
        input.labelCount,
        input.result,
        input.createdBy ?? null,
        input.remark ?? null,
      );

    return this.getJob(Number(result.lastInsertRowid))!;
  }

  listJobsPage(input: {
    page?: number;
    pageSize?: number;
  }): {
    page: number;
    pageSize: number;
    totalRows: number;
    pageCount: number;
    rows: LabelPrintJobRow[];
  } {
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 50));
    const page = Math.max(1, input.page ?? 1);
    const totalRows = (
      this.db.prepare(`SELECT COUNT(*) AS c FROM label_print_jobs`).get() as {
        c: number;
      }
    ).c;
    const pageCount = Math.max(1, Math.ceil(totalRows / pageSize));
    const safePage = Math.min(page, pageCount);
    const offset = (safePage - 1) * pageSize;
    const rows = this.db
      .prepare(
        `SELECT * FROM label_print_jobs
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(pageSize, offset) as LabelPrintJobRow[];
    return { page: safePage, pageSize, totalRows, pageCount, rows };
  }

  private getJob(id: number): LabelPrintJobRow | undefined {
    return this.db
      .prepare(`SELECT * FROM label_print_jobs WHERE id = ?`)
      .get(id) as LabelPrintJobRow | undefined;
  }

  private resolveKeys(keys: string[]): ResolveSelectionResult {
    const items: ProductLocationLabelItem[] = [];
    const missingKeys: string[] = [];
    for (const key of keys) {
      const item = this.loadKey(key);
      if (!item) missingKeys.push(key);
      else items.push(item);
    }
    if (missingKeys.length > 0) {
      throw new ValidationError(
        `PRODUCT_LOCATION_MISSING:${missingKeys.slice(0, 10).join(",")}`,
      );
    }
    return {
      items,
      selectionCount: items.length,
      missingKeys: [],
      changes: [],
    };
  }

  private loadKey(key: string): ProductLocationLabelItem | null {
    let parsed: ReturnType<typeof parsePlKey>;
    try {
      parsed = parsePlKey(key);
    } catch {
      return null;
    }
    const batch = normalizeBatchNo(parsed.batchNo);
    const row = this.db
      .prepare(
        `SELECT
           pl.product_id, pl.location_id, pl.batch_no, pl.quantity,
           p.reference, p.barcode, p.name AS product_name,
           w.id AS warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
           l.location_code, l.aisle, l.status AS location_status
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         JOIN locations l ON l.id = pl.location_id
         JOIN warehouses w ON w.id = l.warehouse_id
         WHERE pl.product_id = ?
           AND pl.location_id = ?
           AND (
             (? IS NULL AND (pl.batch_no IS NULL OR trim(pl.batch_no) = ''))
             OR pl.batch_no = ?
           )`,
      )
      .get(parsed.productId, parsed.locationId, batch, batch) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapItem(row) : null;
  }

  private toLabelData(item: ProductLocationLabelItem): ProductLocationLabelData {
    const loc = this.db
      .prepare(
        `SELECT zone, level, position FROM locations WHERE id = ?`,
      )
      .get(item.locationId) as
      | { zone: number; level: number; position: number }
      | undefined;
    return {
      type: "product_location",
      productId: item.productId,
      reference: item.reference,
      barcode: item.barcode,
      productName: item.productName,
      locationId: item.locationId,
      locationCode: item.locationCode,
      warehouseCode: item.warehouseCode,
      aisle: item.aisle,
      zone: loc?.zone ?? 0,
      level: loc?.level ?? 0,
      position: loc?.position ?? 0,
      quantity: item.quantity,
      batchNo: item.batchNo,
    };
  }

  private mapItem(row: Record<string, unknown>): ProductLocationLabelItem {
    const batchNo = normalizeBatchNo(
      (row.batch_no as string | null) ?? null,
    );
    const productId = row.product_id as number;
    const locationId = row.location_id as number;
    return {
      key: makePlKey(productId, locationId, batchNo),
      productId,
      locationId,
      batchNo,
      reference: row.reference as string,
      barcode: (row.barcode as string | null) ?? null,
      productName: row.product_name as string,
      warehouseId: row.warehouse_id as number,
      warehouseCode: row.warehouse_code as string,
      warehouseName: row.warehouse_name as string,
      locationCode: row.location_code as string,
      aisle: row.aisle as string,
      quantity: Number(row.quantity),
      locationStatus: row.location_status as string,
    };
  }

  private buildWhere(filter: LocationLabelFilter): {
    whereSql: string;
    params: unknown[];
  } {
    const where: string[] = ["1=1"];
    const params: unknown[] = [];
    if (filter.activeOnly !== false) {
      where.push(`l.status = 'active'`);
    }
    if (!filter.includeZeroQty) {
      where.push(`pl.quantity > 0`);
    }
    if (filter.warehouseId != null) {
      where.push(`l.warehouse_id = ?`);
      params.push(filter.warehouseId);
    }
    if (filter.aisle) {
      where.push(`l.aisle = ?`);
      params.push(filter.aisle);
    }
    if (filter.locationCode) {
      where.push(`l.location_code LIKE ?`);
      params.push(`%${filter.locationCode}%`);
    }
    if (filter.reference) {
      where.push(`p.reference LIKE ?`);
      params.push(`%${filter.reference}%`);
    }
    if (filter.barcode) {
      where.push(`p.barcode LIKE ?`);
      params.push(`%${filter.barcode}%`);
    }
    if (filter.batch) {
      const b = normalizeBatchNo(filter.batch);
      if (b == null) {
        where.push(`(pl.batch_no IS NULL OR trim(pl.batch_no) = '')`);
      } else {
        where.push(`pl.batch_no = ?`);
        params.push(b);
      }
    }
    if (filter.query) {
      where.push(
        `(p.reference LIKE ? OR ifnull(p.barcode,'') LIKE ? OR p.name LIKE ? OR l.location_code LIKE ?)`,
      );
      const q = `%${filter.query}%`;
      params.push(q, q, q, q);
    }
    if (filter.productIds && filter.productIds.length > 0) {
      where.push(
        `pl.product_id IN (${filter.productIds.map(() => "?").join(",")})`,
      );
      params.push(...filter.productIds);
    }
    return { whereSql: where.join(" AND "), params };
  }

  private orderSql(sort: string): string {
    switch (sort) {
      case "product":
        return `ORDER BY p.reference ASC, w.code ASC, l.location_code ASC, ifnull(pl.batch_no,'') ASC`;
      case "warehouse":
        return `ORDER BY w.code ASC, l.location_code ASC, p.reference ASC, ifnull(pl.batch_no,'') ASC`;
      case "added":
        return `ORDER BY pl.id ASC`;
      case "location":
      default:
        return `ORDER BY w.code ASC, l.location_code ASC, p.reference ASC, ifnull(pl.batch_no,'') ASC`;
    }
  }

  private parseQty(raw: unknown, label: string): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      !Number.isFinite(raw)
    ) {
      throw new ValidationError(`INVALID_QUANTITY:${label}`);
    }
    if (raw < 1 || raw > MAX_LABEL_QTY) {
      throw new ValidationError(`INVALID_QUANTITY:${label}`);
    }
    return raw;
  }
}
