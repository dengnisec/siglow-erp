import type { SqliteDatabase } from "../../db/connection.js";
import {
  normalizeBatchNo,
  validatePositiveInt,
  ValidationError,
} from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { assertFormalOrderCannotLegacyComplete } from "../shipment/legacyShipmentGuard.js";
import type {
  OutboundOrder,
  OutboundOrderDetail,
  OutboundOrderItemView,
  OutboundOrderStatus,
  OutboundSourceType,
} from "./outboundTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function mapOrder(row: Record<string, unknown>): OutboundOrder {
  return {
    id: row.id as number,
    order_no: row.order_no as string,
    status: row.status as OutboundOrderStatus,
    source_type: row.source_type as OutboundSourceType,
    source_ref: (row.source_ref as string | null) ?? null,
    remark: (row.remark as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    completed_at: (row.completed_at as string | null) ?? null,
  };
}

function mapItemView(row: Record<string, unknown>): OutboundOrderItemView {
  return {
    id: row.id as number,
    order_id: row.order_id as number,
    product_id: row.product_id as number,
    location_id: row.location_id as number,
    batch_no: (row.batch_no as string | null) ?? null,
    quantity: row.quantity as number,
    remark: (row.remark as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    product_reference: row.product_reference as string,
    product_name: row.product_name as string,
    product_barcode: (row.product_barcode as string | null) ?? null,
    location_code: row.location_code as string,
    warehouse_code: row.warehouse_code as string,
    location_status: row.location_status as string,
  };
}

const ITEM_SELECT = `
  SELECT
    i.*,
    p.reference AS product_reference,
    p.name AS product_name,
    p.barcode AS product_barcode,
    l.location_code AS location_code,
    l.status AS location_status,
    w.code AS warehouse_code
  FROM outbound_order_items i
  JOIN products p ON p.id = i.product_id
  JOIN locations l ON l.id = i.location_id
  JOIN warehouses w ON w.id = l.warehouse_id
`;

export interface UpsertOutboundItemInput {
  orderId: number;
  productId: number;
  locationId: number;
  batchNo?: string | null;
  quantity: number;
  remark?: string | null;
}

export class OutboundService {
  private readonly inventory: InventoryService;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
  }

  allocateOrderNo(now = new Date()): string {
    const key = dayKey(now);
    const existing = this.db
      .prepare(
        "SELECT last_seq FROM outbound_order_sequences WHERE day_key = ?",
      )
      .get(key) as { last_seq: number } | undefined;

    let next: number;
    if (!existing) {
      this.db
        .prepare(
          "INSERT INTO outbound_order_sequences (day_key, last_seq) VALUES (?, 1)",
        )
        .run(key);
      next = 1;
    } else {
      next = existing.last_seq + 1;
      this.db
        .prepare(
          "UPDATE outbound_order_sequences SET last_seq = ? WHERE day_key = ?",
        )
        .run(next, key);
    }
    return `OB${key}${String(next).padStart(4, "0")}`;
  }

  createOrder(input?: {
    remark?: string | null;
    createdBy?: string | null;
  }): OutboundOrder {
    const run = this.db.transaction(() => {
      const ts = nowIso();
      const orderNo = this.allocateOrderNo();
      const result = this.db
        .prepare(
          `INSERT INTO outbound_orders (
             order_no, status, source_type, source_ref, remark, created_by,
             created_at, updated_at, completed_at
           ) VALUES (?, 'draft', 'manual', NULL, ?, ?, ?, ?, NULL)`,
        )
        .run(
          orderNo,
          input?.remark ?? null,
          input?.createdBy ?? null,
          ts,
          ts,
        );
      return Number(result.lastInsertRowid);
    });
    return this.getOrder(run())!;
  }

  getOrder(id: number): OutboundOrder | null {
    const row = this.db
      .prepare("SELECT * FROM outbound_orders WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapOrder(row) : null;
  }

  getDetail(id: number): OutboundOrderDetail | null {
    const order = this.getOrder(id);
    if (!order) return null;
    const items = this.db
      .prepare(`${ITEM_SELECT} WHERE i.order_id = ? ORDER BY i.id`)
      .all(id) as Record<string, unknown>[];
    return { order, items: items.map(mapItemView) };
  }

  listOrders(status?: OutboundOrderStatus | "all"): OutboundOrder[] {
    let rows: Record<string, unknown>[];
    if (!status || status === "all") {
      rows = this.db
        .prepare(
          `SELECT * FROM outbound_orders
           ORDER BY created_at DESC, id DESC`,
        )
        .all() as Record<string, unknown>[];
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM outbound_orders
           WHERE status = ?
           ORDER BY created_at DESC, id DESC`,
        )
        .all(status) as Record<string, unknown>[];
    }
    return rows.map(mapOrder);
  }

  updateOrder(
    id: number,
    input: { remark?: string | null },
  ): OutboundOrder {
    const order = this.requireEditable(id);
    this.db
      .prepare(
        `UPDATE outbound_orders SET remark = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.remark ?? order.remark, nowIso(), id);
    return this.getOrder(id)!;
  }

  startPicking(id: number): OutboundOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status === "picking") return order;
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const result = this.db
      .prepare(
        `UPDATE outbound_orders
         SET status = 'picking', updated_at = ?
         WHERE id = ? AND status = 'draft'`,
      )
      .run(nowIso(), id);
    if (result.changes === 0) {
      throw new ValidationError("ORDER_STATUS_CHANGED");
    }
    return this.getOrder(id)!;
  }

  cancelOrder(id: number): OutboundOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const result = this.db
      .prepare(
        `UPDATE outbound_orders
         SET status = 'cancelled', updated_at = ?
         WHERE id = ? AND status = 'draft'`,
      )
      .run(nowIso(), id);
    if (result.changes === 0) {
      throw new ValidationError("ORDER_STATUS_CHANGED");
    }
    return this.getOrder(id)!;
  }

  deleteDraft(id: number): void {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    this.db.prepare("DELETE FROM outbound_orders WHERE id = ?").run(id);
  }

  upsertItem(input: UpsertOutboundItemInput): OutboundOrderItemView {
    const order = this.requireEditable(input.orderId);
    const quantity = validatePositiveInt("quantity", input.quantity);
    const batchNo = normalizeBatchNo(input.batchNo);

    const product = this.db
      .prepare("SELECT id FROM products WHERE id = ?")
      .get(input.productId) as { id: number } | undefined;
    if (!product) throw new ValidationError("UNKNOWN_PRODUCT");

    const location = this.db
      .prepare("SELECT id, status FROM locations WHERE id = ?")
      .get(input.locationId) as { id: number; status: string } | undefined;
    if (!location) throw new ValidationError("UNKNOWN_LOCATION");
    if (location.status !== "active") {
      throw new ValidationError("LOCATION_NOT_ACTIVE");
    }

    const stock = this.db
      .prepare(
        `SELECT quantity FROM product_locations
         WHERE product_id = ?
           AND location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(input.productId, input.locationId, batchNo) as
      | { quantity: number }
      | undefined;

    const ts = nowIso();
    const existing = this.db
      .prepare(
        `SELECT id, quantity FROM outbound_order_items
         WHERE order_id = ?
           AND product_id = ?
           AND location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(input.orderId, input.productId, input.locationId, batchNo) as
      | { id: number; quantity: number }
      | undefined;

    let itemId: number;
    let finalQty = quantity;
    if (existing) {
      finalQty = existing.quantity + quantity;
      const MAX = 2_147_483_647;
      if (finalQty > MAX) throw new ValidationError("QUANTITY_OVERFLOW");
      if (!stock || stock.quantity < finalQty) {
        throw new ValidationError("INSUFFICIENT_STOCK");
      }
      this.db
        .prepare(
          `UPDATE outbound_order_items
           SET quantity = ?, remark = COALESCE(?, remark), updated_at = ?
           WHERE id = ?`,
        )
        .run(finalQty, input.remark ?? null, ts, existing.id);
      itemId = existing.id;
    } else {
      if (!stock || stock.quantity < quantity) {
        throw new ValidationError("INSUFFICIENT_STOCK");
      }
      const result = this.db
        .prepare(
          `INSERT INTO outbound_order_items (
             order_id, product_id, location_id, batch_no,
             quantity, remark, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.orderId,
          input.productId,
          input.locationId,
          batchNo,
          quantity,
          input.remark ?? null,
          ts,
          ts,
        );
      itemId = Number(result.lastInsertRowid);
    }

    if (order.status === "draft") {
      this.db
        .prepare(
          `UPDATE outbound_orders
           SET status = 'picking', updated_at = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(ts, input.orderId);
    } else {
      this.db
        .prepare(`UPDATE outbound_orders SET updated_at = ? WHERE id = ?`)
        .run(ts, input.orderId);
    }

    const view = this.db
      .prepare(`${ITEM_SELECT} WHERE i.id = ?`)
      .get(itemId) as Record<string, unknown>;
    return mapItemView(view);
  }

  removeItem(orderId: number, itemId: number): void {
    this.requireEditable(orderId);
    const result = this.db
      .prepare(
        `DELETE FROM outbound_order_items WHERE id = ? AND order_id = ?`,
      )
      .run(itemId, orderId);
    if (result.changes === 0) {
      throw new ValidationError("ITEM_NOT_FOUND");
    }
    this.db
      .prepare(`UPDATE outbound_orders SET updated_at = ? WHERE id = ?`)
      .run(nowIso(), orderId);
  }

  complete(id: number): OutboundOrderDetail {
    const started = Date.now();
    const orderRow = this.db
      .prepare(
        `SELECT id, order_no, status, order_type, source_type, staging_order_id
         FROM outbound_orders WHERE id = ?`,
      )
      .get(id) as
      | {
          id: number;
          order_no: string;
          status: string;
          order_type: string | null;
          source_type: string | null;
          staging_order_id: number | null;
        }
      | undefined;
    if (!orderRow) throw new ValidationError("ORDER_NOT_FOUND");
    // Anomaly must persist even when the complete transaction rolls back.
    assertFormalOrderCannotLegacyComplete(this.db, orderRow);

    const run = this.db.transaction(() => {
      const order = this.getOrder(id)!;
      if (order.status === "completed") {
        throw new ValidationError("ORDER_ALREADY_COMPLETED");
      }
      if (order.status !== "picking") {
        throw new ValidationError("ORDER_STATUS_INVALID");
      }

      const items = this.db
        .prepare(`SELECT * FROM outbound_order_items WHERE order_id = ?`)
        .all(id) as Array<{
        id: number;
        product_id: number;
        location_id: number | null;
        batch_no: string | null;
        quantity: number;
      }>;
      if (items.length === 0) {
        throw new ValidationError("ORDER_EMPTY");
      }
      // Stage 19.1: outbound_order_items.location_id is now nullable for formal-order lines
      // that have not gone through picking yet. The legacy pick+complete path only ever
      // operates on location-based rows, so guard against completing anything else.
      if (items.some((item) => item.location_id == null)) {
        throw new ValidationError("ITEM_MISSING_LOCATION");
      }

      const correlationId = InventoryService.newCorrelationId();

      for (const item of items) {
        this.inventory.decreaseInventory({
          productId: item.product_id,
          locationId: item.location_id!,
          batchNo: item.batch_no,
          quantity: item.quantity,
          audit: {
            transactionType: "outbound",
            sourceType: "outbound_order",
            sourceRef: order.order_no,
            sourceId: order.id,
            sourceLineId: item.id,
            correlationId,
            operatorId: order.created_by ?? null,
            operatorNameSnapshot: order.created_by ?? null,
            deviceRef: "Desktop",
          },
        });
      }

      const ts = nowIso();
      const result = this.db
        .prepare(
          `UPDATE outbound_orders
           SET status = 'completed', completed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'picking'`,
        )
        .run(ts, ts, id);
      if (result.changes === 0) {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }
    });

    run();
    const detail = this.getDetail(id);
    if (!detail) throw new Error("Failed to read outbound order after complete");
    console.info(
      `[wms:outbound] complete order=${detail.order.order_no} items=${detail.items.length} durationMs=${Date.now() - started}`,
    );
    return detail;
  }

  listActiveLocations(warehouseId: number): Array<{
    id: number;
    location_code: string;
  }> {
    if (!Number.isInteger(warehouseId) || warehouseId < 1) {
      throw new ValidationError("WAREHOUSE_REQUIRED");
    }
    return this.db
      .prepare(
        `SELECT id, location_code FROM locations
         WHERE warehouse_id = ? AND status = 'active'
         ORDER BY location_code COLLATE NOCASE`,
      )
      .all(warehouseId) as Array<{ id: number; location_code: string }>;
  }

  private requireEditable(id: number): OutboundOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft" && order.status !== "picking") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    return order;
  }
}
