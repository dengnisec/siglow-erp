import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { ProductRepository } from "../../db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import type {
  CreateManualOutboundOrderInput,
  ListOutboundOrderCoreOptions,
  OutboundOrderCore,
  OutboundOrderCoreDetail,
  OutboundOrderCoreEvent,
  OutboundOrderCoreItemView,
  OutboundOrderCorePage,
  OutboundOrderCoreRelation,
  OutboundOrderCoreStatus,
  OutboundOrderCoreLineInput,
  OutboundOrderPriority,
  UpdateOutboundOrderCoreInput,
} from "./outboundOrderCoreTypes.js";
import { looksLikeImportFilename, stripImportFilenameExtension } from "./importFilename.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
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

const PRIORITIES: ReadonlySet<string> = new Set(["low", "normal", "high", "urgent"]);

function asPriority(value: string | undefined): OutboundOrderPriority {
  if (value == null) return "normal";
  if (!PRIORITIES.has(value)) throw new ValidationError("INVALID_PRIORITY");
  return value as OutboundOrderPriority;
}

/** Statuses from which the order's header fields may still be edited (manual UI). */
export const HEADER_UPDATABLE_STATUSES: ReadonlySet<OutboundOrderCoreStatus> = new Set([
  "draft",
  "ready",
  "on_hold",
  "planning",
  "allocated",
  "picking",
  "partially_picked",
  "picked",
  "shipping",
  "partially_shipped",
  "conflict",
]);
/** Statuses from which ERP may still auto-update header fields (no execution progress). */
export const UPDATABLE_STATUSES: ReadonlySet<OutboundOrderCoreStatus> = new Set(["draft", "ready", "on_hold"]);
/** Statuses from which the order may be cancelled (no execution progress possible in any of these). */
const CANCELLABLE_STATUSES: ReadonlySet<OutboundOrderCoreStatus> = new Set([
  "draft",
  "ready",
  "on_hold",
  "conflict",
]);
/** Any non-terminal, non-already-held status may be put on hold. */
const HOLDABLE_STATUSES: ReadonlySet<OutboundOrderCoreStatus> = new Set([
  "draft",
  "ready",
  "planning",
  "allocated",
  "picking",
  "partially_picked",
  "picked",
  "shipping",
  "partially_shipped",
  "conflict",
]);

