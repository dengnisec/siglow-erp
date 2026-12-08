import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { ProductRepository } from "../../db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import type { Product } from "../../db/types.js";
import { IntegrationService } from "./IntegrationService.js";
import { compareRevisions, payloadHash } from "./integrationUtil.js";
import type { NormalizedSalesOrder, NormalizedSalesOrderLine } from "./adapters/erpOrderAdapterTypes.js";
import type {
  CancelLineInput,
  LineMatchStatus,
  ListStagingOrdersOptions,
  ManualReviewInput,
  StagingOrderPage,
  StagingOrderStatus,
  StagingOutboundOrder,
  StagingOutboundOrderDetail,
  StagingOutboundOrderLine,
  StagingUpsertResult,
  WarehouseMatchSource,
} from "./stagingOutboundTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 200;

function clampPageSize(size: number | undefined): number {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(size), MAX_PAGE_SIZE);
}

function mapOrder(row: Record<string, unknown>): StagingOutboundOrder {
  return {
    id: Number(row.id),
    order_no: String(row.order_no),
    source_id: Number(row.source_id),
    external_order_id: String(row.external_order_id),
    external_order_no: String(row.external_order_no),
    external_revision: (row.external_revision as string | null) ?? null,
    external_status: (row.external_status as string | null) ?? null,
    status: row.status as StagingOrderStatus,
    order_date: (row.order_date as string | null) ?? null,
    required_ship_date: (row.required_ship_date as string | null) ?? null,
    warehouse_id: row.warehouse_id == null ? null : Number(row.warehouse_id),
    warehouse_match_source: (row.warehouse_match_source as WarehouseMatchSource | null) ?? null,
    customer_code: (row.customer_code as string | null) ?? null,
    customer_name: (row.customer_name as string | null) ?? null,
    shipping_name: (row.shipping_name as string | null) ?? null,
    shipping_address_1: (row.shipping_address_1 as string | null) ?? null,
    shipping_address_2: (row.shipping_address_2 as string | null) ?? null,
    shipping_city: (row.shipping_city as string | null) ?? null,
    shipping_postcode: (row.shipping_postcode as string | null) ?? null,
    shipping_province: (row.shipping_province as string | null) ?? null,
    shipping_country: (row.shipping_country as string | null) ?? null,
    shipping_phone: (row.shipping_phone as string | null) ?? null,
    shipping_email: (row.shipping_email as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    payload_hash: String(row.payload_hash),
    first_import_job_id: row.first_import_job_id == null ? null : Number(row.first_import_job_id),
    last_import_job_id: row.last_import_job_id == null ? null : Number(row.last_import_job_id),
    first_imported_at: String(row.first_imported_at),
    last_imported_at: String(row.last_imported_at),
    reviewed_by: (row.reviewed_by as string | null) ?? null,
    reviewed_at: (row.reviewed_at as string | null) ?? null,
    review_reason: (row.review_reason as string | null) ?? null,
    internal_remark: (row.internal_remark as string | null) ?? null,
    promoted_at: (row.promoted_at as string | null) ?? null,
    promoted_by: (row.promoted_by as string | null) ?? null,
    promoted_outbound_order_id:
      row.promoted_outbound_order_id == null ? null : Number(row.promoted_outbound_order_id),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapLine(row: Record<string, unknown>): StagingOutboundOrderLine {
  return {
    id: Number(row.id),
    staging_order_id: Number(row.staging_order_id),
    external_line_id: String(row.external_line_id),
    line_no: Number(row.line_no),
    product_id: row.product_id == null ? null : Number(row.product_id),
    product_reference_snapshot: (row.product_reference_snapshot as string | null) ?? null,
    barcode_snapshot: (row.barcode_snapshot as string | null) ?? null,
    description_snapshot: (row.description_snapshot as string | null) ?? null,
    ordered_quantity: Number(row.ordered_quantity),
    unit_of_measure: (row.unit_of_measure as string | null) ?? null,
    match_status: row.match_status as LineMatchStatus,
    line_status: row.line_status as StagingOutboundOrderLine["line_status"],
    review_reason: (row.review_reason as string | null) ?? null,
    payload_hash: (row.payload_hash as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

interface ProductMatchResult {
  productId: number | null;
  matchStatus: LineMatchStatus;
}

interface WarehouseMatchResult {
  warehouseId: number | null;
  source: WarehouseMatchSource | null;
}

export interface UpsertFromNormalizedOrderInput {
  sourceId: number;
  jobId: number;
  order: NormalizedSalesOrder;
  sourceDefaultWarehouseId: number | null;
  /** Original ingest filename; kept for call-site compatibility. Filename is stored on ingest files, not notes. */
  importFilename?: string | null;
}

function orderNotesForImport(order: NormalizedSalesOrder): string | null {
  return order.notes;
}

/**
 * Stage 19.0: staging sales orders derived from ERP folder-CSV imports. Never creates formal
 * `outbound_orders`, never touches inventory, and never runs a promotion flow — `promoted` is a
 * reserved terminal status for a future stage. Reuses Stage 18.2 IntegrationService for
 * links/events/job counters so both write within the same per-order transaction.
 */
export class StagingOutboundService {
  private readonly integration: IntegrationService;
  private readonly products: ProductRepository;
  private readonly warehouses: WarehouseRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.integration = new IntegrationService(db);
    this.products = new ProductRepository(db);
    this.warehouses = new WarehouseRepository(db);
  }

  private allocateOrderNo(): string {
    const day = dayStamp();
    this.db
      .prepare(
        `INSERT INTO staging_outbound_order_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db
        .prepare(`SELECT last_seq AS s FROM staging_outbound_order_sequences WHERE day = ?`)
        .get(day) as { s: number }
    ).s;
    return `STGOUT-${day}-${String(seq).padStart(6, "0")}`;
  }

  getOrderById(id: number): StagingOutboundOrder | null {
    const row = this.db
      .prepare(`SELECT * FROM staging_outbound_orders WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapOrder(row) : null;
  }

  getOrderBySourceExternalId(sourceId: number, externalOrderId: string): StagingOutboundOrder | null {
    const row = this.db
      .prepare(`SELECT * FROM staging_outbound_orders WHERE source_id = ? AND external_order_id = ?`)
      .get(sourceId, externalOrderId) as Record<string, unknown> | undefined;
    return row ? mapOrder(row) : null;
  }

  getLines(orderId: number): StagingOutboundOrderLine[] {
    const rows = this.db
      .prepare(`SELECT * FROM staging_outbound_order_lines WHERE staging_order_id = ? ORDER BY line_no ASC`)
      .all(orderId) as Record<string, unknown>[];
    return rows.map(mapLine);
  }

  private getLineById(id: number): StagingOutboundOrderLine | null {
    const row = this.db
      .prepare(`SELECT * FROM staging_outbound_order_lines WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapLine(row) : null;
  }

  getOrderDetail(id: number): StagingOutboundOrderDetail | null {
    const order = this.getOrderById(id);
    if (!order) return null;
    return { ...order, lines: this.getLines(id) };
  }

  listOrders(options: ListStagingOrdersOptions = {}): StagingOrderPage {
    const size = clampPageSize(options.pageSize);
    const filter = options.filter ?? {};
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.sourceId != null) {
      clauses.push("source_id = ?");
      params.push(filter.sourceId);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.warehouseId != null) {
      clauses.push("warehouse_id = ?");
      params.push(filter.warehouseId);
    }
    if (filter.search?.trim()) {
      clauses.push("(order_no LIKE ? OR external_order_no LIKE ? OR customer_name LIKE ?)");
      const like = `%${filter.search.trim()}%`;
      params.push(like, like, like);
    }
    const cursor = options.cursor ?? null;
    if (cursor) {
      clauses.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM staging_outbound_orders ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, size + 1) as Record<string, unknown>[];
    const hasMore = rows.length > size;
    const pageRows = rows.slice(0, size).map(mapOrder);
    const nextCursor =
      pageRows.length > 0
        ? { createdAt: pageRows[pageRows.length - 1]!.created_at, id: pageRows[pageRows.length - 1]!.id }
        : null;
    return {
      rows: pageRows,
      page: 1,
      pageSize: size,
      totalRows: pageRows.length,
      pageCount: 1,
      nextCursor: hasMore ? nextCursor : null,
      hasMore,
    };
  }

  // ------------------------------------------------------------- matching

  private matchProduct(line: {
    productReference: string | null;
    barcode: string | null;
  }): ProductMatchResult {
    const ref = line.productReference?.trim() || null;
    const barcode = line.barcode?.trim() || null;
    let refProduct: Product | null = null;
    let barcodeProduct: Product | null = null;
    if (ref) {
      try {
        refProduct = this.products.findByReference(ref);
      } catch {
        refProduct = null;
      }
    }
    if (barcode) {
      try {
        barcodeProduct = this.products.findByBarcode(barcode);
      } catch {
        barcodeProduct = null;
      }
    }

    let product: Product | null = null;
    if (ref && barcode) {
      if (refProduct && barcodeProduct && refProduct.id !== barcodeProduct.id) {
        return { productId: null, matchStatus: "reference_barcode_conflict" };
      }
      product = refProduct ?? barcodeProduct;
    } else if (ref) {
      product = refProduct;
    } else if (barcode) {
      product = barcodeProduct;
    }

    if (!product) return { productId: null, matchStatus: "product_not_found" };
    if (product.is_active === 0) return { productId: null, matchStatus: "product_archived" };
    return { productId: product.id, matchStatus: "matched" };
  }

  private matchWarehouse(
    warehouseCode: string | null,
    sourceDefaultWarehouseId: number | null,
  ): WarehouseMatchResult {
    if (warehouseCode) {
      const wh = this.warehouses.findByCode(warehouseCode);
      if (wh) return { warehouseId: wh.id, source: "explicit" };
      return { warehouseId: null, source: null };
    }
    if (sourceDefaultWarehouseId) {
      const wh = this.warehouses.findById(sourceDefaultWarehouseId);
      if (wh) return { warehouseId: wh.id, source: "source_default" };
    }
    return { warehouseId: null, source: null };
  }

  private computeOrderStatus(
    matchStatuses: LineMatchStatus[],
    warehouseId: number | null,
  ): StagingOrderStatus {
    if (matchStatuses.length === 0) return "needs_review";
    if (matchStatuses.includes("reference_barcode_conflict")) return "conflict";
    if (warehouseId == null) return "needs_review";
    if (matchStatuses.some((s) => s === "product_not_found" || s === "product_archived" || s === "pending")) {
      return "needs_review";
    }
    return "ready";
  }

  // ---------------------------------------------------------------- upsert

  /** Per-order transaction: staging header+lines+external link+event+job counters together. */
  upsertFromNormalizedOrder(input: UpsertFromNormalizedOrderInput): StagingUpsertResult {
    const run = this.db.transaction(() => this.upsertInner(input));
    return run();
  }

  private upsertInner(input: UpsertFromNormalizedOrderInput): StagingUpsertResult {
    const { sourceId, jobId, order, sourceDefaultWarehouseId } = input;
    const hash = payloadHash(order.rawPayload);
    const existing = this.getOrderBySourceExternalId(sourceId, order.externalOrderId);

    if (order.mappedAction === "ignore") {
      this.integration.upsertExternalLink({
        sourceId,
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        externalRevision: order.externalRevision,
        externalStatus: order.externalStatus,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing?.id ?? null,
        payload: order.rawPayload,
        jobId,
        forcedSyncStatus: "ignored",
      });
      this.integration.appendEvent({
        integrationJobId: jobId,
        sourceId,
        eventType: "staging_order_ignored",
        status: "ignored",
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing?.id ?? null,
        payloadHash: hash,
      });
      return { outcome: "ignored", order: existing };
    }

    if (order.mappedAction === "cancel") {
      return this.applyCancel(sourceId, jobId, order, existing, hash);
    }

    if (!existing) {
      return this.createOrder(sourceId, jobId, order, sourceDefaultWarehouseId, hash);
    }
    return this.updateOrder(sourceId, jobId, order, existing, sourceDefaultWarehouseId, hash);
  }

  private insertLine(orderId: number, line: NormalizedSalesOrderLine, match: ProductMatchResult): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO staging_outbound_order_lines (
           staging_order_id, external_line_id, line_no, product_id,
           product_reference_snapshot, barcode_snapshot, description_snapshot,
           ordered_quantity, unit_of_measure, match_status, line_status,
           payload_hash, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        orderId,
        line.externalLineId,
        line.lineNo,
        match.productId,
        line.productReference,
        line.barcode,
        line.description,
        line.orderedQuantity,
        line.unitOfMeasure,
        match.matchStatus,
        payloadHash(line),
        now,
        now,
      );
  }

  private createOrder(
    sourceId: number,
    jobId: number,
    order: NormalizedSalesOrder,
    sourceDefaultWarehouseId: number | null,
    hash: string,
  ): StagingUpsertResult {
    const now = nowIso();
    const orderNo = this.allocateOrderNo();
    const warehouseMatch = this.matchWarehouse(order.warehouseCode, sourceDefaultWarehouseId);
    const lineMatches = order.lines.map((line) => ({ line, match: this.matchProduct(line) }));
    const status = this.computeOrderStatus(
      lineMatches.map((lm) => lm.match.matchStatus),
      warehouseMatch.warehouseId,
    );

    const result = this.db
      .prepare(
        `INSERT INTO staging_outbound_orders (
           order_no, source_id, external_order_id, external_order_no, external_revision,
           external_status, status, order_date, required_ship_date, warehouse_id,
           warehouse_match_source, customer_code, customer_name, shipping_name,
           shipping_address_1, shipping_address_2, shipping_city, shipping_postcode,
           shipping_province, shipping_country, shipping_phone, shipping_email, notes,
           payload_hash, first_import_job_id, last_import_job_id, first_imported_at,
           last_imported_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        orderNo,
        sourceId,
        order.externalOrderId,
        order.externalOrderNo,
        order.externalRevision,
        order.externalStatus,
        status,
        order.orderDate,
        order.requiredShipDate,
        warehouseMatch.warehouseId,
        warehouseMatch.source,
        order.customerCode,
        order.customerName,
        order.shippingName,
        order.shippingAddress1,
        order.shippingAddress2,
        order.shippingCity,
        order.shippingPostcode,
        order.shippingProvince,
        order.shippingCountry,
        order.shippingPhone,
        order.shippingEmail,
        orderNotesForImport(order),
        hash,
        jobId,
        jobId,
        now,
        now,
        now,
        now,
      );
    const orderId = Number(result.lastInsertRowid);
    for (const { line, match } of lineMatches) {
      this.insertLine(orderId, line, match);
    }

    const link = this.integration.upsertExternalLink({
      sourceId,
      externalEntityType: "sales_order",
      externalEntityId: order.externalOrderId,
      externalRevision: order.externalRevision,
      externalStatus: order.externalStatus,
      wmsEntityType: "staging_outbound_order",
      wmsEntityId: orderId,
      payload: order.rawPayload,
      jobId,
    });
    this.integration.appendEvent({
      integrationJobId: jobId,
      sourceId,
      eventType: "staging_order_created",
      status: link.syncStatus,
      externalEntityType: "sales_order",
      externalEntityId: order.externalOrderId,
      wmsEntityType: "staging_outbound_order",
      wmsEntityId: orderId,
      payloadHash: hash,
    });
    return { outcome: "created", order: this.getOrderById(orderId) };
  }

  private updateOrder(
    sourceId: number,
    jobId: number,
    order: NormalizedSalesOrder,
    existing: StagingOutboundOrder,
    sourceDefaultWarehouseId: number | null,
    hash: string,
  ): StagingUpsertResult {
    const now = nowIso();

    if (hash === existing.payload_hash) {
      this.db
        .prepare(`UPDATE staging_outbound_orders SET last_import_job_id = ?, last_imported_at = ? WHERE id = ?`)
        .run(jobId, now, existing.id);
      this.integration.upsertExternalLink({
        sourceId,
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        externalRevision: order.externalRevision,
        externalStatus: order.externalStatus,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        payload: order.rawPayload,
        jobId,
      });
      this.integration.appendEvent({
        integrationJobId: jobId,
        sourceId,
        eventType: "staging_order_unchanged",
        status: "unchanged",
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        payloadHash: hash,
      });
      return { outcome: "unchanged", order: this.getOrderById(existing.id) };
    }

    const revisionAdvanced = compareRevisions(order.externalRevision, existing.external_revision) > 0;
    if (!revisionAdvanced) {
      this.integration.upsertExternalLink({
        sourceId,
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        externalRevision: existing.external_revision,
        externalStatus: existing.external_status,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        payload: order.rawPayload,
        jobId,
        forcedSyncStatus: "ignored",
      });
      this.integration.appendEvent({
        integrationJobId: jobId,
        sourceId,
        eventType: "staging_order_ignored",
        status: "ignored",
        severity: "warning",
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        message: "stale_revision",
        payloadHash: hash,
      });
      return { outcome: "ignored", order: this.getOrderById(existing.id), reason: "stale_revision" };
    }

    if (existing.status === "cancelled" || existing.status === "rejected" || existing.status === "promoted") {
      this.integration.upsertExternalLink({
        sourceId,
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        externalRevision: existing.external_revision,
        externalStatus: existing.external_status,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        payload: order.rawPayload,
        jobId,
        forcedSyncStatus: "conflict",
      });
      this.db
        .prepare(
          `UPDATE staging_outbound_orders SET status = 'conflict', last_import_job_id = ?, last_imported_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(jobId, now, now, existing.id);
      this.integration.appendEvent({
        integrationJobId: jobId,
        sourceId,
        eventType: "staging_order_conflict",
        status: "conflict",
        severity: "warning",
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        message: `cannot apply update to order in terminal status "${existing.status}"`,
        payloadHash: hash,
      });
      return {
        outcome: "conflict",
        order: this.getOrderById(existing.id),
        reason: `terminal_status_${existing.status}`,
      };
    }

    const warehouseMatch = this.matchWarehouse(order.warehouseCode, sourceDefaultWarehouseId);
    const lineMatches = order.lines.map((line) => ({ line, match: this.matchProduct(line) }));
    const status = this.computeOrderStatus(
      lineMatches.map((lm) => lm.match.matchStatus),
      warehouseMatch.warehouseId,
    );

    this.db
      .prepare(
        `UPDATE staging_outbound_orders SET
           external_order_no = ?, external_revision = ?, external_status = ?, status = ?,
           order_date = ?, required_ship_date = ?, warehouse_id = ?, warehouse_match_source = ?,
           customer_code = ?, customer_name = ?, shipping_name = ?, shipping_address_1 = ?,
           shipping_address_2 = ?, shipping_city = ?, shipping_postcode = ?, shipping_province = ?,
           shipping_country = ?, shipping_phone = ?, shipping_email = ?, notes = ?,
           payload_hash = ?, last_import_job_id = ?, last_imported_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        order.externalOrderNo,
        order.externalRevision,
        order.externalStatus,
        status,
        order.orderDate,
        order.requiredShipDate,
        warehouseMatch.warehouseId,
        warehouseMatch.source,
        order.customerCode,
        order.customerName,
        order.shippingName,
        order.shippingAddress1,
        order.shippingAddress2,
        order.shippingCity,
        order.shippingPostcode,
        order.shippingProvince,
        order.shippingCountry,
        order.shippingPhone,
        order.shippingEmail,
        orderNotesForImport(order),
        hash,
        jobId,
        now,
        now,
        existing.id,
      );

    const keepIds = new Set(order.lines.map((l) => l.externalLineId));
    const currentLines = this.getLines(existing.id);
    for (const line of currentLines) {
      if (line.line_status === "active" && !keepIds.has(line.external_line_id)) {
        this.db
          .prepare(
            `UPDATE staging_outbound_order_lines SET line_status = 'cancelled', updated_at = ? WHERE id = ?`,
          )
          .run(now, line.id);
      }
    }
    const byExternalLineId = new Map(currentLines.map((l) => [l.external_line_id, l]));
    for (const { line, match } of lineMatches) {
      const existingLine = byExternalLineId.get(line.externalLineId);
      if (!existingLine) {
        this.insertLine(existing.id, line, match);
        continue;
      }
      this.db
        .prepare(
          `UPDATE staging_outbound_order_lines SET
             line_no = ?, product_id = ?, product_reference_snapshot = ?, barcode_snapshot = ?,
             description_snapshot = ?, ordered_quantity = ?, unit_of_measure = ?, match_status = ?,
             line_status = 'active', payload_hash = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          line.lineNo,
          match.productId,
          line.productReference,
          line.barcode,
          line.description,
          line.orderedQuantity,
          line.unitOfMeasure,
          match.matchStatus,
          payloadHash(line),
          now,
          existingLine.id,
        );
    }

    const link = this.integration.upsertExternalLink({
      sourceId,
      externalEntityType: "sales_order",
      externalEntityId: order.externalOrderId,
      externalRevision: order.externalRevision,
      externalStatus: order.externalStatus,
      wmsEntityType: "staging_outbound_order",
      wmsEntityId: existing.id,
      payload: order.rawPayload,
      jobId,
    });
    this.integration.appendEvent({
      integrationJobId: jobId,
      sourceId,
      eventType: "staging_order_updated",
      status: link.syncStatus,
      externalEntityType: "sales_order",
      externalEntityId: order.externalOrderId,
      wmsEntityType: "staging_outbound_order",
      wmsEntityId: existing.id,
      payloadHash: hash,
    });
    return { outcome: "updated", order: this.getOrderById(existing.id) };
  }

  private applyCancel(
    sourceId: number,
    jobId: number,
    order: NormalizedSalesOrder,
    existing: StagingOutboundOrder | null,
    hash: string,
  ): StagingUpsertResult {
    const now = nowIso();

    if (!existing) {
      const orderNo = this.allocateOrderNo();
      const warehouseMatch = this.matchWarehouse(order.warehouseCode, null);
      const lineMatches = order.lines.map((line) => ({ line, match: this.matchProduct(line) }));
      const result = this.db
        .prepare(
          `INSERT INTO staging_outbound_orders (
             order_no, source_id, external_order_id, external_order_no, external_revision,
             external_status, status, order_date, required_ship_date, warehouse_id,
             warehouse_match_source, customer_code, customer_name, shipping_name,
             shipping_address_1, shipping_address_2, shipping_city, shipping_postcode,
             shipping_province, shipping_country, shipping_phone, shipping_email, notes,
             payload_hash, first_import_job_id, last_import_job_id, first_imported_at,
             last_imported_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'cancelled', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          orderNo,
          sourceId,
          order.externalOrderId,
          order.externalOrderNo,
          order.externalRevision,
          order.externalStatus,
          order.orderDate,
          order.requiredShipDate,
          warehouseMatch.warehouseId,
          warehouseMatch.source,
          order.customerCode,
          order.customerName,
          order.shippingName,
          order.shippingAddress1,
          order.shippingAddress2,
          order.shippingCity,
          order.shippingPostcode,
          order.shippingProvince,
          order.shippingCountry,
          order.shippingPhone,
          order.shippingEmail,
          orderNotesForImport(order),
          hash,
          jobId,
          jobId,
          now,
          now,
          now,
          now,
        );
      const orderId = Number(result.lastInsertRowid);
      for (const { line, match } of lineMatches) {
        this.insertLine(orderId, line, match);
      }
      this.db
        .prepare(`UPDATE staging_outbound_order_lines SET line_status = 'cancelled', updated_at = ? WHERE staging_order_id = ?`)
        .run(now, orderId);
      const link = this.integration.upsertExternalLink({
        sourceId,
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        externalRevision: order.externalRevision,
        externalStatus: order.externalStatus,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: orderId,
        payload: order.rawPayload,
        jobId,
      });
      this.integration.appendEvent({
        integrationJobId: jobId,
        sourceId,
        eventType: "staging_order_cancelled",
        status: link.syncStatus,
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: orderId,
        payloadHash: hash,
      });
      return { outcome: "cancelled", order: this.getOrderById(orderId) };
    }

    if (existing.status === "promoted") {
      this.integration.upsertExternalLink({
        sourceId,
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        externalRevision: existing.external_revision,
        externalStatus: existing.external_status,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        payload: order.rawPayload,
        jobId,
        forcedSyncStatus: "conflict",
      });
      this.integration.appendEvent({
        integrationJobId: jobId,
        sourceId,
        eventType: "staging_order_conflict",
        status: "conflict",
        severity: "warning",
        externalEntityType: "sales_order",
        externalEntityId: order.externalOrderId,
        wmsEntityType: "staging_outbound_order",
        wmsEntityId: existing.id,
        message: "cannot cancel a promoted order",
        payloadHash: hash,
      });
      return { outcome: "conflict", order: this.getOrderById(existing.id), reason: "cannot_cancel_promoted_order" };
    }

    if (existing.status !== "cancelled") {
      this.db
        .prepare(
          `UPDATE staging_outbound_orders SET status = 'cancelled', external_revision = ?, external_status = ?,
             payload_hash = ?, last_import_job_id = ?, last_imported_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(order.externalRevision, order.externalStatus, hash, jobId, now, now, existing.id);
      this.db
        .prepare(
          `UPDATE staging_outbound_order_lines SET line_status = 'cancelled', updated_at = ? WHERE staging_order_id = ? AND line_status = 'active'`,
        )
        .run(now, existing.id);
    } else {
      this.db
        .prepare(`UPDATE staging_outbound_orders SET last_import_job_id = ?, last_imported_at = ? WHERE id = ?`)
        .run(jobId, now, existing.id);
    }

    const link = this.integration.upsertExternalLink({
      sourceId,
      externalEntityType: "sales_order",
      externalEntityId: order.externalOrderId,
      externalRevision: order.externalRevision,
      externalStatus: order.externalStatus,
      wmsEntityType: "staging_outbound_order",
      wmsEntityId: existing.id,
      payload: order.rawPayload,
      jobId,
    });
    this.integration.appendEvent({
      integrationJobId: jobId,
      sourceId,
      eventType: "staging_order_cancelled",
      status: link.syncStatus,
      externalEntityType: "sales_order",
      externalEntityId: order.externalOrderId,
      wmsEntityType: "staging_outbound_order",
      wmsEntityId: existing.id,
      payloadHash: hash,
    });
    return { outcome: "cancelled", order: this.getOrderById(existing.id) };
  }

  // ---------------------------------------------------------- manual review

  private revalidateOrder(orderId: number): void {
    const order = this.getOrderById(orderId);
    if (!order) return;
    if (order.status === "cancelled" || order.status === "rejected" || order.status === "promoted") return;

    const now = nowIso();
    const activeLines = this.getLines(orderId).filter((l) => l.line_status === "active");
    const statuses: LineMatchStatus[] = [];
    for (const line of activeLines) {
      if (line.match_status === "manual_matched") {
        statuses.push("manual_matched");
        continue;
      }
      const match = this.matchProduct({
        productReference: line.product_reference_snapshot,
        barcode: line.barcode_snapshot,
      });
      if (match.matchStatus !== line.match_status || match.productId !== line.product_id) {
        this.db
          .prepare(
            `UPDATE staging_outbound_order_lines SET product_id = ?, match_status = ?, updated_at = ? WHERE id = ?`,
          )
          .run(match.productId, match.matchStatus, now, line.id);
      }
      statuses.push(match.matchStatus);
    }
    const newStatus = this.computeOrderStatus(statuses, order.warehouse_id);
    if (newStatus !== order.status) {
      this.db
        .prepare(`UPDATE staging_outbound_orders SET status = ?, updated_at = ? WHERE id = ?`)
        .run(newStatus, now, orderId);
    }
  }

  /**
   * Manual review: may only set warehouse_id and/or per-line product matches, with
   * reviewed_by/at/reason bookkeeping — never external ids/revision/hash, never `promoted`,
   * never inventory. Recomputes match/order status afterward.
   */
  manualReview(input: ManualReviewInput): StagingOutboundOrderDetail {
    const run = this.db.transaction(() => {
      const orderId = validatePositiveInt("orderId", input.orderId);
      const order = this.getOrderById(orderId);
      if (!order) throw new NotFoundError("STAGING_ORDER_NOT_FOUND");
      if (order.status === "promoted") throw new ValidationError("CANNOT_REVIEW_PROMOTED_ORDER");
      if (order.status === "cancelled" || order.status === "rejected") {
        throw new ValidationError("CANNOT_REVIEW_TERMINAL_ORDER");
      }
      const reviewedBy = input.reviewedBy?.trim();
      if (!reviewedBy) throw new ValidationError("reviewedBy is required");
      const now = nowIso();

      if (input.warehouseId !== undefined) {
        if (input.warehouseId !== null) {
          const wh = this.warehouses.findById(input.warehouseId);
          if (!wh) throw new ValidationError("WAREHOUSE_NOT_FOUND");
        }
        this.db
          .prepare(`UPDATE staging_outbound_orders SET warehouse_id = ?, warehouse_match_source = ? WHERE id = ?`)
          .run(input.warehouseId, input.warehouseId != null ? "manual_review" : null, orderId);
      }

      for (const lm of input.lineMatches ?? []) {
        const line = this.getLineById(lm.lineId);
        if (!line || line.staging_order_id !== orderId) {
          throw new ValidationError("STAGING_LINE_NOT_FOUND");
        }
        if (lm.productId !== null) {
          const product = this.products.findById(lm.productId);
          if (!product) throw new ValidationError("PRODUCT_NOT_FOUND");
          this.db
            .prepare(
              `UPDATE staging_outbound_order_lines SET product_id = ?, match_status = 'manual_matched', review_reason = ?, updated_at = ? WHERE id = ?`,
            )
            .run(product.id, input.reason ?? null, now, line.id);
        } else {
          this.db
            .prepare(
              `UPDATE staging_outbound_order_lines SET product_id = NULL, match_status = 'pending', review_reason = ?, updated_at = ? WHERE id = ?`,
            )
            .run(input.reason ?? null, now, line.id);
        }
      }

      this.db
        .prepare(
          `UPDATE staging_outbound_orders SET reviewed_by = ?, reviewed_at = ?, review_reason = ?, updated_at = ? WHERE id = ?`,
        )
        .run(reviewedBy, now, input.reason ?? null, now, orderId);

      this.revalidateOrder(orderId);

      if (order.last_import_job_id != null) {
        this.integration.appendEvent({
          integrationJobId: order.last_import_job_id,
          sourceId: order.source_id,
          eventType: "staging_order_manual_review",
          status: "reviewed",
          externalEntityType: "sales_order",
          externalEntityId: order.external_order_id,
          wmsEntityType: "staging_outbound_order",
          wmsEntityId: orderId,
          message: input.reason ?? null,
        });
      }

      return this.getOrderDetail(orderId)!;
    });
    return run();
  }

  /** Cancels a single line (line_status = 'cancelled', no physical delete) and revalidates the order. */
  cancelLine(input: CancelLineInput): StagingOutboundOrderDetail {
    const run = this.db.transaction(() => {
      const orderId = validatePositiveInt("orderId", input.orderId);
      const order = this.getOrderById(orderId);
      if (!order) throw new NotFoundError("STAGING_ORDER_NOT_FOUND");
      if (order.status === "cancelled" || order.status === "rejected" || order.status === "promoted") {
        throw new ValidationError("CANNOT_MODIFY_TERMINAL_ORDER");
      }
      const line = this.getLineById(input.lineId);
      if (!line || line.staging_order_id !== orderId) {
        throw new ValidationError("STAGING_LINE_NOT_FOUND");
      }
      if (line.line_status !== "cancelled") {
        const now = nowIso();
        this.db
          .prepare(
            `UPDATE staging_outbound_order_lines SET line_status = 'cancelled', review_reason = ?, updated_at = ? WHERE id = ?`,
          )
          .run(input.reason ?? null, now, line.id);
        this.revalidateOrder(orderId);
        if (order.last_import_job_id != null) {
          this.integration.appendEvent({
            integrationJobId: order.last_import_job_id,
            sourceId: order.source_id,
            eventType: "staging_line_cancelled",
            status: "cancelled",
            externalEntityType: "sales_order",
            externalEntityId: order.external_order_id,
            externalLineId: line.external_line_id,
            wmsEntityType: "staging_outbound_order",
            wmsEntityId: orderId,
            message: input.reason ? `${input.cancelledBy}: ${input.reason}` : input.cancelledBy,
          });
        }
      }
      return this.getOrderDetail(orderId)!;
    });
    return run();
  }
}
