import type { SqliteDatabase } from "../../db/connection.js";
import {
  normalizeBatchNo,
  validatePositiveInt,
  ValidationError,
} from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import type {
  TransferOrder,
  TransferOrderDetail,
  TransferOrderItemView,
  TransferOrderStatus,
} from "./transferTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function mapOrder(row: Record<string, unknown>): TransferOrder {
  return {
    id: row.id as number,
    order_no: row.order_no as string,
    status: row.status as TransferOrderStatus,
    remark: (row.remark as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    completed_at: (row.completed_at as string | null) ?? null,
  };
}

function mapItemView(row: Record<string, unknown>): TransferOrderItemView {
  return {
    id: row.id as number,
    order_id: row.order_id as number,
    product_id: row.product_id as number,
    source_location_id: row.source_location_id as number,
    target_location_id: row.target_location_id as number,
    batch_no: (row.batch_no as string | null) ?? null,
    quantity: row.quantity as number,
    remark: (row.remark as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    product_reference: row.product_reference as string,
    product_name: row.product_name as string,
    product_barcode: (row.product_barcode as string | null) ?? null,
    source_location_code: row.source_location_code as string,
    source_warehouse_code: row.source_warehouse_code as string,
    source_location_status: row.source_location_status as string,
    target_location_code: row.target_location_code as string,
    target_warehouse_code: row.target_warehouse_code as string,
    target_location_status: row.target_location_status as string,
  };
}

const ITEM_SELECT = `
  SELECT
    i.*,
    p.reference AS product_reference,
    p.name AS product_name,
    p.barcode AS product_barcode,
    sl.location_code AS source_location_code,
    sl.status AS source_location_status,
    sw.code AS source_warehouse_code,
    tl.location_code AS target_location_code,
    tl.status AS target_location_status,
    tw.code AS target_warehouse_code
  FROM transfer_order_items i
  JOIN products p ON p.id = i.product_id
  JOIN locations sl ON sl.id = i.source_location_id
  JOIN warehouses sw ON sw.id = sl.warehouse_id
  JOIN locations tl ON tl.id = i.target_location_id
  JOIN warehouses tw ON tw.id = tl.warehouse_id
`;

export interface UpsertTransferItemInput {
  orderId: number;
  productId: number;
  sourceLocationId: number;
  targetLocationId: number;
  batchNo?: string | null;
  quantity: number;
  remark?: string | null;
}

export class TransferService {
  private readonly inventory: InventoryService;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
  }

  allocateOrderNo(now = new Date()): string {
    const key = dayKey(now);
    const existing = this.db
      .prepare(
        "SELECT last_seq FROM transfer_order_sequences WHERE day_key = ?",
      )
      .get(key) as { last_seq: number } | undefined;

    let next: number;
    if (!existing) {
      this.db
        .prepare(
          "INSERT INTO transfer_order_sequences (day_key, last_seq) VALUES (?, 1)",
        )
        .run(key);
      next = 1;
    } else {
      next = existing.last_seq + 1;
      this.db
        .prepare(
          "UPDATE transfer_order_sequences SET last_seq = ? WHERE day_key = ?",
        )
        .run(next, key);
    }
    return `TR${key}${String(next).padStart(4, "0")}`;
  }

  createOrder(input?: {
    remark?: string | null;
    createdBy?: string | null;
  }): TransferOrder {
    const run = this.db.transaction(() => {
      const ts = nowIso();
      const orderNo = this.allocateOrderNo();
      const result = this.db
        .prepare(
          `INSERT INTO transfer_orders (
             order_no, status, remark, created_by,
             created_at, updated_at, completed_at
           ) VALUES (?, 'draft', ?, ?, ?, ?, NULL)`,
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

  getOrder(id: number): TransferOrder | null {
    const row = this.db
      .prepare("SELECT * FROM transfer_orders WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapOrder(row) : null;
  }

  getDetail(id: number): TransferOrderDetail | null {
    const order = this.getOrder(id);
    if (!order) return null;
    const items = this.db
      .prepare(`${ITEM_SELECT} WHERE i.order_id = ? ORDER BY i.id`)
      .all(id) as Record<string, unknown>[];
    return { order, items: items.map(mapItemView) };
  }

  listOrders(status?: TransferOrderStatus | "all"): TransferOrder[] {
    let rows: Record<string, unknown>[];
    if (!status || status === "all") {
      rows = this.db
        .prepare(
          `SELECT * FROM transfer_orders
           ORDER BY created_at DESC, id DESC`,
        )
        .all() as Record<string, unknown>[];
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM transfer_orders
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
  ): TransferOrder {
    const order = this.requireEditable(id);
    this.db
      .prepare(
        `UPDATE transfer_orders SET remark = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.remark ?? order.remark, nowIso(), id);
    return this.getOrder(id)!;
  }

  startTransferring(id: number): TransferOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status === "transferring") return order;
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const result = this.db
      .prepare(
        `UPDATE transfer_orders
         SET status = 'transferring', updated_at = ?
         WHERE id = ? AND status = 'draft'`,
      )
      .run(nowIso(), id);
    if (result.changes === 0) {
      throw new ValidationError("ORDER_STATUS_CHANGED");
    }
    return this.getOrder(id)!;
  }

  cancelOrder(id: number): TransferOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const result = this.db
      .prepare(
        `UPDATE transfer_orders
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
    this.db.prepare("DELETE FROM transfer_orders WHERE id = ?").run(id);
  }

  upsertItem(input: UpsertTransferItemInput): TransferOrderItemView {
    const order = this.requireEditable(input.orderId);
    const quantity = validatePositiveInt("quantity", input.quantity);
    const batchNo = normalizeBatchNo(input.batchNo);

    if (input.sourceLocationId === input.targetLocationId) {
      throw new ValidationError("SAME_LOCATION");
    }

    const product = this.db
      .prepare("SELECT id FROM products WHERE id = ?")
      .get(input.productId) as { id: number } | undefined;
    if (!product) throw new ValidationError("UNKNOWN_PRODUCT");

    this.assertLocationActive(
      input.sourceLocationId,
      "SOURCE_LOCATION_NOT_ACTIVE",
    );
    this.assertLocationActive(
      input.targetLocationId,
      "TARGET_LOCATION_NOT_ACTIVE",
    );

    // Soft check source stock at edit time (hard check on complete)
    const stock = this.db
      .prepare(
        `SELECT quantity FROM product_locations
         WHERE product_id = ?
           AND location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(input.productId, input.sourceLocationId, batchNo) as
      | { quantity: number }
      | undefined;
    if (!stock || stock.quantity < quantity) {
      // When merging, check against merged total below
    }

    const ts = nowIso();
    const existing = this.db
      .prepare(
        `SELECT id, quantity FROM transfer_order_items
         WHERE order_id = ?
           AND product_id = ?
           AND source_location_id = ?
           AND target_location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(
        input.orderId,
        input.productId,
        input.sourceLocationId,
        input.targetLocationId,
        batchNo,
      ) as { id: number; quantity: number } | undefined;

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
          `UPDATE transfer_order_items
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
          `INSERT INTO transfer_order_items (
             order_id, product_id, source_location_id, target_location_id,
             batch_no, quantity, remark, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.orderId,
          input.productId,
          input.sourceLocationId,
          input.targetLocationId,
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
          `UPDATE transfer_orders
           SET status = 'transferring', updated_at = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(ts, input.orderId);
    } else {
      this.db
        .prepare(`UPDATE transfer_orders SET updated_at = ? WHERE id = ?`)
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
        `DELETE FROM transfer_order_items WHERE id = ? AND order_id = ?`,
      )
      .run(itemId, orderId);
    if (result.changes === 0) {
      throw new ValidationError("ITEM_NOT_FOUND");
    }
    this.db
      .prepare(`UPDATE transfer_orders SET updated_at = ? WHERE id = ?`)
      .run(nowIso(), orderId);
  }

  complete(id: number): TransferOrderDetail {
    const started = Date.now();
    const run = this.db.transaction(() => {
      const order = this.getOrder(id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      if (order.status === "completed") {
        throw new ValidationError("ORDER_ALREADY_COMPLETED");
      }
      if (order.status !== "transferring") {
        throw new ValidationError("ORDER_STATUS_INVALID");
      }

      const items = this.db
        .prepare(`SELECT * FROM transfer_order_items WHERE order_id = ?`)
        .all(id) as Array<{
        id: number;
        product_id: number;
        source_location_id: number;
        target_location_id: number;
        batch_no: string | null;
        quantity: number;
      }>;
      if (items.length === 0) {
        throw new ValidationError("ORDER_EMPTY");
      }

      const correlationId = InventoryService.newCorrelationId();

      for (const item of items) {
        this.inventory.transferInventory({
          productId: item.product_id,
          sourceLocationId: item.source_location_id,
          targetLocationId: item.target_location_id,
          batchNo: item.batch_no,
          quantity: item.quantity,
          sourceRef: order.order_no,
          sourceId: order.id,
          sourceLineId: item.id,
          correlationId,
          operatorId: order.created_by ?? null,
          operatorNameSnapshot: order.created_by ?? null,
          deviceRef: "Desktop",
        });
      }

      const ts = nowIso();
      const result = this.db
        .prepare(
          `UPDATE transfer_orders
           SET status = 'completed', completed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'transferring'`,
        )
        .run(ts, ts, id);
      if (result.changes === 0) {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }
    });

    run();
    const detail = this.getDetail(id);
    if (!detail) throw new Error("Failed to read transfer order after complete");
    console.info(
      `[wms:transfer] complete order=${detail.order.order_no} items=${detail.items.length} durationMs=${Date.now() - started}`,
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

  private assertLocationActive(locationId: number, code: string): void {
    const loc = this.db
      .prepare("SELECT id, status FROM locations WHERE id = ?")
      .get(locationId) as { id: number; status: string } | undefined;
    if (!loc) throw new ValidationError("UNKNOWN_LOCATION");
    if (loc.status !== "active") throw new ValidationError(code);
  }

  private requireEditable(id: number): TransferOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft" && order.status !== "transferring") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    return order;
  }
}
