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
import { RoutingService } from "../src/services/routing/RoutingService.js";
import { PickingExecutionService } from "../src/services/picking/PickingExecutionService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import { assertNotLegacyPickingBypass } from "../src/services/picking/legacyPickingGuard.js";
import { ValidationError } from "../src/db/validation.js";

describe("Picking execution (Stage 19.4)", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let allocation: AllocationService;
  let routing: RoutingService;
  let tasks: PickingTaskService;
  let exec: PickingExecutionService;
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

    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locations = new LocationRepository(db);
    const productLocations = new ProductLocationRepository(db);

    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    barcode = "BC-P1";
    productId = products.create({ reference: "P1", name: "Product 1", barcode }).id;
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
    productLocations.create({ product_id: productId, location_id: locationId, quantity: 20 });

    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 5 }],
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

  function assertNoInventorySideEffects(): void {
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
      (db.prepare(`SELECT COALESCE(SUM(shipped_quantity),0) AS q FROM outbound_order_items WHERE order_id = ?`).get(
        orderId,
      ) as { q: number }).q,
    ).toBe(0);
    expect(
      (
        db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_reservations WHERE order_id = ? AND status='active'`).get(
          orderId,
        ) as { q: number }
      ).q,
    ).toBeGreaterThan(0);
  }

  function startReadyTask(): number {
    const created = tasks.create({ outboundOrderId: orderId, actor: "tester" });
    tasks.assign({
      taskId: created.taskId,
      operatorId: "op1",
      operatorName: "Operator One",
      deviceId: "dev-1",
    });
    tasks.start(created.taskId, "tester");
    return created.taskId;
  }

  it("creates one active task and rejects duplicates", () => {
    const a = tasks.create({ outboundOrderId: orderId, actor: "tester" });
    expect(a.taskNo.startsWith("PICK-")).toBe(true);
    expect(() => tasks.create({ outboundOrderId: orderId })).toThrow();
  });

  it("rejects create when route not ready", () => {
    allocation.release({ orderId, actor: "tester", reason: "test" });
    expect(() => tasks.create({ outboundOrderId: orderId })).toThrow();
  });

  it("scans location/product and confirms quantity with idempotent client events", () => {
    const taskId = startReadyTask();
    const locOk = exec.scanLocation({
      taskId,
      scannedValue: locationCode,
      clientEventId: "e1",
      deviceId: "dev-1",
      operatorId: "op1",
    });
    expect(locOk.accepted).toBe(true);

    const locDup = exec.scanLocation({
      taskId,
      scannedValue: locationCode,
      clientEventId: "e1",
      deviceId: "dev-1",
      operatorId: "op1",
    });
    expect(locDup.duplicate).toBe(true);

    const wrongLoc = exec.scanLocation({
      taskId,
      scannedValue: "WRONG-LOC",
      clientEventId: "e2",
      deviceId: "dev-1",
    });
    expect(wrongLoc.accepted).toBe(false);

    // Re-confirm correct location for product scan (location_confirmed already true)
    const prod = exec.scanProduct({
      taskId,
      scannedValue: barcode,
      clientEventId: "e3",
      deviceId: "dev-1",
    });
    expect(prod.accepted).toBe(true);
    const itemId = Number(prod.itemId);

    const wrongProd = exec.scanProduct({
      taskId,
      scannedValue: "NOPE",
      clientEventId: "e4",
      deviceId: "dev-1",
    });
    expect(wrongProd.accepted).toBe(false);

    const c1 = exec.confirmQuantity({
      taskId,
      itemId,
      quantity: 3,
      clientEventId: "e5",
      deviceId: "dev-1",
    });
    expect(c1.accepted).toBe(true);
    expect(c1.pickedQuantity).toBe(3);

    for (let i = 0; i < 20; i += 1) {
      const again = exec.confirmQuantity({
        taskId,
        itemId,
        quantity: 3,
        clientEventId: "e5",
        deviceId: "dev-1",
      });
      expect(again.duplicate).toBe(true);
    }

    const over = exec.confirmQuantity({
      taskId,
      itemId,
      quantity: 10,
      clientEventId: "e6",
      deviceId: "dev-1",
    });
    expect(over.accepted).toBe(false);

    const c2 = exec.confirmQuantity({
      taskId,
      itemId,
      quantity: 2,
      clientEventId: "e7",
      deviceId: "dev-1",
    });
    expect(c2.accepted).toBe(true);
    expect(c2.pickedQuantity).toBe(5);
    expect(c2.stopAdvanced).toBe(true);

    const done = tasks.completeTask(taskId, "tester");
    expect(done.status).toBe("completed");
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId)).toMatchObject({
      status: "picked",
    });
    expect(
      (db.prepare(`SELECT picked_quantity FROM outbound_order_items WHERE order_id = ?`).get(orderId) as {
        picked_quantity: number;
      }).picked_quantity,
    ).toBe(5);
    assertNoInventorySideEffects();
  });

  it("short pick completes with shortage without releasing reservation or changing on_hand", () => {
    const taskId = startReadyTask();
    exec.scanLocation({
      taskId,
      scannedValue: locationCode,
      clientEventId: "s1",
      deviceId: "dev-1",
    });
    const prod = exec.scanProduct({
      taskId,
      scannedValue: barcode,
      clientEventId: "s2",
      deviceId: "dev-1",
    });
    const itemId = Number(prod.itemId);
    exec.confirmQuantity({
      taskId,
      itemId,
      quantity: 2,
      clientEventId: "s3",
      deviceId: "dev-1",
    });
    exec.reportShort({
      taskId,
      itemId,
      shortQuantity: 3,
      reasonCode: "location_empty",
      clientEventId: "s4",
      deviceId: "dev-1",
      operatorId: "op1",
    });
    exec.completeStop(taskId);
    const done = tasks.completeTask(taskId);
    expect(done.status).toBe("completed_with_shortage");
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId)).toMatchObject({
      status: "partially_picked",
    });
    assertNoInventorySideEffects();
  });

  it("same-device assign is idempotent while in_progress", () => {
    const taskId = startReadyTask();
    expect(() =>
      tasks.assign({
        taskId,
        operatorId: "op1",
        operatorName: "Operator One",
        deviceId: "dev-1",
      }),
    ).not.toThrow();
    expect(tasks.getDetail(taskId).task.status).toBe("in_progress");
    expect(() =>
      tasks.assign({
        taskId,
        operatorId: "op2",
        operatorName: "Other",
        deviceId: "dev-other",
      }),
    ).toThrow(/TASK_NOT_ASSIGNABLE/);
  });

  it("pause/resume works; resume fails after reservation release", () => {
    const taskId = startReadyTask();
    tasks.pause(taskId, "break", "tester");
    expect(tasks.getDetail(taskId).task.status).toBe("paused");
    tasks.resume(taskId, "tester");
    expect(tasks.getDetail(taskId).task.status).toBe("in_progress");
    tasks.pause(taskId, "stock_issue");
    allocation.release({ orderId, actor: "tester", reason: "release" });
    expect(() => tasks.resume(taskId)).toThrow();
  });

  it("rejects incomplete task completion", () => {
    const taskId = startReadyTask();
    expect(() => tasks.completeTask(taskId)).toThrow();
  });

  it("closeTask records remaining qty as insufficient_stock without changing on_hand", () => {
    const taskId = startReadyTask();
    exec.scanLocation({
      taskId,
      scannedValue: locationCode,
      clientEventId: "close-loc",
      deviceId: "dev-1",
    });
    const prod = exec.scanProduct({
      taskId,
      scannedValue: barcode,
      clientEventId: "close-prod",
      deviceId: "dev-1",
    });
    const itemId = Number(prod.itemId);
    exec.confirmQuantity({
      taskId,
      itemId,
      quantity: 2,
      clientEventId: "close-qty",
      deviceId: "dev-1",
    });
    const done = exec.closeTask({
      taskId,
      actor: "op1",
      deviceId: "dev-1",
      recordRemainingAsShortage: true,
    });
    expect(done.status).toBe("completed_with_shortage");
    expect(done.shortageItems).toEqual([
      expect.objectContaining({ itemId, shortQuantity: 3 }),
    ]);
    expect(
      db.prepare(`SELECT short_quantity, picked_quantity FROM picking_task_items WHERE id = ?`).get(itemId),
    ).toMatchObject({ short_quantity: 3, picked_quantity: 2 });
    expect(
      db.prepare(`SELECT short_quantity, picked_quantity FROM outbound_order_items WHERE order_id = ?`).get(orderId),
    ).toMatchObject({ short_quantity: 3, picked_quantity: 2 });
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId)).toMatchObject({
      status: "partially_picked",
    });
    expect(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_exceptions WHERE picking_task_id = ? AND reason_code = 'insufficient_stock'`,
          )
          .get(taskId) as { c: number }
      ).c,
    ).toBe(1);
    assertNoInventorySideEffects();
  });

  it("closeTask records all remaining as shortage when nothing was picked", () => {
    const taskId = startReadyTask();
    const done = exec.closeTask({
      taskId,
      actor: "op1",
      deviceId: "dev-1",
    });
    expect(done.status).toBe("completed_with_shortage");
    expect(done.shortageItems).toEqual([expect.objectContaining({ shortQuantity: 5 })]);
    expect(
      db.prepare(`SELECT short_quantity, picked_quantity FROM picking_task_items WHERE picking_task_id = ?`).get(
        taskId,
      ),
    ).toMatchObject({ short_quantity: 5, picked_quantity: 0 });
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId)).toMatchObject({
      status: "partially_picked",
    });
    assertNoInventorySideEffects();
  });

  it("reopenForVerification returns completed task to paused and order to picking", () => {
    const taskId = startReadyTask();
    exec.closeTask({
      taskId,
      actor: "op1",
      deviceId: "dev-1",
    });
    expect(tasks.getDetail(taskId).task.status).toBe("completed_with_shortage");
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId)).toMatchObject({
      status: "partially_picked",
    });

    tasks.reopenForVerification(taskId, "supervisor", "host_verification");

    expect(tasks.getDetail(taskId).task.status).toBe("paused");
    expect(tasks.getDetail(taskId).task.completed_at).toBeNull();
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId)).toMatchObject({
      status: "picking",
    });
    tasks.resume(taskId, "supervisor");
    expect(tasks.getDetail(taskId).task.status).toBe("in_progress");
  });

  it("legacy picking bypass guard", () => {
    expect(() => assertNotLegacyPickingBypass("scan_and_deduct")).toThrow(ValidationError);
  });

  it("scanProduct auto-confirms location when product matches current stop", () => {
    const taskId = startReadyTask();
    const detailBefore = tasks.getDetail(taskId);
    expect(Number(detailBefore.current_stop?.location_confirmed)).toBe(0);

    const result = exec.scanProduct({
      taskId,
      scannedValue: barcode,
      clientEventId: "prod-first",
      deviceId: "dev-1",
      allowReferenceMatch: true,
    });
    expect(result.accepted).toBe(true);

    const detailAfter = tasks.getDetail(taskId);
    expect(Number(detailAfter.current_stop?.location_confirmed)).toBe(1);
  });

  it("prefers product on stop when scan collides with another location code", () => {
    db.prepare(
      `INSERT INTO locations (
         warehouse_id, aisle, zone, level, position, location_code, status, created_at, updated_at
       ) VALUES (?, 'Z', 9, 9, 9, 'P1', 'active', datetime('now'), datetime('now'))`,
    ).run(warehouseId);

    const taskId = startReadyTask();
    const result = exec.scanLocation({
      taskId,
      scannedValue: "P1",
      clientEventId: "unified-product-first",
      deviceId: "dev-1",
    });
    expect(result.accepted).toBe(true);
    expect(result.matchedBy).toBe("product");
    expect(result.itemId).not.toBeNull();
    expect(Number(tasks.getDetail(taskId).current_stop?.location_confirmed)).toBe(1);
  });

  it("scanProduct returns LOCATION_NOT_CONFIRMED instead of throwing for unknown scan", () => {
    const taskId = startReadyTask();
    const result = exec.scanProduct({
      taskId,
      scannedValue: "NOT-A-PRODUCT-OR-LOCATION",
      clientEventId: "bad-scan",
      deviceId: "dev-1",
      allowReferenceMatch: true,
    });
    expect(result.accepted).toBe(false);
    expect(result.errorCode).toBe("LOCATION_NOT_CONFIRMED");
  });

  it("accepts product barcode, SKU, and compact location code at location scan", () => {
    const created = tasks.create({ outboundOrderId: orderId, actor: "tester" });
    tasks.assign({
      taskId: created.taskId,
      operatorId: "op1",
      operatorName: "Operator One",
      deviceId: "dev-1",
    });
    tasks.start(created.taskId, "tester");
    const taskId = created.taskId;

    const byBarcode = exec.scanLocation({
      taskId,
      scannedValue: barcode,
      clientEventId: "loc-ean",
      deviceId: "dev-1",
    });
    expect(byBarcode.accepted).toBe(true);
    expect(byBarcode.matchedBy).toBe("product");
    expect(byBarcode.itemId).not.toBeNull();

    const bySku = exec.scanLocation({
      taskId,
      scannedValue: "P1",
      clientEventId: "loc-sku",
      deviceId: "dev-1",
    });
    expect(bySku.accepted).toBe(true);
    expect(bySku.matchedBy).toBe("product");

    const compact = String(locationCode).replace(/-/g, "");
    const byCompact = exec.scanLocation({
      taskId,
      scannedValue: compact,
      clientEventId: "loc-compact",
      deviceId: "dev-1",
    });
    expect(byCompact.accepted).toBe(true);
    expect(byCompact.matchedBy).toBe("location_code");
  });
});
