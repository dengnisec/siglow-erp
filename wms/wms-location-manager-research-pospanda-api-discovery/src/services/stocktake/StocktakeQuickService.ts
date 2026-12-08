import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import { escapeCsvField } from "../audit/auditCsv.js";
import {
  buildProductRevisionToken,
  emptyProductRevisionToken,
  type ProductStockRelationFingerprint,
} from "./quickRevisionToken.js";
import { StocktakeService, STOCKTAKE_PAGE_SIZE } from "./StocktakeService.js";
import type { StocktakeOrder } from "./stocktakeTypes.js";
import type {
  CreateDetailedReviewInput,
  CreateDetailedReviewResult,
  QuickEntriesPage,
  QuickEntryView,
  QuickOverview,
  QuickOrderDetail,
  QuickScanInput,
  QuickScanResult,
  QuickSummaryFilter,
  QuickSummaryPage,
  QuickSummaryRow,
  QuickSummaryStatus,
} from "./stocktakeQuickTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

const MAX_ENTRY_QTY = 999_999;

export class StocktakeQuickService {
  private readonly stocktake: StocktakeService;

  constructor(private readonly db: SqliteDatabase) {
    this.stocktake = new StocktakeService(db);
  }

  requireQuick(order: StocktakeOrder): void {
    if (order.count_mode !== "quick") {
      throw new ValidationError("DETAILED_MODE_USE_DETAILED_API");
    }
  }

