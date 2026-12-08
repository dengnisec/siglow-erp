import { createHash, randomBytes } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import ExcelJS from "exceljs";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { OutboundOrderCoreService } from "../outbound/OutboundOrderCoreService.js";
import { escapeExcelText } from "../cycleCount/CycleCountExportService.js";
import { assertNotLegacyShipmentBypass } from "./legacyShipmentGuard.js";
import type {
  ConfirmShipmentInput,
  CreateShipmentInput,
  ShipmentPartialPolicy,
  ShipmentPreviewResult,
} from "./shipmentTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

interface PickSource {
  outboundOrderLineId: number;
  allocationId: number;
  reservationId: number | null;
  pickingTaskItemId: number | null;
  waveItemId: number | null;
  productId: number;
  inventoryRelationId: number;
  locationId: number;
  batchNo: string | null;
  pickedQuantity: number;
  shortQuantity: number;
}

/**
 * Stage 19.7 shipment confirmation.
 * Formal stock deduction only via InventoryService.shipOutbound inside one IMMEDIATE txn.
 */
export class ShipmentConfirmationService {
  private readonly inventory: InventoryService;
  private readonly outboundCore: OutboundOrderCoreService;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
    this.outboundCore = new OutboundOrderCoreService(db);
  }

  private nextNo(table: "shipment_sequences" | "shipment_confirmation_sequences", prefix: string): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO ${table} (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (this.db.prepare(`SELECT last_seq AS s FROM ${table} WHERE day = ?`).get(day) as { s: number }).s;
    return `${prefix}-${day}-${String(seq).padStart(6, "0")}`;
  }

  private writeEvent(
    shipmentId: number,
    orderId: number,
    eventType: string,
    actor: string | null,
    message: string | null,
    metadata?: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO shipment_events (shipment_id, outbound_order_id, event_type, actor, message, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(shipmentId, orderId, eventType, actor, message, metadata ? JSON.stringify(metadata) : null, nowIso());
  }

  private writeException(
    shipmentId: number | null,
    orderId: number | null,
    code: string,
    message: string,
    actor?: string | null,
    details?: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO shipment_exceptions (
           shipment_id, outbound_order_id, exception_code, severity, message, details_json, actor, created_at
         ) VALUES (?, ?, ?, 'error', ?, ?, ?, ?)`,
      )
      .run(shipmentId, orderId, code, message, details ? JSON.stringify(details) : null, actor ?? null, nowIso());
  }

  private requireOrder(orderId: number): Record<string, unknown> {
    const row = this.db.prepare(`SELECT * FROM outbound_orders WHERE id = ?`).get(orderId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new NotFoundError("ORDER_NOT_FOUND");
    return row;
  }

  private assertEligibleForDraft(order: Record<string, unknown>): void {
    const status = String(order.status);
    if (status !== "picked" && status !== "partially_picked") {
      throw new ValidationError("ORDER_NOT_SHIPPABLE");
    }
  }

  private assertNoActiveExecution(orderId: number): void {
    const task = this.db
      .prepare(
        `SELECT id FROM picking_tasks
         WHERE outbound_order_id = ?
           AND status IN ('created','assigned','in_progress','paused')
         LIMIT 1`,
      )
      .get(orderId) as { id: number } | undefined;
    if (task) {
      this.writeException(null, orderId, "shipment_active_task_exists", "Active picking task exists");
      throw new ValidationError("shipment_active_task_exists");
    }

    const wave = this.db
      .prepare(
        `SELECT w.id FROM picking_wave_orders wo
         JOIN picking_waves w ON w.id = wo.wave_id
         WHERE wo.outbound_order_id = ?
           AND wo.status IN ('included','picking')
           AND w.status IN ('draft','planned','released','assigned','in_progress','paused','stale','conflict')
         LIMIT 1`,
      )
      .get(orderId) as { id: number } | undefined;
    if (wave) {
      this.writeException(null, orderId, "shipment_active_wave_exists", "Active wave exists");
      throw new ValidationError("shipment_active_wave_exists");
    }

    // Reallocation requests may stay open for shortage recovery, but they should not
    // block shipping quantities that were already picked and are ready to leave.
  }

  private alreadyConfirmedForSource(input: {
    reservationId: number | null;
    pickingTaskItemId: number | null;
    waveItemId: number | null;
  }): number {
    const parts: string[] = [];
    const params: unknown[] = [];
    if (input.pickingTaskItemId != null) {
      parts.push(`picking_task_item_id = ?`);
      params.push(input.pickingTaskItemId);
    }
    if (input.waveItemId != null) {
      parts.push(`wave_item_id = ?`);
      params.push(input.waveItemId);
    }
    if (input.reservationId != null) {
      parts.push(`reservation_id = ?`);
      params.push(input.reservationId);
    }
    if (parts.length === 0) return 0;
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(confirmed_ship_quantity), 0) AS q
         FROM shipment_items si
         JOIN shipments s ON s.id = si.shipment_id
         WHERE s.status IN ('confirmed','partially_confirmed','confirming')
           AND (${parts.join(" OR ")})`,
      )
      .get(...params) as { q: number };
    return row.q;
  }

  private collectPickSources(orderId: number): PickSource[] {
    const sources: PickSource[] = [];

    const taskItems = this.db
      .prepare(
        `SELECT pti.*, a.inventory_relation_id AS alloc_relation_id, a.location_id AS alloc_location_id,
                a.batch_no AS alloc_batch_no, a.reservation_id AS alloc_reservation_id
         FROM picking_task_items pti
         JOIN picking_tasks pt ON pt.id = pti.picking_task_id
         JOIN outbound_allocations a ON a.id = pti.allocation_id
         WHERE pt.outbound_order_id = ?
           AND pt.status IN ('completed','completed_with_shortage')
           AND pti.picked_quantity > 0`,
      )
      .all(orderId) as Array<Record<string, unknown>>;

    for (const item of taskItems) {
      sources.push({
        outboundOrderLineId: Number(item.outbound_order_line_id),
        allocationId: Number(item.allocation_id),
        reservationId:
          item.reservation_id != null
            ? Number(item.reservation_id)
            : item.alloc_reservation_id != null
              ? Number(item.alloc_reservation_id)
              : null,
        pickingTaskItemId: Number(item.id),
        waveItemId: null,
        productId: Number(item.product_id),
        inventoryRelationId: Number(item.alloc_relation_id),
        locationId: Number(item.alloc_location_id),
        batchNo: item.batch_no != null ? String(item.batch_no) : item.alloc_batch_no != null ? String(item.alloc_batch_no) : null,
        pickedQuantity: Number(item.picked_quantity),
        shortQuantity: Number(item.short_quantity),
      });
    }

    const waveItems = this.db
      .prepare(
        `SELECT wi.*, a.inventory_relation_id AS alloc_relation_id, a.location_id AS alloc_location_id,
                a.batch_no AS alloc_batch_no, a.reservation_id AS alloc_reservation_id
         FROM picking_wave_task_items wi
         JOIN outbound_allocations a ON a.id = wi.allocation_id
         WHERE wi.outbound_order_id = ?
           AND wi.picked_quantity > 0`,
      )
      .all(orderId) as Array<Record<string, unknown>>;

    for (const item of waveItems) {
      sources.push({
        outboundOrderLineId: Number(item.outbound_order_line_id),
        allocationId: Number(item.allocation_id),
        reservationId:
          item.reservation_id != null
            ? Number(item.reservation_id)
            : item.alloc_reservation_id != null
              ? Number(item.alloc_reservation_id)
              : null,
        pickingTaskItemId: null,
        waveItemId: Number(item.id),
        productId: Number(item.product_id),
        inventoryRelationId: Number(item.alloc_relation_id),
        locationId: Number(item.alloc_location_id),
        batchNo: item.batch_no != null ? String(item.batch_no) : item.alloc_batch_no != null ? String(item.alloc_batch_no) : null,
        pickedQuantity: Number(item.picked_quantity),
        shortQuantity: Number(item.short_quantity),
      });
    }

    return sources;
  }

  createDraft(input: CreateShipmentInput): { shipmentId: number; shipmentNo: string } {
    assertNotLegacyShipmentBypass("shipment_create");
    const orderId = validatePositiveInt("outboundOrderId", input.outboundOrderId);
    const policy: ShipmentPartialPolicy = input.partialPolicy ?? "FULL_ONLY";

    const run = this.db.transaction(() => {
      const existing = this.db
        .prepare(
          `SELECT id, shipment_no FROM shipments
           WHERE outbound_order_id = ? AND status IN ('draft','ready','confirming')
           LIMIT 1`,
        )
        .get(orderId) as { id: number; shipment_no: string } | undefined;
      if (existing) {
        this.db
          .prepare(`UPDATE shipments SET partial_policy = ?, updated_at = ? WHERE id = ?`)
          .run(policy, nowIso(), existing.id);
        return { shipmentId: existing.id, shipmentNo: existing.shipment_no };
      }

      const order = this.requireOrder(orderId);
      this.assertEligibleForDraft(order);
      this.assertNoActiveExecution(orderId);

      const sources = this.collectPickSources(orderId);
      if (sources.length === 0) throw new ValidationError("shipment_pick_source_missing");

      const lines = this.db
        .prepare(`SELECT * FROM outbound_order_items WHERE order_id = ?`)
        .all(orderId) as Array<Record<string, unknown>>;

      let pickedTotal = 0;
      let shortTotal = 0;
      let alreadyShipped = 0;
      for (const line of lines) {
        pickedTotal += Number(line.picked_quantity);
        shortTotal += Number(line.short_quantity);
        alreadyShipped += Number(line.shipped_quantity);
      }
      if (pickedTotal <= 0) throw new ValidationError("shipment_pick_source_missing");

      const ts = nowIso();
      const shipmentNo = this.nextNo("shipment_sequences", "SHIP");
      const res = this.db
        .prepare(
          `INSERT INTO shipments (
             shipment_no, outbound_order_id, warehouse_id, status, shipment_type,
             confirmation_status, partial_policy, picked_quantity, shipped_quantity, short_quantity,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, 'draft', 'outbound', 'none', ?, ?, 0, ?, ?, ?, ?)`,
        )
        .run(
          shipmentNo,
          orderId,
          Number(order.warehouse_id),
          policy,
          pickedTotal,
          shortTotal,
          input.actor ?? null,
          ts,
          ts,
        );
      const shipmentId = Number(res.lastInsertRowid);

      for (const src of sources) {
        const confirmed = this.alreadyConfirmedForSource({
          reservationId: src.reservationId,
          pickingTaskItemId: src.pickingTaskItemId,
          waveItemId: src.waveItemId,
        });
        const confirmable = Math.max(0, src.pickedQuantity - confirmed);
        if (confirmable <= 0) continue;

        if (src.reservationId == null) {
          this.writeException(shipmentId, orderId, "shipment_reservation_missing", "Reservation missing on pick source");
          throw new ValidationError("shipment_reservation_missing");
        }

        const pl = this.db
          .prepare(`SELECT revision FROM product_locations WHERE id = ?`)
          .get(src.inventoryRelationId) as { revision: number } | undefined;

        this.db
          .prepare(
            `INSERT INTO shipment_items (
               shipment_id, outbound_order_id, outbound_order_line_id,
               allocation_id, reservation_id, picking_task_item_id, wave_item_id,
               product_id, inventory_relation_id, location_id, batch_no,
               picked_quantity, requested_ship_quantity, confirmed_ship_quantity, short_quantity,
               inventory_revision_snapshot, status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'pending', ?, ?)`,
          )
          .run(
            shipmentId,
            orderId,
            src.outboundOrderLineId,
            src.allocationId,
            src.reservationId,
            src.pickingTaskItemId,
            src.waveItemId,
            src.productId,
            src.inventoryRelationId,
            src.locationId,
            src.batchNo,
            src.pickedQuantity,
            confirmable,
            src.shortQuantity,
            pl?.revision ?? null,
            ts,
            ts,
          );
      }

      const itemCount = (
        this.db.prepare(`SELECT COUNT(*) AS c FROM shipment_items WHERE shipment_id = ?`).get(shipmentId) as {
          c: number;
        }
      ).c;
      if (itemCount === 0) throw new ValidationError("shipment_pick_source_missing");

      this.db.prepare(`UPDATE shipments SET status = 'ready', updated_at = ? WHERE id = ?`).run(ts, shipmentId);
      this.writeEvent(shipmentId, orderId, "shipment_draft_created", input.actor ?? null, shipmentNo, {
        itemCount,
        alreadyShipped,
        policy,
      });
      this.outboundCore.appendEvent(orderId, {
        eventType: "shipment_draft_created",
        fromStatus: String(order.status),
        toStatus: String(order.status),
        actor: input.actor ?? null,
        message: shipmentNo,
      });

      return { shipmentId, shipmentNo };
    });
    return run();
  }

  getShipment(shipmentId: number): Record<string, unknown> {
    const row = this.db
      .prepare(`SELECT * FROM shipments WHERE id = ?`)
      .get(validatePositiveInt("shipmentId", shipmentId)) as Record<string, unknown> | undefined;
    if (!row) throw new NotFoundError("SHIPMENT_NOT_FOUND");
    return row;
  }

  getDetail(shipmentId: number): Record<string, unknown> {
    const shipment = this.getShipment(shipmentId);
    const shipmentStatus = String(shipment.status);
    const orderLineView = ["partially_confirmed", "confirmed", "confirming"].includes(shipmentStatus);
    const orderId = Number(shipment.outbound_order_id);

    const shipmentItems = this.db
      .prepare(
        `SELECT si.*,
                p.reference AS product_reference,
                p.barcode AS product_barcode,
                p.name AS product_name
         FROM shipment_items si
         LEFT JOIN products p ON p.id = si.product_id
         WHERE si.shipment_id = ?
         ORDER BY si.id`,
      )
      .all(shipmentId) as Array<Record<string, unknown>>;

    const items = orderLineView
      ? (this.db
          .prepare(
            `SELECT oi.id,
                    oi.product_id,
                    oi.ordered_quantity,
                    oi.cancelled_quantity,
                    oi.shipped_quantity,
                    oi.picked_quantity,
                    oi.short_quantity,
                    p.reference AS product_reference,
                    p.barcode AS product_barcode,
                    p.name AS product_name,
                    COALESCE(si.confirmed_ship_quantity, 0) AS confirmed_ship_quantity,
                    COALESCE(si.requested_ship_quantity, 0) AS requested_ship_quantity
             FROM outbound_order_items oi
             JOIN products p ON p.id = oi.product_id
             LEFT JOIN shipment_items si
               ON si.outbound_order_line_id = oi.id AND si.shipment_id = ?
             WHERE oi.order_id = ?
             ORDER BY oi.id`,
          )
          .all(shipmentId, orderId) as Array<Record<string, unknown>>)
      : shipmentItems;

    const events = this.db
      .prepare(`SELECT * FROM shipment_events WHERE shipment_id = ? ORDER BY id DESC LIMIT 200`)
      .all(shipmentId) as Array<Record<string, unknown>>;
    const confirmations = this.db
      .prepare(`SELECT * FROM shipment_confirmations WHERE shipment_id = ? ORDER BY id DESC`)
      .all(shipmentId) as Array<Record<string, unknown>>;
    const links = this.db
      .prepare(`SELECT * FROM shipment_inventory_links WHERE shipment_id = ? ORDER BY id`)
      .all(shipmentId) as Array<Record<string, unknown>>;
    return {
      shipment,
      items,
      shipmentItems,
      itemsScope: orderLineView ? "order_lines" : "shipment_items",
      events,
      confirmations,
      links,
    };
  }

  page(input: {
    warehouseId?: number | null;
    status?: string | null;
    limit?: number;
    cursor?: number | null;
  }): { rows: Array<Record<string, unknown>>; nextCursor: number | null } {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const params: unknown[] = [];
    let sql = `SELECT s.*, o.customer_name, o.required_ship_date, o.order_date, o.order_no AS outbound_order_no
               FROM shipments s
               LEFT JOIN outbound_orders o ON o.id = s.outbound_order_id
               WHERE 1=1`;
    if (input.warehouseId != null) {
      sql += ` AND s.warehouse_id = ?`;
      params.push(validatePositiveInt("warehouseId", input.warehouseId));
    }
    if (input.status) {
      sql += ` AND s.status = ?`;
      params.push(input.status);
    }
    if (input.cursor != null) {
      sql += ` AND s.id < ?`;
      params.push(validatePositiveInt("cursor", input.cursor));
    }
    sql += ` ORDER BY s.id DESC LIMIT ?`;
    params.push(limit + 1);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      rows: page,
      nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null,
    };
  }

  eligibleOrdersPage(input: {
    warehouseId?: number | null;
    limit?: number;
    cursor?: number | null;
  }): { rows: Array<Record<string, unknown>>; nextCursor: number | null } {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const params: unknown[] = [];
    let sql = `SELECT * FROM outbound_orders WHERE status IN ('picked', 'partially_picked')`;
    if (input.warehouseId != null) {
      sql += ` AND warehouse_id = ?`;
      params.push(validatePositiveInt("warehouseId", input.warehouseId));
    }
    if (input.cursor != null) {
      sql += ` AND id < ?`;
      params.push(validatePositiveInt("cursor", input.cursor));
    }
    sql += ` ORDER BY id DESC LIMIT ?`;
    params.push(limit + 20);
    const orders = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const rows: Array<Record<string, unknown>> = [];
    for (const order of orders) {
      const orderId = Number(order.id);
      const agg = this.db
        .prepare(
          `SELECT
             COALESCE(SUM(picked_quantity), 0) AS picked,
             COALESCE(SUM(shipped_quantity), 0) AS shipped,
             COALESCE(SUM(short_quantity), 0) AS short
           FROM outbound_order_items
           WHERE order_id = ?`,
        )
        .get(orderId) as { picked: number; shipped: number; short: number };
      const remainingToShip = Math.max(0, Number(agg.picked) - Number(agg.shipped));
      if (remainingToShip <= 0) continue;
      try {
        this.assertEligibleForDraft(order);
        this.assertNoActiveExecution(orderId);
      } catch {
        continue;
      }
      const draft = this.db
        .prepare(
          `SELECT id, shipment_no, status
           FROM shipments
           WHERE outbound_order_id = ? AND status IN ('draft', 'ready', 'confirming')
           ORDER BY id DESC LIMIT 1`,
        )
        .get(orderId) as { id: number; shipment_no: string; status: string } | undefined;
      rows.push({
        ...order,
        picked_quantity: Number(agg.picked),
        shipped_quantity: Number(agg.shipped),
        short_quantity: Number(agg.short),
        remaining_to_ship: remainingToShip,
        draft_shipment_id: draft?.id ?? null,
        draft_shipment_no: draft?.shipment_no ?? null,
        draft_shipment_status: draft?.status ?? null,
      });
      if (rows.length >= limit + 1) break;
    }
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      rows: page,
      nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null,
    };
  }

  backorderPreview(input: { shipmentId: number; actor?: string | null }): {
    outboundOrderId: number;
    warehouseId: number;
    shipmentId: number;
    missingTotal: number;
    items: Array<{
      productId: number;
      productReference: string;
      missingQuantity: number;
      onHand: number;
      available: number;
    }>;
  } {
    const shipment = this.getShipment(validatePositiveInt("shipmentId", input.shipmentId));
    const shipmentStatus = String(shipment.status);
    if (!["partially_confirmed", "confirmed"].includes(shipmentStatus)) {
      throw new ValidationError("SHIPMENT_NOT_BACKORDER_PREVIEWABLE");
    }

    const orderId = Number(shipment.outbound_order_id);
    const warehouseId = validatePositiveInt("warehouseId", Number(shipment.warehouse_id));

    const missing = this.db
      .prepare(
        `SELECT
           i.product_id AS product_id,
           MAX(COALESCE(i.product_reference_snapshot, p.reference)) AS product_reference,
           SUM(i.ordered_quantity - i.shipped_quantity - i.cancelled_quantity) AS missing_quantity
         FROM outbound_order_items i
         JOIN products p ON p.id = i.product_id
         WHERE i.order_id = ?
           AND (i.ordered_quantity - i.shipped_quantity - i.cancelled_quantity) > 0
         GROUP BY i.product_id`,
      )
      .all(orderId) as Array<Record<string, unknown>>;

    const items: Array<{
      productId: number;
      productReference: string;
      missingQuantity: number;
      onHand: number;
      available: number;
    }> = [];

    let missingTotal = 0;
    for (const row of missing) {
      const productId = Number(row.product_id);
      const productReference = String(row.product_reference ?? "");
      const missingQuantity = Number(row.missing_quantity);
      if (missingQuantity <= 0) continue;

      const onHandRow = this.db
        .prepare(
          `SELECT COALESCE(SUM(pl.quantity), 0) AS on_hand
           FROM product_locations pl
           JOIN locations l ON l.id = pl.location_id
           WHERE l.warehouse_id = ?
             AND pl.product_id = ?
             AND l.status = 'active'`,
        )
        .get(warehouseId, productId) as { on_hand: number };
      const onHand = Number(onHandRow.on_hand);

      const reservedRow = this.db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(r.active_quantity, r.quantity)), 0) AS reserved
           FROM inventory_reservations r
           JOIN product_locations pl ON pl.id = r.inventory_relation_id
           JOIN locations l ON l.id = pl.location_id
           WHERE l.warehouse_id = ?
             AND pl.product_id = ?
             AND r.status = 'active'`,
        )
        .get(warehouseId, productId) as { reserved: number };
      const reserved = Number(reservedRow.reserved);

      const available = Math.max(0, onHand - reserved);
      items.push({
        productId,
        productReference,
        missingQuantity,
        onHand,
        available,
      });
      missingTotal += missingQuantity;
    }

    if (missingTotal <= 0) {
      throw new ValidationError("NO_BACKORDER_MISSING");
    }

    return {
      outboundOrderId: orderId,
      warehouseId,
      shipmentId: Number(shipment.id),
      missingTotal,
      items,
    };
  }

  backorderCreate(input: { shipmentId: number; actor?: string | null; idempotencyKey?: string | null }): {
    backorderOrderId: number;
    backorderOrderNo: string;
    missingTotal: number;
    items: Array<{
      productId: number;
      productReference: string;
      missingQuantity: number;
    }>;
    duplicate: boolean;
  } {
    const preview = this.backorderPreview({ shipmentId: input.shipmentId, actor: input.actor ?? null });
    const orderId = preview.outboundOrderId;
    const missingItems = preview.items.map((i) => ({
      productId: i.productId,
      productReference: i.productReference,
      missingQuantity: i.missingQuantity,
    }));

    const existing = this.db
      .prepare(
        `SELECT r.to_entity_id AS backorder_order_id, o.order_no AS order_no, o.status AS status
         FROM outbound_order_relations r
         JOIN outbound_orders o ON o.id = r.to_entity_id
         WHERE r.from_entity_type = 'outbound_order'
           AND r.from_entity_id = ?
           AND r.relation_type = 'backorder_of'
         ORDER BY r.id DESC
         LIMIT 1`,
      )
      .get(orderId) as { backorder_order_id: number; order_no: string; status: string } | undefined;

    if (existing) {
      // If nothing changes, treat as idempotent. If missing changes, block to avoid confusion.
      const existingTotalRow = this.db
        .prepare(`SELECT total_ordered_quantity AS q FROM outbound_orders WHERE id = ?`)
        .get(existing.backorder_order_id) as { q: number };
      const existingTotal = Number(existingTotalRow.q);
      if (existingTotal === preview.missingTotal) {
        return {
          backorderOrderId: existing.backorder_order_id,
          backorderOrderNo: existing.order_no,
          missingTotal: preview.missingTotal,
          items: missingItems,
          duplicate: true,
        };
      }
      throw new ValidationError("BACKORDER_ALREADY_EXISTS");
    }

    const shipment = this.getShipment(validatePositiveInt("shipmentId", input.shipmentId));
    const order = this.requireOrder(orderId);
    const warehouseId = Number(shipment.warehouse_id);
    const createdBy = input.actor ?? null;
    const backorderNote = `欠货补发单，来源订单：${String(order.order_no)}`;

    const backorder = this.outboundCore.createManual({
      warehouseId,
      createdBy,
      customerCode: (order.customer_code as string | null) ?? null,
      customerName: (order.customer_name as string | null) ?? null,
      shippingName: (order.shipping_name as string | null) ?? null,
      shippingAddress1: (order.shipping_address_1 as string | null) ?? null,
      shippingAddress2: (order.shipping_address_2 as string | null) ?? null,
      shippingCity: (order.shipping_city as string | null) ?? null,
      shippingPostcode: (order.shipping_postcode as string | null) ?? null,
      shippingProvince: (order.shipping_province as string | null) ?? null,
      shippingCountry: (order.shipping_country as string | null) ?? null,
      shippingPhone: (order.shipping_phone as string | null) ?? null,
      shippingEmail: (order.shipping_email as string | null) ?? null,
      requiredShipDate: (order.required_ship_date as string | null) ?? null,
      notes: backorderNote,
      internalNotes: backorderNote,
      lines: missingItems.map((i) => ({
        productId: i.productId,
        orderedQuantity: i.missingQuantity,
      })),
    });

    // Link original order -> backorder order (append-only relations)
    this.outboundCore.insertRelation({
      outboundOrderId: backorder.order.id,
      fromEntityType: "outbound_order",
      fromEntityId: orderId,
      toEntityType: "outbound_order",
      toEntityId: backorder.order.id,
      relationType: "backorder_of",
    });

    this.outboundCore.appendEvent(backorder.order.id, {
      eventType: "backorder_created",
      fromStatus: "draft",
      toStatus: "draft",
      actor: createdBy,
      message: `backorder created from outbound order ${orderId}`,
    });

    return {
      backorderOrderId: backorder.order.id,
      backorderOrderNo: backorder.order.order_no,
      missingTotal: preview.missingTotal,
      items: missingItems,
      duplicate: false,
    };
  }

  eventsPage(shipmentId: number, cursor?: number | null, limit = 50) {
    this.getShipment(shipmentId);
    const lim = Math.min(Math.max(limit, 1), 200);
    const params: unknown[] = [shipmentId];
    let sql = `SELECT * FROM shipment_events WHERE shipment_id = ?`;
    if (cursor != null) {
      sql += ` AND id < ?`;
      params.push(validatePositiveInt("cursor", cursor));
    }
    sql += ` ORDER BY id DESC LIMIT ?`;
    params.push(lim + 1);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > lim;
    const page = hasMore ? rows.slice(0, lim) : rows;
    return {
      rows: page,
      nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null,
    };
  }

  transactionsPage(shipmentId: number, cursor?: number | null, limit = 50) {
    this.getShipment(shipmentId);
    const lim = Math.min(Math.max(limit, 1), 200);
    const params: unknown[] = [shipmentId];
    let sql = `SELECT t.* FROM inventory_transactions t
               JOIN shipment_inventory_links l ON l.inventory_transaction_id = t.id
               WHERE l.shipment_id = ?`;
    if (cursor != null) {
      sql += ` AND t.id < ?`;
      params.push(validatePositiveInt("cursor", cursor));
    }
    sql += ` ORDER BY t.id DESC LIMIT ?`;
    params.push(lim + 1);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > lim;
    const page = hasMore ? rows.slice(0, lim) : rows;
    return {
      rows: page,
      nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null,
    };
  }

  preview(shipmentId: number, actor?: string | null): ShipmentPreviewResult {
    const id = validatePositiveInt("shipmentId", shipmentId);
    const run = this.db.transaction(() => {
      const shipment = this.getShipment(id);
      if (!["draft", "ready"].includes(String(shipment.status))) {
        throw new ValidationError("SHIPMENT_NOT_PREVIEWABLE");
      }
      const orderId = Number(shipment.outbound_order_id);
      const order = this.requireOrder(orderId);
      this.assertEligibleForDraft(order);
      this.assertNoActiveExecution(orderId);

      const items = this.db
        .prepare(`SELECT * FROM shipment_items WHERE shipment_id = ? ORDER BY id`)
        .all(id) as Array<Record<string, unknown>>;

      const warnings: string[] = [];
      const conflicts: string[] = [];
      const inventoryImpact: Array<Record<string, unknown>> = [];
      let confirmableTotal = 0;
      let requestedTotal = 0;

      for (const item of items) {
        const relationId = Number(item.inventory_relation_id);
        const pl = this.db
          .prepare(`SELECT quantity, revision, batch_no FROM product_locations WHERE id = ?`)
          .get(relationId) as { quantity: number; revision: number; batch_no: string | null } | undefined;
        if (!pl) {
          conflicts.push("shipment_inventory_insufficient");
          continue;
        }
        if (
          item.inventory_revision_snapshot != null &&
          Number(item.inventory_revision_snapshot) !== pl.revision
        ) {
          warnings.push("shipment_inventory_revision_changed");
        }
        const batchItem = item.batch_no != null ? String(item.batch_no) : null;
        const batchPl = pl.batch_no != null ? String(pl.batch_no) : null;
        if (batchItem !== batchPl) {
          conflicts.push("shipment_batch_mismatch");
        }

        const resId = item.reservation_id != null ? Number(item.reservation_id) : null;
        if (resId == null) {
          conflicts.push("shipment_reservation_missing");
        } else {
          const res = this.db.prepare(`SELECT * FROM inventory_reservations WHERE id = ?`).get(resId) as
            | Record<string, unknown>
            | undefined;
          if (!res || String(res.status) !== "active") {
            conflicts.push("shipment_reservation_missing");
          } else {
            const active = Number(res.active_quantity != null ? res.active_quantity : res.quantity);
            const want = Number(item.requested_ship_quantity);
            if (active < want) conflicts.push("shipment_reservation_quantity_mismatch");
          }
        }

        const confirmable = Number(item.requested_ship_quantity);
        confirmableTotal += confirmable;
        requestedTotal += confirmable;
        inventoryImpact.push({
          shipmentItemId: Number(item.id),
          inventoryRelationId: relationId,
          locationId: Number(item.location_id),
          batchNo: batchItem,
          onHand: pl.quantity,
          revision: pl.revision,
          delta: -confirmable,
          after: pl.quantity - confirmable,
        });
      }

      const lines = this.db
        .prepare(`SELECT * FROM outbound_order_items WHERE order_id = ?`)
        .all(orderId) as Array<Record<string, unknown>>;
      let orderedTotal = 0;
      let pickedTotal = 0;
      let shippedTotal = 0;
      let shortTotal = 0;
      for (const line of lines) {
        orderedTotal += Number(line.ordered_quantity) - Number(line.cancelled_quantity);
        pickedTotal += Number(line.picked_quantity);
        shippedTotal += Number(line.shipped_quantity);
        shortTotal += Number(line.short_quantity);
      }

      const policy = String(shipment.partial_policy) as ShipmentPartialPolicy;
      const remainingAfterShip = Math.max(0, orderedTotal - shippedTotal - confirmableTotal);
      const canConfirmFull = remainingAfterShip === 0 && shortTotal === 0;
      const requiresPartialApproval = !canConfirmFull || policy === "ALLOW_PARTIAL";

      if (policy === "FULL_ONLY" && (shortTotal > 0 || remainingAfterShip > 0)) {
        warnings.push("shipment_partial_not_allowed");
      }

      const snapshotToken = createHash("sha256")
        .update(
          JSON.stringify({
            shipmentId: id,
            items: items.map((i) => ({
              id: i.id,
              req: i.requested_ship_quantity,
              rev: i.inventory_revision_snapshot,
              res: i.reservation_id,
            })),
            nonce: randomBytes(8).toString("hex"),
          }),
        )
        .digest("hex");

      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE shipments SET snapshot_token = ?, confirmation_status = 'previewed', updated_at = ? WHERE id = ?`,
        )
        .run(snapshotToken, ts, id);
      this.writeEvent(id, orderId, "shipment_previewed", actor ?? null, "Preview", {
        confirmableTotal,
        canConfirmFull,
      });

      return {
        shipmentId: id,
        shipmentNo: String(shipment.shipment_no),
        snapshotToken,
        outboundOrderId: orderId,
        partialPolicy: policy,
        confirmableQuantityTotal: confirmableTotal,
        requestedShipQuantityTotal: requestedTotal,
        orderedQuantityTotal: orderedTotal,
        pickedQuantityTotal: pickedTotal,
        alreadyShippedTotal: shippedTotal,
        shortQuantityTotal: shortTotal,
        remainingQuantityTotal: Math.max(0, orderedTotal - shippedTotal - confirmableTotal),
        canConfirmFull,
        requiresPartialApproval,
        items,
        inventoryImpact,
        warnings,
        conflicts,
      } satisfies ShipmentPreviewResult;
    });
    return run();
  }

  cancel(shipmentId: number, actor?: string | null, reason?: string | null): { shipmentId: number } {
    const id = validatePositiveInt("shipmentId", shipmentId);
    const run = this.db.transaction(() => {
      const shipment = this.getShipment(id);
      if (!["draft", "ready"].includes(String(shipment.status))) {
        throw new ValidationError("SHIPMENT_NOT_CANCELLABLE");
      }
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE shipments
           SET status = 'cancelled', confirmation_status = 'cancelled',
               cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(ts, actor ?? null, reason ?? null, ts, id);
      this.db
        .prepare(`UPDATE shipment_items SET status = 'cancelled', updated_at = ? WHERE shipment_id = ?`)
        .run(ts, id);
      this.writeEvent(id, Number(shipment.outbound_order_id), "shipment_cancelled", actor ?? null, reason ?? null);
      return { shipmentId: id };
    });
    return run();
  }

  confirm(input: ConfirmShipmentInput): {
    shipmentId: number;
    confirmationId: number;
    confirmedQuantity: number;
    duplicate: boolean;
    orderStatus: string;
    shipmentStatus: string;
  } {
    assertNotLegacyShipmentBypass("shipment_confirm");
    const shipmentId = validatePositiveInt("shipmentId", input.shipmentId);
    const idempotencyKey = (input.idempotencyKey ?? "").trim();
    if (!idempotencyKey) throw new ValidationError("IDEMPOTENCY_KEY_REQUIRED");
    const mode = input.mode ?? "full";

    // Idempotent return
    const prior = this.db
      .prepare(`SELECT * FROM shipment_confirmations WHERE idempotency_key = ?`)
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    if (prior && String(prior.status) === "accepted") {
      const shipment = this.getShipment(Number(prior.shipment_id));
      const order = this.requireOrder(Number(shipment.outbound_order_id));
      return {
        shipmentId: Number(prior.shipment_id),
        confirmationId: Number(prior.id),
        confirmedQuantity: Number(prior.confirmed_quantity_total),
        duplicate: true,
        orderStatus: String(order.status),
        shipmentStatus: String(shipment.status),
      };
    }

    const run = this.db.transaction(() => {
      const shipment = this.getShipment(shipmentId);
      if (!["draft", "ready", "confirming"].includes(String(shipment.status))) {
        if (["confirmed", "partially_confirmed"].includes(String(shipment.status))) {
          throw new ValidationError("shipment_duplicate_confirmation");
        }
        throw new ValidationError("SHIPMENT_NOT_CONFIRMABLE");
      }
      const orderId = Number(shipment.outbound_order_id);
      const order = this.requireOrder(orderId);
      this.assertEligibleForDraft(order);
      this.assertNoActiveExecution(orderId);

      if (input.snapshotToken && shipment.snapshot_token && String(shipment.snapshot_token) !== input.snapshotToken) {
        throw new ValidationError("shipment_inventory_revision_changed");
      }

      const policy = String(shipment.partial_policy) as ShipmentPartialPolicy;
      const items = this.db
        .prepare(`SELECT * FROM shipment_items WHERE shipment_id = ? AND status = 'pending' ORDER BY id`)
        .all(shipmentId) as Array<Record<string, unknown>>;
      if (items.length === 0) throw new ValidationError("shipment_pick_source_missing");

      const qtyOverride = new Map<number, number>();
      if (input.itemQuantities) {
        for (const q of input.itemQuantities) {
          qtyOverride.set(
            validatePositiveInt("shipmentItemId", q.shipmentItemId),
            validatePositiveInt("quantity", q.quantity),
          );
        }
      }

      // Aggregate line checks for FULL_ONLY
      const lines = this.db
        .prepare(`SELECT * FROM outbound_order_items WHERE order_id = ?`)
        .all(orderId) as Array<Record<string, unknown>>;
      let orderedTotal = 0;
      let shortTotal = 0;
      let shippedBefore = 0;
      for (const line of lines) {
        orderedTotal += Number(line.ordered_quantity) - Number(line.cancelled_quantity);
        shortTotal += Number(line.short_quantity);
        shippedBefore += Number(line.shipped_quantity);
      }

      let plannedTotal = 0;
      const plans: Array<{ item: Record<string, unknown>; qty: number }> = [];
      for (const item of items) {
        const maxQty = Number(item.requested_ship_quantity);
        const qty = qtyOverride.has(Number(item.id)) ? qtyOverride.get(Number(item.id))! : maxQty;
        if (qty <= 0) continue;
        if (qty > maxQty) {
          this.writeException(shipmentId, orderId, "shipment_quantity_exceeds_picked", "Exceeds picked");
          throw new ValidationError("shipment_quantity_exceeds_picked");
        }
        const line = lines.find((l) => Number(l.id) === Number(item.outbound_order_line_id));
        if (!line) throw new ValidationError("LINE_NOT_FOUND");
        const lineCap =
          Number(line.ordered_quantity) -
          Number(line.cancelled_quantity) -
          Number(line.shipped_quantity);
        if (qty > lineCap) {
          this.writeException(shipmentId, orderId, "shipment_quantity_exceeds_ordered", "Exceeds ordered");
          throw new ValidationError("shipment_quantity_exceeds_ordered");
        }
        plannedTotal += qty;
        plans.push({ item, qty });
      }
      if (plannedTotal <= 0) throw new ValidationError("NO_QUANTITY_TO_SHIP");

      const remainingAfter = orderedTotal - shippedBefore - plannedTotal;
      if (policy === "FULL_ONLY" && (shortTotal > 0 || remainingAfter > 0 || mode === "partial")) {
        this.writeException(shipmentId, orderId, "shipment_partial_not_allowed", "FULL_ONLY rejects partial");
        throw new ValidationError("shipment_partial_not_allowed");
      }
      if (mode === "partial" && policy !== "ALLOW_PARTIAL") {
        throw new ValidationError("shipment_partial_not_allowed");
      }

      const ts = nowIso();
      const actor = input.actor ?? null;
      this.db
        .prepare(`UPDATE shipments SET status = 'confirming', confirmation_status = 'confirming', updated_at = ? WHERE id = ?`)
        .run(ts, shipmentId);

      const confirmationNo = this.nextNo("shipment_confirmation_sequences", "SHIPCFM");
      let confirmedTotal = 0;
      const correlationBase = idempotencyKey;

      for (const plan of plans) {
        const item = plan.item;
        const qty = plan.qty;
        const itemId = Number(item.id);
        const resId = Number(item.reservation_id);
        const allocId = item.allocation_id != null ? Number(item.allocation_id) : null;
        const relationId = Number(item.inventory_relation_id);

        const res = this.db.prepare(`SELECT * FROM inventory_reservations WHERE id = ?`).get(resId) as
          | Record<string, unknown>
          | undefined;
        if (!res || String(res.status) !== "active") {
          throw new ValidationError("shipment_reservation_missing");
        }
        const active = Number(res.active_quantity != null ? res.active_quantity : res.quantity);
        if (active < qty) throw new ValidationError("shipment_reservation_quantity_mismatch");

        const alloc = allocId
          ? (this.db.prepare(`SELECT * FROM outbound_allocations WHERE id = ?`).get(allocId) as
              | Record<string, unknown>
              | undefined)
          : undefined;
        if (alloc) {
          const allocBatch = alloc.batch_no != null ? String(alloc.batch_no) : null;
          const itemBatch = item.batch_no != null ? String(item.batch_no) : null;
          if (allocBatch !== itemBatch) throw new ValidationError("shipment_batch_mismatch");
          if (Number(alloc.inventory_relation_id) !== relationId) {
            throw new ValidationError("shipment_allocation_mismatch");
          }
        }

        const shipResult = this.inventory.shipOutbound({
          inventoryRelationId: relationId,
          quantity: qty,
          expectedRevision:
            item.inventory_revision_snapshot != null ? Number(item.inventory_revision_snapshot) : null,
          shipmentId,
          shipmentItemId: itemId,
          shipmentNo: String(shipment.shipment_no),
          outboundOrderId: orderId,
          allocationId: allocId,
          reservationId: resId,
          idempotencyKey: `${correlationBase}:item:${itemId}`,
          operatorId: actor,
          reason: "shipment_confirmation",
        });

        // Consume reservation (partial or full)
        const newActive = active - qty;
        const newConsumed = Number(res.consumed_quantity ?? 0) + qty;
        if (newActive === 0) {
          this.db
            .prepare(
              `UPDATE inventory_reservations
               SET status = 'consumed', active_quantity = 0, consumed_quantity = ?,
                   released_at = ?, released_by = ?, released_reason = 'shipment_consumed', updated_at = ?
               WHERE id = ?`,
            )
            .run(newConsumed, ts, actor, ts, resId);
        } else {
          this.db
            .prepare(
              `UPDATE inventory_reservations
               SET active_quantity = ?, consumed_quantity = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(newActive, newConsumed, ts, resId);
        }

        this.db
          .prepare(
            `UPDATE shipment_items
             SET confirmed_ship_quantity = confirmed_ship_quantity + ?, status = 'confirmed', updated_at = ?
             WHERE id = ?`,
          )
          .run(qty, ts, itemId);

        this.db
          .prepare(
            `UPDATE outbound_order_items
             SET shipped_quantity = shipped_quantity + ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(qty, ts, Number(item.outbound_order_line_id));

        this.db
          .prepare(
            `INSERT INTO shipment_inventory_links (
               shipment_id, shipment_item_id, inventory_transaction_id, inventory_relation_id,
               reservation_id, allocation_id, quantity, quantity_before, quantity_after,
               revision_before, revision_after, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            shipmentId,
            itemId,
            shipResult.transactionId,
            relationId,
            resId,
            allocId,
            qty,
            shipResult.quantityBefore,
            shipResult.quantityAfter,
            shipResult.revisionBefore,
            shipResult.revisionAfter,
            ts,
          );

        confirmedTotal += qty;
      }

      // Order status: shipped vs partially_shipped (never completed)
      const afterLines = this.db
        .prepare(`SELECT * FROM outbound_order_items WHERE order_id = ?`)
        .all(orderId) as Array<Record<string, unknown>>;
      let ordered = 0;
      let shipped = 0;
      for (const line of afterLines) {
        ordered += Number(line.ordered_quantity) - Number(line.cancelled_quantity);
        shipped += Number(line.shipped_quantity);
      }
      const orderStatus = shipped >= ordered ? "shipped" : "partially_shipped";
      const shipmentStatus = shipped >= ordered ? "confirmed" : "partially_confirmed";

      this.db
        .prepare(
          `UPDATE outbound_orders SET status = ?, updated_at = ? WHERE id = ?`,
        )
        .run(orderStatus, ts, orderId);

      this.db
        .prepare(
          `UPDATE shipments
           SET status = ?, confirmation_status = ?, shipped_quantity = shipped_quantity + ?,
               confirmed_by = ?, confirmed_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          shipmentStatus,
          shipmentStatus === "confirmed" ? "confirmed" : "partial",
          confirmedTotal,
          actor,
          ts,
          ts,
          shipmentId,
        );

      const confRes = this.db
        .prepare(
          `INSERT INTO shipment_confirmations (
             confirmation_no, shipment_id, outbound_order_id, idempotency_key, mode, status,
             snapshot_token, requested_quantity_total, confirmed_quantity_total, actor, result_json, created_at
           ) VALUES (?, ?, ?, ?, ?, 'accepted', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          confirmationNo,
          shipmentId,
          orderId,
          idempotencyKey,
          mode,
          input.snapshotToken ?? shipment.snapshot_token ?? null,
          plannedTotal,
          confirmedTotal,
          actor,
          JSON.stringify({ orderStatus, shipmentStatus }),
          ts,
        );
      const confirmationId = Number(confRes.lastInsertRowid);

      this.writeEvent(shipmentId, orderId, "shipment_confirmed", actor, confirmationNo, {
        confirmedTotal,
        orderStatus,
        shipmentStatus,
      });
      this.outboundCore.appendEvent(orderId, {
        eventType: "shipment_confirmed",
        fromStatus: String(order.status),
        toStatus: orderStatus,
        actor,
        message: String(shipment.shipment_no),
      });

      return {
        shipmentId,
        confirmationId,
        confirmedQuantity: confirmedTotal,
        duplicate: false,
        orderStatus,
        shipmentStatus,
      };
    });

    try {
      return run.immediate();
    } catch (err) {
      const again = this.db
        .prepare(`SELECT * FROM shipment_confirmations WHERE idempotency_key = ?`)
        .get(idempotencyKey) as Record<string, unknown> | undefined;
      if (again && String(again.status) === "accepted") {
        const shipment = this.getShipment(Number(again.shipment_id));
        const order = this.requireOrder(Number(shipment.outbound_order_id));
        return {
          shipmentId: Number(again.shipment_id),
          confirmationId: Number(again.id),
          confirmedQuantity: Number(again.confirmed_quantity_total),
          duplicate: true,
          orderStatus: String(order.status),
          shipmentStatus: String(shipment.status),
        };
      }
      throw err;
    }
  }

  /** Spreadsheet of shippable lines (codigobarras / nombre / cant.) for carrier handoff. */
  async buildShippableExport(shipmentId: number): Promise<{
    buffer: Buffer;
    fileName: string;
    rowCount: number;
    customerName: string | null;
  }> {
    const id = validatePositiveInt("shipmentId", shipmentId);
    const shipment = this.getShipment(id);
    const order = this.requireOrder(Number(shipment.outbound_order_id));
    const status = String(shipment.status);
    const afterConfirm = ["partially_confirmed", "confirmed", "confirming"].includes(status);

    const items = this.db
      .prepare(
        `SELECT si.*,
                p.barcode AS product_barcode,
                p.name AS product_name
         FROM shipment_items si
         LEFT JOIN products p ON p.id = si.product_id
         WHERE si.shipment_id = ?
         ORDER BY si.id`,
      )
      .all(id) as Array<Record<string, unknown>>;

    const shippable = items
      .map((item) => {
        const requested = Number(item.requested_ship_quantity ?? 0);
        const confirmed = Number(item.confirmed_ship_quantity ?? 0);
        const qty = afterConfirm ? confirmed : requested;
        return { item, qty };
      })
      .filter((row) => row.qty > 0);

    if (shippable.length === 0) throw new ValidationError("NO_SHIPPABLE_ITEMS");

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Sheet1");
    sheet.addRow(["codigobarras", "nombre", "precio", "dto", "dto2", "cant."]);
    for (const row of shippable) {
      const item = row.item;
      const dataRow = sheet.addRow([
        escapeExcelText(String(item.product_barcode ?? "")),
        escapeExcelText(String(item.product_name ?? "")),
        "",
        "",
        "",
        row.qty,
      ]);
      dataRow.getCell(6).value = row.qty;
      dataRow.getCell(6).numFmt = "0";
    }

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const customerName = (order.customer_name as string | null) ?? null;
    return {
      buffer,
      fileName: buildShippableExportFileName(customerName),
      rowCount: shippable.length,
      customerName,
    };
  }
}

function buildShippableExportFileName(customerName: string | null, at = new Date()): string {
  const base =
    (customerName ?? "shipment")
      .replace(/[<>:"/\\|?*]/g, "")
      .replace(/\s+/g, " ")
      .trim() || "shipment";
  const day = String(at.getDate()).padStart(2, "0");
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const year = at.getFullYear();
  return `${base} ${day}-${month}-${year}`;
}
