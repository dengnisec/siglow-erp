import type { SqliteDatabase } from "../../db/connection.js";
import {
  normalizeBatchNo,
  validatePositiveInt,
  ValidationError,
} from "../../db/validation.js";
import { LocationRepository } from "../../db/repositories/LocationRepository.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { PutawayTaskService } from "../putaway/PutawayTaskService.js";
import { STAGING_ROLES } from "../putaway/putawayTypes.js";
import type {
  InboundOrder,
  InboundOrderDetail,
  InboundOrderItemView,
  InboundOrderStatus,
  InboundPutawayTaskRef,
  InboundSourceType,
} from "./inboundTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function mapOrder(row: Record<string, unknown>): InboundOrder {
  return {
    id: row.id as number,
    order_no: row.order_no as string,
    status: row.status as InboundOrderStatus,
    source_type: row.source_type as InboundSourceType,
    source_ref: (row.source_ref as string | null) ?? null,
    remark: (row.remark as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    completed_at: (row.completed_at as string | null) ?? null,
  };
}

function mapItemView(row: Record<string, unknown>): InboundOrderItemView {
  return {
    id: row.id as number,
    order_id: row.order_id as number,
    product_id: row.product_id as number,
    location_id: row.location_id as number,
    batch_no: (row.batch_no as string | null) ?? null,
    expected_qty: row.expected_qty as number,
    received_qty: row.received_qty as number,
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
  FROM inbound_order_items i
  JOIN products p ON p.id = i.product_id
  JOIN locations l ON l.id = i.location_id
  JOIN warehouses w ON w.id = l.warehouse_id
`;

export interface UpsertInboundItemInput {
  orderId: number;
  productId: number;
  locationId: number;
  batchNo?: string | null;
  receivedQty: number;
  expectedQty?: number;
  remark?: string | null;
}

export class InboundService {
  private readonly inventory: InventoryService;
  private readonly putaway: PutawayTaskService;
  private readonly locations: LocationRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
    this.putaway = new PutawayTaskService(db);
    this.locations = new LocationRepository(db);
  }

  /** Allocate next IBYYYYMMDD#### in a transaction-safe way. */
  allocateOrderNo(now = new Date()): string {
    const key = dayKey(now);
    const existing = this.db
      .prepare(
        "SELECT last_seq FROM inbound_order_sequences WHERE day_key = ?",
      )
      .get(key) as { last_seq: number } | undefined;

    let next: number;
    if (!existing) {
      this.db
        .prepare(
          "INSERT INTO inbound_order_sequences (day_key, last_seq) VALUES (?, 1)",
        )
        .run(key);
      next = 1;
    } else {
      next = existing.last_seq + 1;
      this.db
        .prepare(
          "UPDATE inbound_order_sequences SET last_seq = ? WHERE day_key = ?",
        )
        .run(next, key);
    }
    return `IB${key}${String(next).padStart(4, "0")}`;
  }

  createOrder(input?: {
    remark?: string | null;
    createdBy?: string | null;
  }): InboundOrder {
    const run = this.db.transaction(() => {
      const ts = nowIso();
      const orderNo = this.allocateOrderNo();
      const result = this.db
        .prepare(
          `INSERT INTO inbound_orders (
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
    const id = run();
    const order = this.getOrder(id);
    if (!order) throw new Error("Failed to read inbound order after create");
    return order;
  }

  getOrder(id: number): InboundOrder | null {
    const row = this.db
      .prepare("SELECT * FROM inbound_orders WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapOrder(row) : null;
  }

  getDetail(id: number): InboundOrderDetail | null {
    const order = this.getOrder(id);
    if (!order) return null;
    const items = this.db
      .prepare(`${ITEM_SELECT} WHERE i.order_id = ? ORDER BY i.id`)
      .all(id) as Record<string, unknown>[];
    return {
      order,
      items: items.map(mapItemView),
      putawayTasks: this.listPutawayTasks(order.order_no),
    };
  }

  listOrders(status?: InboundOrderStatus | "all"): InboundOrder[] {
    let rows: Record<string, unknown>[];
    if (!status || status === "all") {
      rows = this.db
        .prepare(
          `SELECT * FROM inbound_orders
           ORDER BY created_at DESC, id DESC`,
        )
        .all() as Record<string, unknown>[];
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM inbound_orders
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
  ): InboundOrder {
    const order = this.requireEditable(id);
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE inbound_orders SET remark = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.remark ?? order.remark, ts, id);
    return this.getOrder(id)!;
  }

  startReceiving(id: number): InboundOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status === "receiving") return order;
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const ts = nowIso();
    const result = this.db
      .prepare(
        `UPDATE inbound_orders
         SET status = 'receiving', updated_at = ?
         WHERE id = ? AND status = 'draft'`,
      )
      .run(ts, id);
    if (result.changes === 0) {
      throw new ValidationError("ORDER_STATUS_CHANGED");
    }
    return this.getOrder(id)!;
  }

  cancelOrder(id: number): InboundOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const ts = nowIso();
    const result = this.db
      .prepare(
        `UPDATE inbound_orders
         SET status = 'cancelled', updated_at = ?
         WHERE id = ? AND status = 'draft'`,
      )
      .run(ts, id);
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
    this.db.prepare("DELETE FROM inbound_orders WHERE id = ?").run(id);
  }

  upsertItem(input: UpsertInboundItemInput): InboundOrderItemView {
    const order = this.requireEditable(input.orderId);
    const receivedQty = validatePositiveInt("received_qty", input.receivedQty);
    const expectedQty =
      input.expectedQty === undefined
        ? receivedQty
        : validatePositiveInt("expected_qty", input.expectedQty);
    const batchNo = normalizeBatchNo(input.batchNo);

    const product = this.db
      .prepare("SELECT id FROM products WHERE id = ?")
      .get(input.productId) as { id: number } | undefined;
    if (!product) throw new ValidationError("UNKNOWN_PRODUCT");

    this.requireStagingLocation(input.locationId);

    const ts = nowIso();
    const existing = this.db
      .prepare(
        `SELECT id, received_qty FROM inbound_order_items
         WHERE order_id = ?
           AND product_id = ?
           AND location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(input.orderId, input.productId, input.locationId, batchNo) as
      | { id: number; received_qty: number }
      | undefined;

    let itemId: number;
    if (existing) {
      const merged = existing.received_qty + receivedQty;
      const MAX = 2_147_483_647;
      if (merged > MAX) throw new ValidationError("QUANTITY_OVERFLOW");
      this.db
        .prepare(
          `UPDATE inbound_order_items
           SET received_qty = ?, expected_qty = ?, remark = COALESCE(?, remark), updated_at = ?
           WHERE id = ?`,
        )
        .run(merged, merged, input.remark ?? null, ts, existing.id);
      itemId = existing.id;
    } else {
      const result = this.db
        .prepare(
          `INSERT INTO inbound_order_items (
             order_id, product_id, location_id, batch_no,
             expected_qty, received_qty, remark, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.orderId,
          input.productId,
          input.locationId,
          batchNo,
          expectedQty,
          receivedQty,
          input.remark ?? null,
          ts,
          ts,
        );
      itemId = Number(result.lastInsertRowid);
    }

    // Auto draft → receiving when first line exists
    if (order.status === "draft") {
      this.db
        .prepare(
          `UPDATE inbound_orders
           SET status = 'receiving', updated_at = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(ts, input.orderId);
    } else {
      this.db
        .prepare(`UPDATE inbound_orders SET updated_at = ? WHERE id = ?`)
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
        `DELETE FROM inbound_order_items WHERE id = ? AND order_id = ?`,
      )
      .run(itemId, orderId);
    if (result.changes === 0) {
      throw new ValidationError("ITEM_NOT_FOUND");
    }
    this.db
      .prepare(`UPDATE inbound_orders SET updated_at = ? WHERE id = ?`)
      .run(nowIso(), orderId);
  }

  /**
   * Complete receiving: single transaction, optimistic status check,
   * InventoryService increases + ledger rows.
   */
  complete(id: number): InboundOrderDetail {
    const started = Date.now();
    const run = this.db.transaction(() => {
      const order = this.getOrder(id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      if (order.status === "completed") {
        throw new ValidationError("ORDER_ALREADY_COMPLETED");
      }
      if (order.status !== "receiving") {
        throw new ValidationError("ORDER_STATUS_INVALID");
      }

      const items = this.db
        .prepare(`SELECT * FROM inbound_order_items WHERE order_id = ?`)
        .all(id) as Array<{
        id: number;
        product_id: number;
        location_id: number;
        batch_no: string | null;
        received_qty: number;
      }>;
      if (items.length === 0) {
        throw new ValidationError("ORDER_EMPTY");
      }

      const correlationId = InventoryService.newCorrelationId();

      for (const item of items) {
        validatePositiveInt("received_qty", item.received_qty);
        const loc = this.requireStagingLocation(item.location_id);
        const product = this.db
          .prepare("SELECT id FROM products WHERE id = ?")
          .get(item.product_id) as { id: number } | undefined;
        if (!product) throw new ValidationError("UNKNOWN_PRODUCT");

        const increased = this.inventory.increaseInventory({
          productId: item.product_id,
          locationId: item.location_id,
          batchNo: item.batch_no,
          quantity: item.received_qty,
          audit: {
            transactionType: "inbound",
            sourceType: "inbound_order",
            sourceRef: order.order_no,
            sourceId: order.id,
            sourceLineId: item.id,
            correlationId,
            operatorId: order.created_by ?? null,
            operatorNameSnapshot: order.created_by ?? null,
            deviceRef: "Desktop",
          },
        });

        this.putaway.createTask({
          warehouseId: loc.warehouse_id,
          sourceType: "receiving",
          sourceId: order.order_no,
          sourceLineId: String(item.id),
          inventoryRelationId: increased.productLocation.id,
          productId: item.product_id,
          batchNo: item.batch_no,
          quantityToPutaway: item.received_qty,
          currentLocationId: item.location_id,
          createdBy: order.created_by,
        });
      }

      const ts = nowIso();
      const result = this.db
        .prepare(
          `UPDATE inbound_orders
           SET status = 'completed', completed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'receiving' AND status <> 'completed'`,
        )
        .run(ts, ts, id);
      if (result.changes === 0) {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }
    });

    run();
    const detail = this.getDetail(id);
    if (!detail) throw new Error("Failed to read order after complete");
    console.info(
      `[wms:inbound] complete order=${detail.order.order_no} items=${detail.items.length} durationMs=${Date.now() - started}`,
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
    this.ensureDefaultReceivingLocation(warehouseId);
    const roles = [...STAGING_ROLES];
    return this.db
      .prepare(
        `SELECT id, location_code FROM locations
         WHERE warehouse_id = ? AND status = 'active'
           AND location_role IN (${roles.map(() => "?").join(",")})
         ORDER BY location_code COLLATE NOCASE`,
      )
      .all(warehouseId, ...roles) as Array<{ id: number; location_code: string }>;
  }

  private listPutawayTasks(orderNo: string): InboundPutawayTaskRef[] {
    const rows = this.db
      .prepare(
        `SELECT id, task_no, status, quantity_to_putaway, quantity_putaway
         FROM putaway_tasks
         WHERE source_type = 'receiving' AND source_id = ?
         ORDER BY id`,
      )
      .all(orderNo) as Array<{
      id: number;
      task_no: string;
      status: string;
      quantity_to_putaway: number;
      quantity_putaway: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      taskNo: row.task_no,
      status: row.status,
      remainingQuantity: row.quantity_to_putaway - row.quantity_putaway,
    }));
  }

  private requireStagingLocation(locationId: number): {
    id: number;
    warehouse_id: number;
    status: string;
    location_role: string;
  } {
    const location = this.db
      .prepare(
        `SELECT id, warehouse_id, status, location_role FROM locations WHERE id = ?`,
      )
      .get(locationId) as
      | {
          id: number;
          warehouse_id: number;
          status: string;
          location_role: string;
        }
      | undefined;
    if (!location) throw new ValidationError("UNKNOWN_LOCATION");
    if (location.status !== "active") {
      throw new ValidationError("LOCATION_NOT_ACTIVE");
    }
    if (!STAGING_ROLES.has(location.location_role)) {
      throw new ValidationError("LOCATION_NOT_STAGING");
    }
    return location;
  }

  /** If the warehouse has no receiving/returns location, create RCV-01-01-01. */
  private ensureDefaultReceivingLocation(warehouseId: number): void {
    const existing = this.db
      .prepare(
        `SELECT id FROM locations
         WHERE warehouse_id = ? AND status = 'active'
           AND location_role IN ('receiving', 'returns')
         LIMIT 1`,
      )
      .get(warehouseId) as { id: number } | undefined;
    if (existing) return;

    const warehouse = this.db
      .prepare(`SELECT id FROM warehouses WHERE id = ?`)
      .get(warehouseId);
    if (!warehouse) throw new ValidationError("WAREHOUSE_REQUIRED");

    for (let position = 1; position <= 20; position += 1) {
      const code = `RCV-01-01-${String(position).padStart(2, "0")}`;
      const byCode = this.db
        .prepare(
          `SELECT id, location_role, status FROM locations
           WHERE warehouse_id = ? AND location_code = ?`,
        )
        .get(warehouseId, code) as
        | { id: number; location_role: string; status: string }
        | undefined;
      if (byCode) {
        if (byCode.status === "active" && byCode.location_role === "storage") {
          this.db
            .prepare(
              `UPDATE locations SET location_role = 'receiving' WHERE id = ?`,
            )
            .run(byCode.id);
          return;
        }
        continue;
      }
      const created = this.locations.create({
        warehouse_id: warehouseId,
        aisle: "RCV",
        zone: 1,
        level: 1,
        position,
        status: "active",
      });
      this.db
        .prepare(`UPDATE locations SET location_role = 'receiving' WHERE id = ?`)
        .run(created.id);
      return;
    }
    throw new ValidationError("NO_RECEIVING_LOCATION");
  }

  private requireEditable(id: number): InboundOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft" && order.status !== "receiving") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    return order;
  }
}