  start(id: number): QuickOrderDetail {
    const run = this.db.transaction(() => {
      const order = this.stocktake.getOrder(id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      this.requireQuick(order);
      if (order.status !== "draft") {
        throw new ValidationError("ORDER_STATUS_INVALID");
      }

      const locationIds = this.stocktake.resolveScopeLocationIds(order);
      if (locationIds.length === 0) {
        throw new ValidationError("SCOPE_EMPTY");
      }

      const byProduct = this.loadScopedRelationsByProduct(locationIds);
      const ts = nowIso();
      const insert = this.db.prepare(
        `INSERT INTO stocktake_quick_snapshot (
           stocktake_order_id, product_id, snapshot_quantity,
           snapshot_revision_token, created_at
         ) VALUES (?, ?, ?, ?, ?)`,
      );

      for (const [productId, relations] of byProduct) {
        const qty = relations.reduce((s, r) => s + r.quantity, 0);
        insert.run(
          id,
          productId,
          qty,
          buildProductRevisionToken(relations),
          ts,
        );
      }

      const result = this.db
        .prepare(
          `UPDATE stocktake_orders
           SET status = 'counting', started_at = ?, updated_at = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(ts, ts, id);
      if (result.changes === 0) {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }
    });
    run();
    return this.getDetail(id);
  }

  scan(input: QuickScanInput): QuickScanResult {
    const order = this.stocktake.getOrder(input.orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(order);
    if (order.status !== "counting") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }

    const barcode = this.normalizeBarcode(input.barcode);
    const product = this.resolveUniqueProductByBarcode(barcode);
    const quantity = this.parseEntryQuantity(input.quantity);

    const run = this.db.transaction(() => {
      const ts = input.scannedAt?.trim() || nowIso();
      const result = this.db
        .prepare(
          `INSERT INTO stocktake_quick_entries (
             stocktake_order_id, product_id, barcode, quantity,
             scanned_at, created_by, device_ref, remark,
             voided_at, voided_by, void_reason, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
        )
        .run(
          input.orderId,
          product.id,
          barcode,
          quantity,
          ts,
          input.createdBy ?? null,
          input.deviceRef ?? null,
          input.remark ?? null,
          nowIso(),
        );
      const entryId = Number(result.lastInsertRowid);
      this.db
        .prepare(
          `UPDATE stocktake_orders SET updated_at = ? WHERE id = ?`,
        )
        .run(nowIso(), input.orderId);
      return { entryId, scannedAt: ts };
    });

    const { entryId, scannedAt } = run();
    return {
      entryId,
      productId: product.id,
      reference: product.reference,
      barcode: product.barcode,
      productName: product.name,
      entryQuantity: quantity,
      accumulatedQuantity: this.accumulatedForProduct(
        input.orderId,
        product.id,
      ),
      scannedAt,
    };
  }

  voidEntry(
    orderId: number,
    entryId: number,
    input?: { voidedBy?: string | null; voidReason?: string | null },
  ): QuickEntryView {
    const order = this.stocktake.getOrder(orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(order);
    if (order.status !== "counting") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }

    const entry = this.db
      .prepare(
        `SELECT id, voided_at FROM stocktake_quick_entries
         WHERE id = ? AND stocktake_order_id = ?`,
      )
      .get(entryId, orderId) as
      | { id: number; voided_at: string | null }
      | undefined;
    if (!entry) throw new ValidationError("ENTRY_NOT_FOUND");
    if (entry.voided_at) throw new ValidationError("ENTRY_ALREADY_VOIDED");

    this.db
      .prepare(
        `UPDATE stocktake_quick_entries
         SET voided_at = ?, voided_by = ?, void_reason = ?
         WHERE id = ?`,
      )
      .run(
        nowIso(),
        input?.voidedBy ?? null,
        input?.voidReason ?? null,
        entryId,
      );
    this.db
      .prepare(`UPDATE stocktake_orders SET updated_at = ? WHERE id = ?`)
      .run(nowIso(), orderId);

    const row = this.db
      .prepare(
        `SELECT
           e.*,
           p.reference AS product_reference,
           p.name AS product_name,
           p.barcode AS product_barcode
         FROM stocktake_quick_entries e
         JOIN products p ON p.id = e.product_id
         WHERE e.id = ?`,
      )
      .get(entryId) as Record<string, unknown>;
    return this.mapEntryView(
      row,
      this.accumulatedForProduct(orderId, row.product_id as number),
    );
  }

  listEntriesPage(input: {
    orderId: number;
    page?: number;
    pageSize?: number;
    barcode?: string;
    reference?: string;
    scannedFrom?: string;
    scannedTo?: string;
    voided?: "all" | "active" | "voided";
  }): QuickEntriesPage {
    const order = this.stocktake.getOrder(input.orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(order);

    const pageSize = Math.min(
      Math.max(1, input.pageSize ?? STOCKTAKE_PAGE_SIZE),
      500,
    );
    const page = Math.max(1, input.page ?? 1);

    const where: string[] = ["e.stocktake_order_id = ?"];
    const params: unknown[] = [input.orderId];

    const barcode = input.barcode?.trim();
    if (barcode) {
      where.push("e.barcode = ?");
      params.push(barcode);
    }
    const reference = input.reference?.trim();
    if (reference) {
      where.push("p.reference = ?");
      params.push(reference);
    }
    const scannedFrom = input.scannedFrom?.trim();
    if (scannedFrom) {
      where.push("e.scanned_at >= ?");
      params.push(scannedFrom);
    }
    const scannedTo = input.scannedTo?.trim();
    if (scannedTo) {
      where.push("e.scanned_at <= ?");
      params.push(scannedTo);
    }
    const voided = input.voided ?? "all";
    if (voided === "active") {
      where.push("e.voided_at IS NULL");
    } else if (voided === "voided") {
      where.push("e.voided_at IS NOT NULL");
    }

    const whereSql = where.join(" AND ");
    const totalRows = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c
           FROM stocktake_quick_entries e
           JOIN products p ON p.id = e.product_id
           WHERE ${whereSql}`,
        )
        .get(...params) as { c: number }
    ).c;
    const pageCount = Math.max(1, Math.ceil(totalRows / pageSize));
    const safePage = Math.min(page, pageCount);
    const offset = (safePage - 1) * pageSize;

    const rows = this.db
      .prepare(
        `SELECT
           e.*,
           p.reference AS product_reference,
           p.name AS product_name,
           p.barcode AS product_barcode
         FROM stocktake_quick_entries e
         JOIN products p ON p.id = e.product_id
         WHERE ${whereSql}
         ORDER BY e.scanned_at DESC, e.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as Record<string, unknown>[];

    const productIds = [
      ...new Set(rows.map((r) => r.product_id as number)),
    ];
    const accMap = this.batchAccumulatedForProducts(input.orderId, productIds);

    return {
      page: safePage,
      pageSize,
      totalRows,
      pageCount,
      rows: rows.map((r) =>
        this.mapEntryView(
          r,
          accMap.get(r.product_id as number) ?? 0,
        ),
      ),
    };
  }

  getOverview(orderId: number): QuickOverview {
    const rows = this.buildSummaryRows(orderId);
    const entryStats = this.db
      .prepare(
        `SELECT
           COUNT(*) AS entry_count,
           COALESCE(SUM(CASE WHEN voided_at IS NULL THEN quantity ELSE 0 END), 0) AS counted_total
         FROM stocktake_quick_entries
         WHERE stocktake_order_id = ?`,
      )
      .get(orderId) as { entry_count: number; counted_total: number };

    let scanned = 0;
    let unscanned = 0;
    let match = 0;
    let surplus = 0;
    let shortage = 0;
    let unexpected = 0;
    let changed = 0;
    let needsReview = 0;
    for (const r of rows) {
      if (r.scanCount > 0) scanned += 1;
      if (r.status === "unscanned") unscanned += 1;
      if (r.status === "match") match += 1;
      if (r.status === "surplus") surplus += 1;
      if (r.status === "shortage") shortage += 1;
      if (r.status === "unexpected") unexpected += 1;
      if (r.status === "changed_during_count") changed += 1;
      if (r.reviewRequired) needsReview += 1;
    }

    return {
      productCount: rows.length,
      scannedProductCount: scanned,
      unscannedProductCount: unscanned,
      matchCount: match,
      surplusCount: surplus,
      shortageCount: shortage,
      unexpectedCount: unexpected,
      changedCount: changed,
      needsReviewCount: needsReview,
      entryCount: entryStats.entry_count,
      countedTotalQty: Number(entryStats.counted_total),
    };
  }

  listSummaryPage(input: {
    orderId: number;
    page?: number;
    pageSize?: number;
    filter?: QuickSummaryFilter;
    query?: string;
  }): QuickSummaryPage {
    const order = this.stocktake.getOrder(input.orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(order);

    const filter = input.filter ?? "all";
    const query = (input.query ?? "").trim().toLowerCase();
    const allRows = this.buildSummaryRows(input.orderId);
    let rows = allRows;

    if (query) {
      rows = rows.filter(
        (r) =>
          r.reference.toLowerCase().includes(query) ||
          (r.barcode ?? "").toLowerCase().includes(query) ||
          r.productName.toLowerCase().includes(query),
      );
    }

    rows = rows.filter((r) => this.matchesFilter(r, filter));
    const filteredTotal = rows.length;
    const totalRows = allRows.length;
    const pageSize = Math.min(
      Math.max(1, input.pageSize ?? STOCKTAKE_PAGE_SIZE),
      500,
    );
    const pageCount = Math.max(1, Math.ceil(filteredTotal / pageSize));
    const page = Math.min(Math.max(1, input.page ?? 1), pageCount);
    const start = (page - 1) * pageSize;

    return {
      page,
      pageSize,
      totalRows,
      filteredTotal,
      pageCount,
      filter,
      query: input.query ?? "",
      rows: rows.slice(start, start + pageSize),
    };
  }

  enterReview(id: number): QuickOrderDetail {
    const order = this.stocktake.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(order);
    if (order.status !== "counting") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }

    const result = this.db
      .prepare(
        `UPDATE stocktake_orders
         SET status = 'review', updated_at = ?
         WHERE id = ? AND status = 'counting'`,
      )
      .run(nowIso(), id);
    if (result.changes === 0) {
      throw new ValidationError("ORDER_STATUS_CHANGED");
    }
    return this.getDetail(id);
  }

  complete(id: number): QuickOrderDetail {
    const run = this.db.transaction(() => {
      const order = this.stocktake.getOrder(id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      this.requireQuick(order);
      if (order.status === "completed") {
        throw new ValidationError("ORDER_ALREADY_COMPLETED");
      }
      if (order.status !== "review") {
        throw new ValidationError("ORDER_STATUS_INVALID");
      }
      const ts = nowIso();
      const result = this.db
        .prepare(
          `UPDATE stocktake_orders
           SET status = 'completed', completed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'review'`,
        )
        .run(ts, ts, id);
      if (result.changes === 0) {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }
    });
    run();
    // Intentionally no InventoryService / inventory_transactions / emit.
    return this.getDetail(id);
  }

  createDetailedReview(
    input: CreateDetailedReviewInput,
  ): CreateDetailedReviewResult {
    const quick = this.stocktake.getOrder(input.quickOrderId);
    if (!quick) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(quick);
    if (quick.status !== "review" && quick.status !== "completed") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }

    // Idempotent: same quick order must not spawn duplicate detailed reviews.
    const existingDetailed = this.db
      .prepare(
        `SELECT id FROM stocktake_orders
         WHERE count_mode = 'detailed'
           AND source_type = 'quick_stocktake'
           AND source_ref = ?
         ORDER BY id ASC
         LIMIT 1`,
      )
      .get(quick.order_no) as { id: number } | undefined;
    if (existingDetailed) {
      const existingOrder = this.stocktake.getOrder(existingDetailed.id)!;
      const countRow = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_items WHERE stocktake_order_id = ?`,
        )
        .get(existingDetailed.id) as { c: number };
      const locIds = this.stocktake.resolveScopeLocationIds(existingOrder);
      return {
        detailedOrder: existingOrder,
        locationCount: locIds.length,
        itemCount: Number(countRow.c),
      };
    }

    const productIds = [
      ...new Set(
        input.productIds.filter(
          (id) => typeof id === "number" && Number.isInteger(id) && id > 0,
        ),
      ),
    ];
    if (productIds.length === 0) {
      throw new ValidationError("PRODUCTS_REQUIRED");
    }

    const scopeLocations = this.stocktake.resolveScopeLocationIds(quick);
    if (scopeLocations.length === 0) {
      throw new ValidationError("SCOPE_EMPTY");
    }

    const phLoc = scopeLocations.map(() => "?").join(",");
    const phProd = productIds.map(() => "?").join(",");
    const locationRows = this.db
      .prepare(
        `SELECT DISTINCT pl.location_id AS id
         FROM product_locations pl
         WHERE pl.location_id IN (${phLoc})
           AND pl.product_id IN (${phProd})`,
      )
      .all(...scopeLocations, ...productIds) as Array<{ id: number }>;
    const locationIds = locationRows.map((r) => r.id);
    if (locationIds.length === 0) {
      throw new ValidationError("NO_LOCATIONS_FOR_PRODUCTS");
    }

    const detailed = this.stocktake.createOrder({
      warehouseId: quick.warehouse_id,
      scopeType: "locations",
      locationIds,
      remark:
        input.remark ??
        `Fine review from quick ${quick.order_no}`,
      createdBy: input.createdBy ?? null,
      countMode: "detailed",
      sourceType: "quick_stocktake",
      sourceRef: quick.order_no,
    });

    // Start with only selected products' relations — same DB transaction as create
    // is not available after createOrder commits; wrap item insert+status carefully.
    try {
      const run = this.db.transaction(() => {
        const order = this.stocktake.getOrder(detailed.id)!;
        const locIds = this.stocktake.resolveScopeLocationIds(order);
        const phL = locIds.map(() => "?").join(",");
        const phP = productIds.map(() => "?").join(",");
        const rows = this.db
          .prepare(
            `SELECT pl.product_id, pl.location_id, pl.batch_no, pl.quantity, pl.revision
             FROM product_locations pl
             JOIN locations l ON l.id = pl.location_id
             WHERE pl.location_id IN (${phL})
               AND pl.product_id IN (${phP})
               AND l.status = 'active'
             ORDER BY pl.id`,
          )
          .all(...locIds, ...productIds) as Array<{
          product_id: number;
          location_id: number;
          batch_no: string | null;
          quantity: number;
          revision: number;
        }>;

        const ts = nowIso();
        const insert = this.db.prepare(
          `INSERT INTO stocktake_items (
             stocktake_order_id, product_id, location_id, batch_no,
             snapshot_quantity, counted_quantity, difference_quantity,
             snapshot_revision, remark, counted_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, ?, ?)`,
        );
        for (const row of rows) {
          insert.run(
            detailed.id,
            row.product_id,
            row.location_id,
            row.batch_no,
            row.quantity,
            row.revision,
            ts,
            ts,
          );
        }
        this.db
          .prepare(
            `UPDATE stocktake_orders
             SET status = 'counting', started_at = ?, updated_at = ?
             WHERE id = ? AND status = 'draft'`,
          )
          .run(ts, ts, detailed.id);
      });
      run();
    } catch (error) {
      // Roll back orphan detailed order if item snapshot failed mid-way.
      this.db
        .prepare(`DELETE FROM stocktake_orders WHERE id = ?`)
        .run(detailed.id);
      throw error;
    }

    const items = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_items WHERE stocktake_order_id = ?`,
        )
        .get(detailed.id) as { c: number }
    ).c;

    return {
      detailedOrder: this.stocktake.getOrder(detailed.id)!,
      locationCount: locationIds.length,
      itemCount: items,
    };
  }

  getDetail(id: number): QuickOrderDetail {
    const base = this.stocktake.getDetail(id);
    if (!base) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(base.order);
    return {
      ...base,
      overview: this.getOverview(id),
    };
  }

  buildEntriesCsv(orderId: number): string {
    const order = this.stocktake.getOrder(orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(order);

    const rows = this.db
      .prepare(
        `SELECT
           e.*,
           p.reference AS product_reference,
           p.name AS product_name
         FROM stocktake_quick_entries e
         JOIN products p ON p.id = e.product_id
         WHERE e.stocktake_order_id = ?
         ORDER BY e.scanned_at ASC, e.id ASC`,
      )
      .all(orderId) as Record<string, unknown>[];

    const header = [
      "Stocktake No",
      "Scan Time",
      "Reference",
      "Barcode",
      "Product Name",
      "Entry Quantity",
      "Accumulated Quantity",
      "Operator",
      "Voided",
      "Void Reason",
    ];
    const lines = [header.map(escapeCsvField).join(",")];
    const running = new Map<number, number>();
    for (const row of rows) {
      const productId = row.product_id as number;
      const voided = row.voided_at != null;
      const qty = row.quantity as number;
      if (!voided) {
        running.set(productId, (running.get(productId) ?? 0) + qty);
      }
      const acc = running.get(productId) ?? 0;
      lines.push(
        [
          order.order_no,
          row.scanned_at,
          row.product_reference,
          row.barcode,
          row.product_name,
          qty,
          acc,
          row.created_by ?? "",
          voided ? "Y" : "N",
          row.void_reason ?? "",
        ]
          .map((v) => escapeCsvField(String(v)))
          .join(","),
      );
    }
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  buildSummaryCsv(orderId: number): string {
    const order = this.stocktake.getOrder(orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    this.requireQuick(order);
    const rows = this.buildSummaryRows(orderId);
    const header = [
      "Stocktake No",
      "Reference",
      "Barcode",
      "Product Name",
      "Snapshot Quantity",
      "Current Quantity",
      "Counted Quantity",
      "Difference",
      "Scan Count",
      "Last Scan Time",
      "Inventory Changed During Count",
      "Status",
      "Review Required",
    ];
    const lines = [header.map(escapeCsvField).join(",")];
    for (const r of rows) {
      lines.push(
        [
          order.order_no,
          r.reference,
          r.barcode ?? "",
          r.productName,
          r.snapshotQuantity,
          r.currentQuantity,
          r.countedQuantity,
          r.difference,
          r.scanCount,
          r.lastScanTime ?? "",
          r.inventoryChangedDuringCount ? "Y" : "N",
          r.status,
          r.reviewRequired ? "Y" : "N",
        ]
          .map((v) => escapeCsvField(String(v)))
          .join(","),
      );
    }
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  private buildSummaryRows(orderId: number): QuickSummaryRow[] {
    const order = this.stocktake.getOrder(orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    const locationIds = this.stocktake.resolveScopeLocationIds(order);
    const liveByProduct = this.loadScopedRelationsByProduct(locationIds);

    const snapshots = this.db
      .prepare(
        `SELECT s.*, p.reference, p.barcode, p.name
         FROM stocktake_quick_snapshot s
         JOIN products p ON p.id = s.product_id
         WHERE s.stocktake_order_id = ?`,
      )
      .all(orderId) as Array<{
      product_id: number;
      snapshot_quantity: number;
      snapshot_revision_token: string;
      reference: string;
      barcode: string | null;
      name: string;
    }>;

    const counted = this.db
      .prepare(
        `SELECT
           product_id,
           COALESCE(SUM(quantity), 0) AS counted_qty,
           COUNT(*) AS scan_count,
           MAX(scanned_at) AS last_scan
         FROM stocktake_quick_entries
         WHERE stocktake_order_id = ? AND voided_at IS NULL
         GROUP BY product_id`,
      )
      .all(orderId) as Array<{
      product_id: number;
      counted_qty: number;
      scan_count: number;
      last_scan: string;
    }>;
    const countedMap = new Map(
      counted.map((c) => [
        c.product_id,
        {
          qty: Number(c.counted_qty),
          scans: Number(c.scan_count),
          last: c.last_scan,
        },
      ]),
    );

    const snapshotMap = new Map(
      snapshots.map((s) => [s.product_id, s] as const),
    );
    const productIds = new Set<number>([
      ...snapshotMap.keys(),
      ...countedMap.keys(),
    ]);

    const rows: QuickSummaryRow[] = [];
    for (const productId of productIds) {
      const snap = snapshotMap.get(productId);
      const count = countedMap.get(productId);
      const liveRelations = liveByProduct.get(productId) ?? [];
      const currentQty = liveRelations.reduce((s, r) => s + r.quantity, 0);
      const currentToken =
        liveRelations.length === 0
          ? emptyProductRevisionToken()
          : buildProductRevisionToken(liveRelations);
      const snapshotQty = snap?.snapshot_quantity ?? 0;
      const snapshotToken =
        snap?.snapshot_revision_token ?? emptyProductRevisionToken();
      const countedQty = count?.qty ?? 0;
      const scanCount = count?.scans ?? 0;
      const changed = snapshotToken !== currentToken;

      let reference = snap?.reference;
      let barcode = snap?.barcode ?? null;
      let productName = snap?.name;
      if (!reference) {
        const p = this.db
          .prepare(`SELECT reference, barcode, name FROM products WHERE id = ?`)
          .get(productId) as
          | { reference: string; barcode: string | null; name: string }
          | undefined;
        reference = p?.reference ?? String(productId);
        barcode = p?.barcode ?? null;
        productName = p?.name ?? "";
      }

      const status = this.classifyStatus({
        snapshotQty,
        countedQty,
        scanCount,
        changed,
      });
      const reviewRequired =
        status === "surplus" ||
        status === "shortage" ||
        status === "unscanned" ||
        status === "unexpected" ||
        status === "changed_during_count";

      rows.push({
        productId,
        reference: reference!,
        barcode,
        productName: productName!,
        snapshotQuantity: snapshotQty,
        currentQuantity: currentQty,
        countedQuantity: countedQty,
        difference: countedQty - snapshotQty,
        scanCount,
        lastScanTime: count?.last ?? null,
        snapshotRevisionToken: snapshotToken,
        currentRevisionToken: currentToken,
        inventoryChangedDuringCount: changed,
        status,
        reviewRequired,
      });
    }

    rows.sort((a, b) =>
      a.reference.localeCompare(b.reference, undefined, {
        sensitivity: "base",
      }),
    );
    return rows;
  }

  private classifyStatus(input: {
    snapshotQty: number;
    countedQty: number;
    scanCount: number;
    changed: boolean;
  }): QuickSummaryStatus {
    if (input.changed) return "changed_during_count";
    if (input.scanCount === 0 && input.snapshotQty > 0) return "unscanned";
    if (input.scanCount > 0 && input.snapshotQty === 0) return "unexpected";
    if (input.scanCount === 0 && input.snapshotQty === 0) return "match";
    const diff = input.countedQty - input.snapshotQty;
    if (diff === 0) return "match";
    if (diff > 0) return "surplus";
    return "shortage";
  }

  private matchesFilter(
    row: QuickSummaryRow,
    filter: QuickSummaryFilter,
  ): boolean {
    switch (filter) {
      case "all":
        return true;
      case "scanned":
        return row.scanCount > 0;
      case "unscanned":
        return row.status === "unscanned";
      case "match":
        return row.status === "match";
      case "surplus":
        return row.status === "surplus";
      case "shortage":
        return row.status === "shortage";
      case "unexpected":
        return row.status === "unexpected";
      case "changed_during_count":
        return row.status === "changed_during_count";
      case "needs_review":
        return row.reviewRequired;
      default:
        return true;
    }
  }

  private loadScopedRelationsByProduct(
    locationIds: number[],
  ): Map<number, ProductStockRelationFingerprint[]> {
    const map = new Map<number, ProductStockRelationFingerprint[]>();
    if (locationIds.length === 0) return map;
    const ph = locationIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT product_id, location_id, batch_no, quantity, revision
         FROM product_locations
         WHERE location_id IN (${ph})
         ORDER BY product_id, location_id, ifnull(batch_no, ''), id`,
      )
      .all(...locationIds) as Array<{
      product_id: number;
      location_id: number;
      batch_no: string | null;
      quantity: number;
      revision: number;
    }>;
    for (const row of rows) {
      const list = map.get(row.product_id) ?? [];
      list.push({
        locationId: row.location_id,
        batchNo: row.batch_no,
        quantity: row.quantity,
        revision: row.revision,
      });
      map.set(row.product_id, list);
    }
    return map;
  }

  private accumulatedForProduct(orderId: number, productId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) AS q
         FROM stocktake_quick_entries
         WHERE stocktake_order_id = ?
           AND product_id = ?
           AND voided_at IS NULL`,
      )
      .get(orderId, productId) as { q: number };
    return Number(row.q);
  }

  private batchAccumulatedForProducts(
    orderId: number,
    productIds: number[],
  ): Map<number, number> {
    const map = new Map<number, number>();
    if (productIds.length === 0) return map;
    const ph = productIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT product_id, COALESCE(SUM(quantity), 0) AS q
         FROM stocktake_quick_entries
         WHERE stocktake_order_id = ?
           AND product_id IN (${ph})
           AND voided_at IS NULL
         GROUP BY product_id`,
      )
      .all(orderId, ...productIds) as Array<{ product_id: number; q: number }>;
    for (const id of productIds) map.set(id, 0);
    for (const row of rows) map.set(row.product_id, Number(row.q));
    return map;
  }

  private mapEntryView(
    row: Record<string, unknown>,
    accumulatedQuantity: number,
  ): QuickEntryView {
    const productId = row.product_id as number;
    return {
      id: row.id as number,
      stocktake_order_id: row.stocktake_order_id as number,
      product_id: productId,
      barcode: row.barcode as string,
      quantity: row.quantity as number,
      scanned_at: row.scanned_at as string,
      created_by: (row.created_by as string | null) ?? null,
      device_ref: (row.device_ref as string | null) ?? null,
      remark: (row.remark as string | null) ?? null,
      voided_at: (row.voided_at as string | null) ?? null,
      voided_by: (row.voided_by as string | null) ?? null,
      void_reason: (row.void_reason as string | null) ?? null,
      created_at: row.created_at as string,
      product_reference: row.product_reference as string,
      product_name: row.product_name as string,
      product_barcode: (row.product_barcode as string | null) ?? null,
      accumulated_quantity: accumulatedQuantity,
    };
  }

  private normalizeBarcode(raw: string): string {
    if (typeof raw !== "string") {
      throw new ValidationError("BARCODE_REQUIRED");
    }
    const barcode = raw.trim();
    if (barcode === "") throw new ValidationError("BARCODE_REQUIRED");
    return barcode;
  }

  private parseEntryQuantity(raw: number | undefined): number {
    const qty = raw === undefined ? 1 : raw;
    if (
      typeof qty !== "number" ||
      !Number.isInteger(qty) ||
      !Number.isFinite(qty)
    ) {
      throw new ValidationError("INVALID_QUANTITY");
    }
    if (qty <= 0) throw new ValidationError("INVALID_QUANTITY");
    if (qty > MAX_ENTRY_QTY) throw new ValidationError("QUANTITY_TOO_LARGE");
    return qty;
  }

  private resolveUniqueProductByBarcode(barcode: string): {
    id: number;
    reference: string;
    barcode: string | null;
    name: string;
  } {
    const primary = this.db
      .prepare(
        `SELECT id, reference, barcode, name
         FROM products
         WHERE barcode IS NOT NULL AND barcode = ?`,
      )
      .all(barcode) as Array<{
      id: number;
      reference: string;
      barcode: string | null;
      name: string;
    }>;

    const aliases = this.db
      .prepare(
        `SELECT p.id, p.reference, p.barcode, p.name
         FROM product_barcodes pb
         JOIN products p ON p.id = pb.product_id
         WHERE pb.barcode = ?`,
      )
      .all(barcode) as Array<{
      id: number;
      reference: string;
      barcode: string | null;
      name: string;
    }>;

    const byId = new Map<number, (typeof primary)[number]>();
    for (const row of primary) byId.set(row.id, row);
    for (const row of aliases) {
      if (!byId.has(row.id)) byId.set(row.id, row);
    }
    const rows = [...byId.values()];
    if (rows.length === 0) {
      throw new ValidationError("BARCODE_NOT_FOUND");
    }
    if (rows.length > 1) {
      throw new ValidationError(
        `BARCODE_AMBIGUOUS:${rows.map((r) => r.reference).join(",")}`,
      );
    }
    return rows[0]!;
  }
}
