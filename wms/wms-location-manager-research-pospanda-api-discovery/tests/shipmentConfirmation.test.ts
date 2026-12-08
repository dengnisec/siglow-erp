import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import { OutboundService } from "../src/services/outbound/OutboundService.js";
import { RoutingService } from "../src/services/routing/RoutingService.js";
import { PickingExecutionService } from "../src/services/picking/PickingExecutionService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import {
  ShipmentConfirmationService,
  assertNotLegacyShipmentBypass,
  assertShipmentPermission,
} from "../src/services/shipment/index.js";

describe("Shipment confirmation (Stage 19.7)", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let allocation: AllocationService;
  let routing: RoutingService;
  let tasks: PickingTaskService;
  let exec: PickingExecutionService;
  let shipments: ShipmentConfirmationService;
  let legacy: OutboundService;
  let warehouseId: number;
  let productId: number;
  let locationId: number;
  let locationCode: string;
  let barcode: string;
  let orderId: number;
  let onHand: number;
  let revision: number;
  let txnCount: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    core = new OutboundOrderCoreService(db);
    allocation = new AllocationService(db);
    routing = new RoutingService(db);
    tasks = new PickingTaskService(db);
    exec = new PickingExecutionService(db);
    shipments = new ShipmentConfirmationService(db);
    legacy = new OutboundService(db);

    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locations = new LocationRepository(db);
    const productLocations = new ProductLocationRepository(db);

    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    barcode = "BC-SHIP-1";
    productId = products.create({ reference: "P-SHIP", name: "Ship Product", barcode }).id;
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    });
    locationId = loc.id;
    locationCode = loc.location_code;
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(locationId);
    productLocations.create({
      product_id: productId,
      location_id: locationId,
      quantity: 50,
      batch_no: "BATCH-S",
    });

    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 8 }],
      createdBy: "tester",
    });
    orderId = detail.order.id;
    core.setReady(orderId, "tester");
    allocation.commit({ orderId, strategyCode: "FIFO", allowPartial: false });
    routing.commit({ orderId, strategyCode: "LOCATION_SEQUENCE", actor: "tester" });

    const pl = db.prepare(`SELECT quantity, revision FROM product_locations LIMIT 1`).get() as {
      quantity: number;
      revision: number;
    };
    onHand = pl.quantity;
    revision = pl.revision;
    txnCount = (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c;
  });

  function completePick(pickQty = 8, shortQty = 0): void {
    const created = tasks.create({ outboundOrderId: orderId, actor: "tester" });
    tasks.assign({
      taskId: created.taskId,
      operatorId: "op1",
      operatorName: "Op",
      deviceId: "dev-1",
    });
    tasks.start(created.taskId, "tester");
    const detail = tasks.getDetail(created.taskId);
    const item = detail.items[0]!;
    exec.scanLocation({
      taskId: created.taskId,
      scannedValue: locationCode,
      clientEventId: "loc",
      deviceId: "dev-1",
    });
    if (pickQty > 0) {
      exec.scanProduct({
        taskId: created.taskId,
        scannedValue: barcode,
        clientEventId: "prod",
        deviceId: "dev-1",
      });
      exec.confirmQuantity({
        taskId: created.taskId,
        itemId: Number(item.id),
        quantity: pickQty,
        clientEventId: "qty",
        deviceId: "dev-1",
      });
    }
    if (shortQty > 0) {
      exec.reportShort({
        taskId: created.taskId,
        itemId: Number(item.id),
        shortQuantity: shortQty,
        reasonCode: "insufficient_stock",
        clientEventId: "short",
        deviceId: "dev-1",
      });
      // Accept permanent shortage so reallocation does not block shipment
      const req = db
        .prepare(
          `SELECT id FROM reallocation_requests WHERE outbound_order_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(orderId) as { id: number } | undefined;
      if (req) {
        db.prepare(
          `UPDATE reallocation_requests
           SET status = 'applied', permanent_shortage_quantity = ?, resolved_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(shortQty, new Date().toISOString(), new Date().toISOString(), req.id);
      }
    }
    exec.completeStop(created.taskId);
    tasks.completeTask(created.taskId, "tester");
  }

  it("creates draft for picked order; rejects active task / duplicate draft", () => {
    const created = tasks.create({ outboundOrderId: orderId, actor: "tester" });
    expect(() => shipments.createDraft({ outboundOrderId: orderId })).toThrow(
      /shipment_active_task_exists|ORDER_NOT_SHIPPABLE/,
    );
    db.prepare(`UPDATE picking_tasks SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(
      new Date().toISOString(),
      created.taskId,
    );

    completePick(8, 0);
    const a = shipments.createDraft({ outboundOrderId: orderId, actor: "sup" });
    expect(a.shipmentNo.startsWith("SHIP-")).toBe(true);
    const b = shipments.createDraft({ outboundOrderId: orderId });
    expect(b.shipmentId).toBe(a.shipmentId);
  });

  it("preview does not mutate inventory / reservations / shipped", () => {
    completePick(8, 0);
    const { shipmentId } = shipments.createDraft({ outboundOrderId: orderId });
    const beforeRes = (
      db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
           FROM inventory_reservations WHERE order_id = ? AND status='active'`,
        )
        .get(orderId) as { q: number }
    ).q;
    const preview = shipments.preview(shipmentId, "sup");
    expect(preview.confirmableQuantityTotal).toBe(8);
    expect(preview.snapshotToken).toBeTruthy();
    expect(preview.inventoryImpact[0]!.delta).toBe(-8);

    const pl = db.prepare(`SELECT quantity, revision FROM product_locations LIMIT 1`).get() as {
      quantity: number;
      revision: number;
    };
    expect(pl.quantity).toBe(onHand);
    expect(pl.revision).toBe(revision);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c).toBe(
      txnCount,
    );
    expect(
      (
        db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
             FROM inventory_reservations WHERE order_id = ? AND status='active'`,
          )
          .get(orderId) as { q: number }
      ).q,
    ).toBe(beforeRes);
    expect(
      (
        db.prepare(`SELECT shipped_quantity FROM outbound_order_items WHERE order_id = ?`).get(orderId) as {
          shipped_quantity: number;
        }
      ).shipped_quantity,
    ).toBe(0);
  });

  it("full confirm deducts on_hand, bumps revision, writes tx, consumes reservation, ships order", () => {
    completePick(8, 0);
    const { shipmentId } = shipments.createDraft({ outboundOrderId: orderId });
    const preview = shipments.preview(shipmentId, "sup");
    const result = shipments.confirm({
      shipmentId,
      idempotencyKey: "cfm-1",
      snapshotToken: preview.snapshotToken,
      mode: "full",
      actor: "sup",
    });
    expect(result.confirmedQuantity).toBe(8);
    expect(result.orderStatus).toBe("shipped");
    expect(result.shipmentStatus).toBe("confirmed");
    expect(result.orderStatus).not.toBe("completed");

    const pl = db.prepare(`SELECT quantity, revision FROM product_locations LIMIT 1`).get() as {
      quantity: number;
      revision: number;
    };
    expect(pl.quantity).toBe(onHand - 8);
    expect(pl.revision).toBe(revision + 1);

    const tx = db
      .prepare(
        `SELECT * FROM inventory_transactions WHERE transaction_type = 'outbound_shipment' ORDER BY id DESC LIMIT 1`,
      )
      .get() as Record<string, unknown>;
    expect(tx).toBeTruthy();
    expect(Number(tx.quantity_delta)).toBe(-8);
    expect(Number(tx.quantity_before)).toBe(onHand);
    expect(Number(tx.quantity_after)).toBe(onHand - 8);

    const res = db
      .prepare(`SELECT status, active_quantity, consumed_quantity FROM inventory_reservations WHERE order_id = ?`)
      .get(orderId) as { status: string; active_quantity: number; consumed_quantity: number };
    expect(res.status).toBe("consumed");
    expect(Number(res.consumed_quantity)).toBe(8);
    expect(Number(res.active_quantity)).toBe(0);

    expect(
      (
        db.prepare(`SELECT shipped_quantity FROM outbound_order_items WHERE order_id = ?`).get(orderId) as {
          shipped_quantity: number;
        }
      ).shipped_quantity,
    ).toBe(8);
  });

  it("rejects FULL_ONLY when short remains; ALLOW_PARTIAL ships picked only", () => {
    completePick(5, 3);
    const full = shipments.createDraft({ outboundOrderId: orderId, partialPolicy: "FULL_ONLY" });
    const previewFull = shipments.preview(full.shipmentId);
    expect(() =>
      shipments.confirm({
        shipmentId: full.shipmentId,
        idempotencyKey: "full-reject",
        snapshotToken: previewFull.snapshotToken,
        mode: "full",
      }),
    ).toThrow(/shipment_partial_not_allowed/);

    shipments.cancel(full.shipmentId, "sup", "retry");
    const { shipmentId } = shipments.createDraft({
      outboundOrderId: orderId,
      partialPolicy: "ALLOW_PARTIAL",
    });
    const preview = shipments.preview(shipmentId);
    expect(preview.confirmableQuantityTotal).toBe(5);
    const result = shipments.confirm({
      shipmentId,
      idempotencyKey: "partial-ok",
      snapshotToken: preview.snapshotToken,
      mode: "partial",
      actor: "sup",
    });
    expect(result.confirmedQuantity).toBe(5);
    expect(result.orderStatus).toBe("partially_shipped");
    expect(
      (
        db.prepare(`SELECT ordered_quantity FROM outbound_order_items WHERE order_id = ?`).get(orderId) as {
          ordered_quantity: number;
        }
      ).ordered_quantity,
    ).toBe(8);
    const pl = db.prepare(`SELECT quantity FROM product_locations LIMIT 1`).get() as { quantity: number };
    expect(pl.quantity).toBe(onHand - 5);
  });

  it("partial item quantity consumes only shipped reservation amount", () => {
    completePick(8, 0);
    const { shipmentId } = shipments.createDraft({
      outboundOrderId: orderId,
      partialPolicy: "ALLOW_PARTIAL",
    });
    const preview = shipments.preview(shipmentId);
    const itemId = Number((preview.items[0] as Record<string, unknown>).id);
    const r = shipments.confirm({
      shipmentId,
      idempotencyKey: "half",
      snapshotToken: preview.snapshotToken,
      mode: "partial",
      actor: "sup",
      itemQuantities: [{ shipmentItemId: itemId, quantity: 3 }],
    });
    expect(r.confirmedQuantity).toBe(3);
    const res = db
      .prepare(
        `SELECT status, COALESCE(active_quantity, quantity) AS active, consumed_quantity
         FROM inventory_reservations WHERE order_id = ?`,
      )
      .get(orderId) as { status: string; active: number; consumed_quantity: number };
    expect(res.status).toBe("active");
    expect(Number(res.active)).toBe(5);
    expect(Number(res.consumed_quantity)).toBe(3);
  });

  it("idempotent confirm 100 times does not double deduct", () => {
    completePick(8, 0);
    const { shipmentId } = shipments.createDraft({ outboundOrderId: orderId });
    const preview = shipments.preview(shipmentId);
    let lastQty = 0;
    for (let i = 0; i < 100; i++) {
      const r = shipments.confirm({
        shipmentId,
        idempotencyKey: "same-key",
        snapshotToken: preview.snapshotToken,
        mode: "full",
        actor: "sup",
      });
      lastQty = r.confirmedQuantity;
      if (i > 0) expect(r.duplicate).toBe(true);
    }
    expect(lastQty).toBe(8);
    const pl = db.prepare(`SELECT quantity FROM product_locations LIMIT 1`).get() as { quantity: number };
    expect(pl.quantity).toBe(onHand - 8);
    expect(
      (
        db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions WHERE transaction_type='outbound_shipment'`).get() as {
          c: number;
        }
      ).c,
    ).toBe(1);
  });

  it("concurrent confirms do not oversell / double consume", () => {
    completePick(8, 0);
    const { shipmentId } = shipments.createDraft({ outboundOrderId: orderId });
    const preview = shipments.preview(shipmentId);
    let ok = 0;
    let fail = 0;
    for (const key of ["a", "b"]) {
      try {
        shipments.confirm({
          shipmentId,
          idempotencyKey: key,
          snapshotToken: preview.snapshotToken,
          mode: "full",
          actor: "sup",
        });
        ok += 1;
      } catch {
        fail += 1;
      }
    }
    expect(ok).toBe(1);
    expect(fail).toBe(1);
    const pl = db.prepare(`SELECT quantity FROM product_locations LIMIT 1`).get() as { quantity: number };
    expect(pl.quantity).toBe(onHand - 8);
    expect(pl.quantity).toBeGreaterThanOrEqual(0);
  });

  it("legacy complete on formal order writes anomaly and is rejected", () => {
    completePick(8, 0);
    db.prepare(`UPDATE outbound_orders SET status = 'picking' WHERE id = ?`).run(orderId);
    expect(() => legacy.complete(orderId)).toThrow(/legacy_shipment_bypass_attempt/);
    expect(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM audit_anomalies WHERE anomaly_type='legacy_shipment_bypass_attempt'`,
          )
          .get() as { c: number }
      ).c,
    ).toBeGreaterThan(0);
  });

  it("permissions and bypass sources", () => {
    expect(() => assertShipmentPermission("shipment.confirm", { role: "operator" })).toThrow(
      /operator_unauthorized/,
    );
    expect(() => assertNotLegacyShipmentBypass("legacy_complete_formal", db, { orderId })).toThrow(
      /legacy_shipment_bypass_attempt/,
    );
  });
});