function mapOrder(row: Record<string, unknown>): OutboundOrderCore {
  return {
    id: Number(row.id),
    order_no: String(row.order_no),
    status: row.status as OutboundOrderCoreStatus,
    order_type: row.order_type as OutboundOrderCore["order_type"],
    priority: row.priority as OutboundOrderPriority,
    source_type: String(row.source_type),
    source_ref: (row.source_ref as string | null) ?? null,
    warehouse_id: row.warehouse_id == null ? null : Number(row.warehouse_id),
    order_date: (row.order_date as string | null) ?? null,
    required_ship_date: (row.required_ship_date as string | null) ?? null,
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
    internal_notes: (row.internal_notes as string | null) ?? null,
    remark: (row.remark as string | null) ?? null,
    source_id: row.source_id == null ? null : Number(row.source_id),
    source_system_id: (row.source_system_id as string | null) ?? null,
    external_order_id: (row.external_order_id as string | null) ?? null,
    external_order_no: (row.external_order_no as string | null) ?? null,
    staging_order_id: row.staging_order_id == null ? null : Number(row.staging_order_id),
    import_filename: null,
    total_lines: Number(row.total_lines),
    total_ordered_quantity: Number(row.total_ordered_quantity),
    on_hold_at: (row.on_hold_at as string | null) ?? null,
    on_hold_by: (row.on_hold_by as string | null) ?? null,
    on_hold_reason: (row.on_hold_reason as string | null) ?? null,
    cancelled_at: (row.cancelled_at as string | null) ?? null,
    cancelled_by: (row.cancelled_by as string | null) ?? null,
    cancelled_reason: (row.cancelled_reason as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    completed_at: (row.completed_at as string | null) ?? null,
  };
}

function mapItemView(row: Record<string, unknown>): OutboundOrderCoreItemView {
  return {
    id: Number(row.id),
    order_id: Number(row.order_id),
    product_id: Number(row.product_id),
    location_id: row.location_id == null ? null : Number(row.location_id),
    batch_no: (row.batch_no as string | null) ?? null,
    quantity: Number(row.quantity),
    line_no: row.line_no == null ? null : Number(row.line_no),
    external_line_id: (row.external_line_id as string | null) ?? null,
    product_reference_snapshot: (row.product_reference_snapshot as string | null) ?? null,
    barcode_snapshot: (row.barcode_snapshot as string | null) ?? null,
    description_snapshot: (row.description_snapshot as string | null) ?? null,
    unit_of_measure: (row.unit_of_measure as string | null) ?? null,
    ordered_quantity: Number(row.ordered_quantity),
    cancelled_quantity: Number(row.cancelled_quantity),
    planned_quantity: Number(row.planned_quantity),
    allocated_quantity: Number(row.allocated_quantity),
    picked_quantity: Number(row.picked_quantity),
    shipped_quantity: Number(row.shipped_quantity),
    short_quantity: Number(row.short_quantity),
    line_status: row.line_status as OutboundOrderCoreItemView["line_status"],
    remark: (row.remark as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    product_reference: String(row.product_reference),
    product_name: String(row.product_name),
    product_barcode: (row.product_barcode as string | null) ?? null,
  };
}

function mapEvent(row: Record<string, unknown>): OutboundOrderCoreEvent {
  return {
    id: Number(row.id),
    outbound_order_id: Number(row.outbound_order_id),
    event_type: String(row.event_type),
    from_status: (row.from_status as string | null) ?? null,
    to_status: (row.to_status as string | null) ?? null,
    actor: (row.actor as string | null) ?? null,
    message: (row.message as string | null) ?? null,
    metadata_json: (row.metadata_json as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

function mapRelation(row: Record<string, unknown>): OutboundOrderCoreRelation {
  return {
    id: Number(row.id),
    outbound_order_id: Number(row.outbound_order_id),
    from_entity_type: String(row.from_entity_type),
    from_entity_id: Number(row.from_entity_id),
    to_entity_type: String(row.to_entity_type),
    to_entity_id: Number(row.to_entity_id),
    relation_type: String(row.relation_type),
    created_at: String(row.created_at),
  };
}

const ITEM_SELECT = `
  SELECT
    i.*,
    p.reference AS product_reference,
    p.name AS product_name,
    p.barcode AS product_barcode
  FROM outbound_order_items i
  JOIN products p ON p.id = i.product_id
`;

export interface InsertOrderRowInput {
  orderType: "manual" | "promoted";
  status: OutboundOrderCoreStatus;
  priority?: OutboundOrderPriority | undefined;
  sourceType: string;
  sourceRef?: string | null | undefined;
  warehouseId: number;
  orderDate?: string | null | undefined;
  requiredShipDate?: string | null | undefined;
  customerCode?: string | null | undefined;
  customerName?: string | null | undefined;
  shippingName?: string | null | undefined;
  shippingAddress1?: string | null | undefined;
  shippingAddress2?: string | null | undefined;
  shippingCity?: string | null | undefined;
  shippingPostcode?: string | null | undefined;
  shippingProvince?: string | null | undefined;
  shippingCountry?: string | null | undefined;
  shippingPhone?: string | null | undefined;
  shippingEmail?: string | null | undefined;
  notes?: string | null | undefined;
  internalNotes?: string | null | undefined;
  sourceId?: number | null | undefined;
  sourceSystemId?: string | null | undefined;
  externalOrderId?: string | null | undefined;
  externalOrderNo?: string | null | undefined;
  stagingOrderId?: number | null | undefined;
  createdBy?: string | null | undefined;
}

export interface InsertItemRowInput {
  orderId: number;
  productId: number;
  locationId?: number | null | undefined;
  batchNo?: string | null | undefined;
  lineNo?: number | null | undefined;
  externalLineId?: string | null | undefined;
  productReferenceSnapshot?: string | null | undefined;
  barcodeSnapshot?: string | null | undefined;
  descriptionSnapshot?: string | null | undefined;
  unitOfMeasure?: string | null | undefined;
  orderedQuantity: number;
  remark?: string | null | undefined;
}

export interface AppendOrderEventInput {
  eventType: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  actor?: string | null;
  message?: string | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Stage 19.1 formal outbound order core: manual creation, header updates, and the
 * hold/release/cancel lifecycle. Never calls InventoryService — quantities here are purely
 * planning bookkeeping (ordered/planned/allocated/picked/shipped all default to 0 and stay 0
 * until a future Stage 19.2 allocation/picking stage exists). Also exposes low-level
 * insert/event helpers reused by StagingPromotionService so a single promotion transaction
 * can build the formal order without a second nested transaction.
 */
export class OutboundOrderCoreService {
  private readonly products: ProductRepository;
  private readonly warehouses: WarehouseRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.products = new ProductRepository(db);
    this.warehouses = new WarehouseRepository(db);
  }

  allocateOrderNo(): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO outbound_order_core_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db
        .prepare(`SELECT last_seq AS s FROM outbound_order_core_sequences WHERE day = ?`)
        .get(day) as { s: number }
    ).s;
    return `OUT-${day}-${String(seq).padStart(6, "0")}`;
  }

  // ------------------------------------------------------------- low-level

  /** Callable inside an existing transaction (e.g. from StagingPromotionService.promote). */
  insertOrderRow(input: InsertOrderRowInput): number {
    const ts = nowIso();
    const orderNo = this.allocateOrderNo();
    const result = this.db
      .prepare(
        `INSERT INTO outbound_orders (
           order_no, status, order_type, priority, source_type, source_ref, warehouse_id,
           order_date, required_ship_date, customer_code, customer_name, shipping_name,
           shipping_address_1, shipping_address_2, shipping_city, shipping_postcode,
           shipping_province, shipping_country, shipping_phone, shipping_email, notes,
           internal_notes, source_id, source_system_id, external_order_id, external_order_no,
           staging_order_id, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        orderNo,
        input.status,
        input.orderType,
        asPriority(input.priority),
        input.sourceType,
        input.sourceRef ?? null,
        input.warehouseId,
        input.orderDate ?? null,
        input.requiredShipDate ?? null,
        input.customerCode ?? null,
        input.customerName ?? null,
        input.shippingName ?? null,
        input.shippingAddress1 ?? null,
        input.shippingAddress2 ?? null,
        input.shippingCity ?? null,
        input.shippingPostcode ?? null,
        input.shippingProvince ?? null,
        input.shippingCountry ?? null,
        input.shippingPhone ?? null,
        input.shippingEmail ?? null,
        input.notes ?? null,
        input.internalNotes ?? null,
        input.sourceId ?? null,
        input.sourceSystemId ?? null,
        input.externalOrderId ?? null,
        input.externalOrderNo ?? null,
        input.stagingOrderId ?? null,
        input.createdBy ?? null,
        ts,
        ts,
      );
    return Number(result.lastInsertRowid);
  }

  /** Callable inside an existing transaction. Validates the product exists; never checks stock. */
  insertItemRow(input: InsertItemRowInput): number {
    const productId = validatePositiveInt("productId", input.productId);
    const product = this.products.findById(productId);
    if (!product) throw new ValidationError("UNKNOWN_PRODUCT");
    const orderedQuantity = validatePositiveInt("orderedQuantity", input.orderedQuantity);
    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO outbound_order_items (
           order_id, product_id, location_id, batch_no, quantity, line_no, external_line_id,
           product_reference_snapshot, barcode_snapshot, description_snapshot, unit_of_measure,
           ordered_quantity, remark, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.orderId,
        productId,
        input.locationId ?? null,
        input.batchNo ?? null,
        orderedQuantity,
        input.lineNo ?? null,
        input.externalLineId ?? null,
        input.productReferenceSnapshot ?? product.reference,
        input.barcodeSnapshot ?? product.barcode,
        input.descriptionSnapshot ?? product.name,
        input.unitOfMeasure ?? null,
        orderedQuantity,
        input.remark ?? null,
        ts,
        ts,
      );
    return Number(result.lastInsertRowid);
  }

  /** Recomputes header totals from current line rows. Callable inside an existing transaction. */
  recalculateTotals(orderId: number): void {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS lines, COALESCE(SUM(ordered_quantity), 0) AS qty
         FROM outbound_order_items WHERE order_id = ?`,
      )
      .get(orderId) as { lines: number; qty: number };
    this.db
      .prepare(`UPDATE outbound_orders SET total_lines = ?, total_ordered_quantity = ? WHERE id = ?`)
      .run(row.lines, row.qty, orderId);
  }

  /** Append-only. Callable inside an existing transaction. */
  appendEvent(orderId: number, input: AppendOrderEventInput): OutboundOrderCoreEvent {
    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO outbound_order_events (
           outbound_order_id, event_type, from_status, to_status, actor, message, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        orderId,
        input.eventType,
        input.fromStatus ?? null,
        input.toStatus ?? null,
        input.actor ?? null,
        input.message ?? null,
        input.metadata ? JSON.stringify(input.metadata) : null,
        ts,
      );
    return mapEvent(
      this.db.prepare(`SELECT * FROM outbound_order_events WHERE id = ?`).get(Number(result.lastInsertRowid)) as Record<
        string,
        unknown
      >,
    );
  }

  /** Callable inside an existing transaction. */
  insertRelation(input: {
    outboundOrderId: number;
    fromEntityType: string;
    fromEntityId: number;
    toEntityType: string;
    toEntityId: number;
    relationType: string;
  }): OutboundOrderCoreRelation {
    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO outbound_order_relations (
           outbound_order_id, from_entity_type, from_entity_id, to_entity_type, to_entity_id,
           relation_type, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.outboundOrderId,
        input.fromEntityType,
        input.fromEntityId,
        input.toEntityType,
        input.toEntityId,
        input.relationType,
        ts,
      );
    return mapRelation(
      this.db
        .prepare(`SELECT * FROM outbound_order_relations WHERE id = ?`)
        .get(Number(result.lastInsertRowid)) as Record<string, unknown>,
    );
  }

  // ------------------------------------------------------------------ reads

  getOrder(id: number): OutboundOrderCore | null {
    const row = this.db.prepare(`SELECT * FROM outbound_orders WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapOrder(row) : null;
  }

  getOrderByStagingOrderId(stagingOrderId: number): OutboundOrderCore | null {
    const row = this.db
      .prepare(`SELECT * FROM outbound_orders WHERE staging_order_id = ?`)
      .get(stagingOrderId) as Record<string, unknown> | undefined;
    return row ? mapOrder(row) : null;
  }

  listEvents(orderId: number): OutboundOrderCoreEvent[] {
    const rows = this.db
      .prepare(`SELECT * FROM outbound_order_events WHERE outbound_order_id = ? ORDER BY id ASC`)
      .all(orderId) as Record<string, unknown>[];
    return rows.map(mapEvent);
  }

  listRelations(orderId: number): OutboundOrderCoreRelation[] {
    const rows = this.db
      .prepare(`SELECT * FROM outbound_order_relations WHERE outbound_order_id = ? ORDER BY id ASC`)
      .all(orderId) as Record<string, unknown>[];
    return rows.map(mapRelation);
  }

  getDetail(id: number): OutboundOrderCoreDetail | null {
    const order = this.getOrder(id);
    if (!order) return null;
    const items = this.db
      .prepare(`${ITEM_SELECT} WHERE i.order_id = ? ORDER BY i.line_no IS NULL, i.line_no, i.id`)
      .all(id) as Record<string, unknown>[];
    return {
      order: { ...order, import_filename: this.resolveImportFilename(order) },
      items: items.map(mapItemView),
      events: this.listEvents(id),
      relations: this.listRelations(id),
    };
  }

  private resolveImportFilename(order: OutboundOrderCore): string | null {
    if (order.staging_order_id != null) {
      const row = this.db
        .prepare(
          `SELECT i.original_filename AS filename
           FROM staging_outbound_orders s
           JOIN integration_ingest_files i
             ON i.integration_job_id = COALESCE(s.last_import_job_id, s.first_import_job_id)
           WHERE s.id = ?
           ORDER BY i.id DESC
           LIMIT 1`,
        )
        .get(order.staging_order_id) as { filename: string | null } | undefined;
      const fromFile = row?.filename?.trim();
      if (fromFile) return stripImportFilenameExtension(fromFile) || fromFile;
      const stagingNotes = this.db
        .prepare(`SELECT notes FROM staging_outbound_orders WHERE id = ?`)
        .get(order.staging_order_id) as { notes: string | null } | undefined;
      const stagingNote = stagingNotes?.notes?.trim() ?? "";
      if (looksLikeImportFilename(stagingNote)) return stripImportFilenameExtension(stagingNote);
    }
    const notes = order.notes?.trim() ?? "";
    if (looksLikeImportFilename(notes)) return stripImportFilenameExtension(notes);
    return null;
  }

  listOrders(options: ListOutboundOrderCoreOptions = {}): OutboundOrderCorePage {
    const size = clampPageSize(options.pageSize);
    const filter = options.filter ?? {};
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.conflictOnly) {
      clauses.push("status = 'conflict'");
    } else if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.orderType) {
      clauses.push("order_type = ?");
      params.push(filter.orderType);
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
      .prepare(`SELECT * FROM outbound_orders ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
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

  // ----------------------------------------------------------------- writes

  createManual(input: CreateManualOutboundOrderInput): OutboundOrderCoreDetail {
    const warehouseId = validatePositiveInt("warehouseId", input.warehouseId);
    if (!this.warehouses.findById(warehouseId)) throw new ValidationError("WAREHOUSE_NOT_FOUND");
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new ValidationError("ORDER_MUST_HAVE_AT_LEAST_ONE_LINE");
    }
    const lines: OutboundOrderCoreLineInput[] = input.lines.map((line, index) => ({
      ...line,
      lineNo: line.lineNo ?? index + 1,
    }));

    const run = this.db.transaction(() => {
      const orderId = this.insertOrderRow({
        orderType: "manual",
        status: "draft",
        priority: input.priority,
        sourceType: "manual",
        warehouseId,
        orderDate: input.orderDate ?? null,
        requiredShipDate: input.requiredShipDate ?? null,
        customerCode: input.customerCode ?? null,
        customerName: input.customerName ?? null,
        shippingName: input.shippingName ?? null,
        shippingAddress1: input.shippingAddress1 ?? null,
        shippingAddress2: input.shippingAddress2 ?? null,
        shippingCity: input.shippingCity ?? null,
        shippingPostcode: input.shippingPostcode ?? null,
        shippingProvince: input.shippingProvince ?? null,
        shippingCountry: input.shippingCountry ?? null,
        shippingPhone: input.shippingPhone ?? null,
        shippingEmail: input.shippingEmail ?? null,
        notes: input.notes ?? null,
        internalNotes: input.internalNotes ?? null,
        createdBy: input.createdBy ?? null,
      });
      for (const line of lines) {
        this.insertItemRow({
          orderId,
          productId: line.productId,
          lineNo: line.lineNo,
          externalLineId: line.externalLineId ?? null,
          unitOfMeasure: line.unitOfMeasure ?? null,
          orderedQuantity: line.orderedQuantity,
          remark: line.remark ?? null,
        });
      }
      this.recalculateTotals(orderId);
      this.appendEvent(orderId, {
        eventType: "order_created",
        toStatus: "draft",
        actor: input.createdBy ?? null,
        message: `manual order created with ${lines.length} line(s)`,
      });
      return orderId;
    });
    return this.getDetail(run())!;
  }

  private requireOrder(id: number): OutboundOrderCore {
    const order = this.getOrder(id);
    if (!order) throw new NotFoundError("OUTBOUND_ORDER_NOT_FOUND");
    return order;
  }

  update(input: UpdateOutboundOrderCoreInput): OutboundOrderCoreDetail {
    const id = validatePositiveInt("id", input.id);
    const run = this.db.transaction(() => {
      const order = this.requireOrder(id);
      if (!HEADER_UPDATABLE_STATUSES.has(order.status)) {
        throw new ValidationError("ORDER_STATUS_NOT_EDITABLE");
      }
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE outbound_orders SET
             priority = ?, order_date = ?, required_ship_date = ?, customer_code = ?, customer_name = ?,
             shipping_name = ?, shipping_address_1 = ?, shipping_address_2 = ?, shipping_city = ?,
             shipping_postcode = ?, shipping_province = ?, shipping_country = ?, shipping_phone = ?,
             shipping_email = ?, notes = ?, internal_notes = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.priority !== undefined ? asPriority(input.priority) : order.priority,
          input.orderDate !== undefined ? input.orderDate : order.order_date,
          input.requiredShipDate !== undefined ? input.requiredShipDate : order.required_ship_date,
          input.customerCode !== undefined ? input.customerCode : order.customer_code,
          input.customerName !== undefined ? input.customerName : order.customer_name,
          input.shippingName !== undefined ? input.shippingName : order.shipping_name,
          input.shippingAddress1 !== undefined ? input.shippingAddress1 : order.shipping_address_1,
          input.shippingAddress2 !== undefined ? input.shippingAddress2 : order.shipping_address_2,
          input.shippingCity !== undefined ? input.shippingCity : order.shipping_city,
          input.shippingPostcode !== undefined ? input.shippingPostcode : order.shipping_postcode,
          input.shippingProvince !== undefined ? input.shippingProvince : order.shipping_province,
          input.shippingCountry !== undefined ? input.shippingCountry : order.shipping_country,
          input.shippingPhone !== undefined ? input.shippingPhone : order.shipping_phone,
          input.shippingEmail !== undefined ? input.shippingEmail : order.shipping_email,
          input.notes !== undefined ? input.notes : order.notes,
          input.internalNotes !== undefined ? input.internalNotes : order.internal_notes,
          ts,
          id,
        );
      this.appendEvent(id, {
        eventType: "order_updated",
        fromStatus: order.status,
        toStatus: order.status,
        actor: input.updatedBy ?? null,
      });
    });
    run();
    return this.getDetail(id)!;
  }

  setReady(id: number, actor?: string | null): OutboundOrderCoreDetail {
    const orderId = validatePositiveInt("id", id);
    const run = this.db.transaction(() => {
      const order = this.requireOrder(orderId);
      if (order.status !== "draft") throw new ValidationError("ORDER_STATUS_INVALID");
      if (order.total_lines < 1) throw new ValidationError("ORDER_MUST_HAVE_AT_LEAST_ONE_LINE");
      const ts = nowIso();
      this.db
        .prepare(`UPDATE outbound_orders SET status = 'ready', updated_at = ? WHERE id = ? AND status = 'draft'`)
        .run(ts, orderId);
      this.appendEvent(orderId, { eventType: "order_ready", fromStatus: "draft", toStatus: "ready", actor: actor ?? null });
    });
    run();
    return this.getDetail(orderId)!;
  }

  hold(id: number, actor: string | null, reason?: string | null): OutboundOrderCoreDetail {
    const orderId = validatePositiveInt("id", id);
    const run = this.db.transaction(() => {
      const order = this.requireOrder(orderId);
      if (!HOLDABLE_STATUSES.has(order.status)) throw new ValidationError("ORDER_STATUS_INVALID");
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE outbound_orders SET status = 'on_hold', on_hold_at = ?, on_hold_by = ?, on_hold_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(ts, actor ?? null, reason ?? null, ts, orderId);
      this.appendEvent(orderId, {
        eventType: "order_held",
        fromStatus: order.status,
        toStatus: "on_hold",
        actor: actor ?? null,
        message: reason ?? null,
      });
    });
    run();
    return this.getDetail(orderId)!;
  }

  /** Restores the status that was active immediately before the most recent hold. */
  release(id: number, actor?: string | null): OutboundOrderCoreDetail {
    const orderId = validatePositiveInt("id", id);
    const run = this.db.transaction(() => {
      const order = this.requireOrder(orderId);
      if (order.status !== "on_hold") throw new ValidationError("ORDER_STATUS_INVALID");
      const lastHold = this.db
        .prepare(
          `SELECT from_status FROM outbound_order_events
           WHERE outbound_order_id = ? AND event_type = 'order_held'
           ORDER BY id DESC LIMIT 1`,
        )
        .get(orderId) as { from_status: string | null } | undefined;
      const restored = (lastHold?.from_status as OutboundOrderCoreStatus | undefined) ?? "draft";
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE outbound_orders SET status = ?, on_hold_at = NULL, on_hold_by = NULL, on_hold_reason = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(restored, ts, orderId);
      this.appendEvent(orderId, {
        eventType: "order_released",
        fromStatus: "on_hold",
        toStatus: restored,
        actor: actor ?? null,
      });
    });
    run();
    return this.getDetail(orderId)!;
  }

  /** True once any line has been allocated/picked/shipped (never possible before Stage 19.2). */
  hasExecutionProgress(orderId: number): boolean {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM outbound_order_items
         WHERE order_id = ? AND (allocated_quantity > 0 OR picked_quantity > 0 OR shipped_quantity > 0)`,
      )
      .get(orderId) as { c: number };
    return row.c > 0;
  }

  cancel(id: number, actor: string | null, reason?: string | null): OutboundOrderCoreDetail {
    const orderId = validatePositiveInt("id", id);
    const run = this.db.transaction(() => {
      const order = this.requireOrder(orderId);
      if (!CANCELLABLE_STATUSES.has(order.status)) throw new ValidationError("ORDER_STATUS_INVALID");
      if (this.hasExecutionProgress(orderId)) throw new ValidationError("ORDER_HAS_EXECUTION_PROGRESS");
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE outbound_orders SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancelled_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(ts, actor ?? null, reason ?? null, ts, orderId);
      this.db
        .prepare(`UPDATE outbound_order_items SET line_status = 'cancelled', updated_at = ? WHERE order_id = ?`)
        .run(ts, orderId);
      this.appendEvent(orderId, {
        eventType: "order_cancelled",
        fromStatus: order.status,
        toStatus: "cancelled",
        actor: actor ?? null,
        message: reason ?? null,
      });
    });
    run();
    return this.getDetail(orderId)!;
  }
}
