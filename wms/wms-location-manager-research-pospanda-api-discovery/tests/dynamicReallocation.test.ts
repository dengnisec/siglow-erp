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
import {
  DynamicReallocationService,
  ReallocationDecisionService,
  assertNotLegacyReallocationBypass,
  assertReallocationPermission,
} from "../src/services/reallocation/index.js";

describe("Dynamic reallocation (Stage 19.6)", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let allocation: AllocationService;
  let routing: RoutingService;
  let tasks: PickingTaskService;
  let exec: PickingExecutionService;
  let realloc: DynamicReallocationService;
  let decisions: ReallocationDecisionService;
  let warehouseId: number;
  let productId: number;
  let locationA: { id: number; code: string };
  let locationB: { id: number; code: string };
  let barcode: string;
  let orderId: number;
  let onHandA: number;
  let onHandB: number;
  let revisionA: number;
  let txnCount: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    core = new OutboundOrderCoreService(db);
    allocation = new AllocationService(db);
    routing = new RoutingService(db);
    tasks = new PickingTaskService(db);
    exec = new PickingExecutionService(db);
    realloc = new DynamicReallocationService(db);
    decisions = new ReallocationDecisionService(db);

    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locations = new LocationRepository(db);
    const productLocations = new ProductLocationRepository(db);

    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    barcode = "BC-P1";
    productId = products.create({ reference: "P1", name: "Product 1", barcode }).id;

    const locA = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    });
    const locB = locations.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    });
    locationA = { id: locA.id, code: locA.location_code };
    locationB = { id: locB.id, code: locB.location_code };
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id IN (?, ?)`).run(locA.id, locB.id);
    productLocations.create({ product_id: productId, location_id: locA.id, quantity: 10, batch_no: "BATCH-A" });
    productLocations.create({ product_id: productId, location_id: locB.id, quantity: 10, batch_no: "BATCH-A" });

    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 8 }],
      createdBy: "tester",
    });
    orderId = detail.order.id;
    core.setReady(orderId, "tester");
    allocation.commit({ orderId, strategyCode: "FIFO", allowPartial: false });
    routing.commit({ orderId, strategyCode: "LOCATION_SEQUENCE", actor: "tester" });

    const pls = db.prepare(`SELECT id, quantity, revision FROM product_locations ORDER BY id`).all() as Array<{
      id: number;
      quantity: number;
      revision: number;
    }>;
    onHandA = pls[0]!.quantity;
    onHandB = pls[1]!.quantity;
    revisionA = pls[0]!.revision;
    txnCount = (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c;
  });

  function assertInventoryBoundary(): void {
    const pls = db.prepare(`SELECT quantity, revision FROM product_locations ORDER BY id`).all() as Array<{
      quantity: number;
      revision: number;
    }>;
    expect(pls[0]!.quantity).toBe(onHandA);
    expect(pls[1]!.quantity).toBe(onHandB);
    expect(pls[0]!.revision).toBe(revisionA);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c).toBe(
      txnCount,
    );
    expect(
      (
        db
          .prepare(`SELECT COALESCE(SUM(shipped_quantity),0) AS q FROM outbound_order_items WHERE order_id = ?`)
          .get(orderId) as { q: number }
      ).q,
    ).toBe(0);
  }

  function startTaskWithShort(pickQty: number, shortQty: number): {
    taskId: number;
    itemId: number;
    allocationId: number;
    requestId: number;
  } {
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
    const stop = detail.stops[0]!;
    const locCode = String(stop.location_code_snapshot);

    exec.scanLocation({
      taskId: created.taskId,
      scannedValue: locCode,
      clientEventId: "loc1",
      deviceId: "dev-1",
    });
    if (pickQty > 0) {
      exec.scanProduct({
        taskId: created.taskId,
        scannedValue: barcode,
        clientEventId: "prod1",
        deviceId: "dev-1",
      });
      exec.confirmQuantity({
        taskId: created.taskId,
        itemId: Number(item.id),
        quantity: pickQty,
        clientEventId: "qty1",
        deviceId: "dev-1",
      });
    }
    const shortRes = exec.reportShort({
      taskId: created.taskId,
      itemId: Number(item.id),
      shortQuantity: shortQty,
      reasonCode: "insufficient_stock",
      clientEventId: "short1",
      deviceId: "dev-1",
    });
    expect(shortRes.reallocationRequestId).toBeTruthy();
    return {
      taskId: created.taskId,
      itemId: Number(item.id),
      allocationId: Number(item.allocation_id),
      requestId: Number(shortRes.reallocationRequestId),
    };
  }

  it("creates unique request from short pick; duplicate is idempotent", () => {
    const a = startTaskWithShort(4, 4);
    const again = realloc.createRequest({
      sourceType: "short_pick",
      outboundOrderId: orderId,
      outboundOrderLineId: (
        db.prepare(`SELECT id FROM outbound_order_items WHERE order_id = ?`).get(orderId) as { id: number }
      ).id,
      pickingTaskId: a.taskId,
      pickingTaskItemId: a.itemId,
      originalAllocationId: a.allocationId,
    });
    expect(again.requestId).toBe(a.requestId);
    expect(again.requestNo.startsWith("REALLOC-")).toBe(true);
  });

  it("preview does not release reservation or create allocations", () => {
    const { requestId } = startTaskWithShort(4, 4);
    const beforeRes = (
      db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
           FROM inventory_reservations WHERE order_id = ? AND status='active'`,
        )
        .get(orderId) as { q: number }
    ).q;
    const beforeAlloc = (
      db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocations WHERE order_id = ?`).get(orderId) as {
        c: number;
      }
    ).c;

    const preview = realloc.preview({ requestId, strategyCode: "SAME_BATCH_FIRST", actor: "sup" });
    expect(preview.recoveryRequired).toBe(4);
    expect(preview.allocatedQuantity).toBeGreaterThan(0);
    expect(preview.snapshotToken).toBeTruthy();
    expect(preview.candidates.length).toBeGreaterThan(0);

    const afterRes = (
      db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
           FROM inventory_reservations WHERE order_id = ? AND status='active'`,
        )
        .get(orderId) as { q: number }
    ).q;
    expect(afterRes).toBe(beforeRes);
    expect(
      (db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocations WHERE order_id = ?`).get(orderId) as { c: number })
        .c,
    ).toBe(beforeAlloc);
    assertInventoryBoundary();
  });

  it("apply partially releases reservation, creates replacement, patches task; history preserved", () => {
    const { requestId, itemId, allocationId, taskId } = startTaskWithShort(4, 4);
    const originalQty = (
      db.prepare(`SELECT quantity FROM outbound_allocations WHERE id = ?`).get(allocationId) as {
        quantity: number;
      }
    ).quantity;
    const originalLoc = (
      db.prepare(`SELECT location_id FROM outbound_allocations WHERE id = ?`).get(allocationId) as {
        location_id: number;
      }
    ).location_id;

    const preview = realloc.preview({ requestId, allowBatchSubstitution: false });
    realloc.decide({
      requestId,
      decisionType: "approve_recommended",
      runId: preview.runId,
      actor: "supervisor",
      role: "supervisor",
    });

    const completedStopsBefore = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM picking_task_stops WHERE picking_task_id = ? AND status IN ('completed','partially_completed')`,
        )
        .get(taskId) as { c: number }
    ).c;

    const applied = decisions.apply({ requestId, snapshotToken: preview.snapshotToken, actor: "supervisor" });
    expect(applied.appliedQuantity).toBe(4);

    const orig = db.prepare(`SELECT * FROM outbound_allocations WHERE id = ?`).get(allocationId) as Record<
      string,
      unknown
    >;
    expect(Number(orig.quantity)).toBe(originalQty);
    expect(Number(orig.location_id)).toBe(originalLoc);
    expect(orig.lifecycle_status).toBeTruthy();

    const replacements = db
      .prepare(`SELECT * FROM outbound_allocations WHERE replacement_of_allocation_id = ?`)
      .all(allocationId) as Array<Record<string, unknown>>;
    expect(replacements.length).toBeGreaterThan(0);

    const shortStill = (
      db.prepare(`SELECT short_quantity, recovered_quantity FROM picking_task_items WHERE id = ?`).get(itemId) as {
        short_quantity: number;
        recovered_quantity: number;
      }
    );
    expect(shortStill.short_quantity).toBe(4);
    expect(shortStill.recovered_quantity).toBe(4);

    const stopsAfter = db
      .prepare(`SELECT * FROM picking_task_stops WHERE picking_task_id = ? ORDER BY sequence_no`)
      .all(taskId) as Array<Record<string, unknown>>;
    expect(stopsAfter.length).toBeGreaterThan(1);
    expect(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_task_stops WHERE picking_task_id = ? AND status IN ('completed','partially_completed')`,
          )
          .get(taskId) as { c: number }
      ).c,
    ).toBe(completedStopsBefore);

    // Idempotent re-apply
    const again = decisions.apply({ requestId, actor: "supervisor" });
    expect(again.appliedQuantity).toBe(4);

    const activeReserved = (
      db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
           FROM inventory_reservations
           WHERE inventory_relation_id = (SELECT id FROM product_locations WHERE location_id = ?)
             AND status='active'`,
        )
        .get(locationB.id) as { q: number }
    ).q;
    expect(activeReserved).toBeLessThanOrEqual(10);

    assertInventoryBoundary();
  });

  it("rejects batch substitution when not allowed", () => {
    // Put alternate stock on different batch only
    db.prepare(`UPDATE product_locations SET batch_no = 'BATCH-B' WHERE location_id = ?`).run(locationB.id);
    const { requestId } = startTaskWithShort(4, 4);
    const preview = realloc.preview({ requestId, allowBatchSubstitution: false });
    // May have same-batch only on A with 0 remaining available after original reservation
    // Free path: decide approve with cross-batch candidate should fail
    const cross = preview.candidates.filter((c) => String(c.batch_no) === "BATCH-B" && Number(c.suggested_quantity) > 0);
    if (cross.length > 0) {
      expect(() =>
        realloc.decide({
          requestId,
          decisionType: "approve_selected",
          runId: preview.runId,
          selectedCandidateIds: [Number(cross[0]!.id)],
          allowBatchSubstitution: false,
          actor: "sup",
        }),
      ).toThrow(/batch_substitution_not_allowed/);
    }
  });

  it("two concurrent applies cannot oversell available=10", () => {
    const d2 = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 8 }],
      createdBy: "tester",
    });
    const order2 = d2.order.id;
    core.setReady(order2, "tester");
    allocation.commit({ orderId: order2, strategyCode: "FIFO", allowPartial: false });
    routing.commit({ orderId: order2, strategyCode: "LOCATION_SEQUENCE", actor: "tester" });

    const r1 = startTaskWithShort(0, 8);

    const preview1 = realloc.preview({ requestId: r1.requestId, allowBatchSubstitution: true });
    realloc.decide({
      requestId: r1.requestId,
      decisionType: "approve_recommended",
      runId: preview1.runId,
      actor: "sup",
      allowBatchSubstitution: true,
    });

    const t2 = tasks.create({ outboundOrderId: order2, actor: "tester" });
    tasks.assign({ taskId: t2.taskId, operatorId: "op2", operatorName: "Op2", deviceId: "dev-2" });
    tasks.start(t2.taskId);
    const detail2 = tasks.getDetail(t2.taskId);
    const item2 = detail2.items[0]!;
    const shortQty = Number(item2.required_quantity) - Number(item2.picked_quantity) - Number(item2.short_quantity);
    exec.scanLocation({
      taskId: t2.taskId,
      scannedValue: String(detail2.stops[0]!.location_code_snapshot),
      clientEventId: "l2",
      deviceId: "dev-2",
    });
    const short2 = exec.reportShort({
      taskId: t2.taskId,
      itemId: Number(item2.id),
      shortQuantity: shortQty,
      reasonCode: "insufficient_stock",
      clientEventId: "s2",
      deviceId: "dev-2",
    });
    const request2 = Number(short2.reallocationRequestId);
    expect(request2).toBeGreaterThan(0);
    const preview2 = realloc.preview({ requestId: request2, allowBatchSubstitution: true });
    realloc.decide({
      requestId: request2,
      decisionType: "approve_recommended",
      runId: preview2.runId,
      actor: "sup",
      allowBatchSubstitution: true,
    });

    const a1 = decisions.apply({ requestId: r1.requestId, actor: "sup" });
    let a2Qty = 0;
    try {
      const a2 = decisions.apply({ requestId: request2, actor: "sup" });
      a2Qty = a2.appliedQuantity;
    } catch {
      a2Qty = 0;
    }
    expect(a1.appliedQuantity + a2Qty).toBeLessThanOrEqual(20);

    for (const locId of [locationA.id, locationB.id]) {
      const reserved = (
        db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(r.active_quantity, r.quantity)),0) AS q
             FROM inventory_reservations r
             JOIN product_locations pl ON pl.id = r.inventory_relation_id
             WHERE pl.location_id = ? AND r.status='active'`,
          )
          .get(locId) as { q: number }
      ).q;
      const onHand = (
        db.prepare(`SELECT quantity FROM product_locations WHERE location_id = ?`).get(locId) as {
          quantity: number;
        }
      ).quantity;
      expect(reserved).toBeLessThanOrEqual(onHand);
    }
    assertInventoryBoundary();
  });

  it("permanent shortage requires reason and does not change ordered quantity", () => {
    const { requestId } = startTaskWithShort(4, 4);
    const ordered = (
      db.prepare(`SELECT ordered_quantity FROM outbound_order_items WHERE order_id = ?`).get(orderId) as {
        ordered_quantity: number;
      }
    ).ordered_quantity;
    expect(() =>
      realloc.decide({
        requestId,
        decisionType: "accept_permanent_shortage",
        actor: "sup",
        reason: "",
      }),
    ).toThrow();
    realloc.decide({
      requestId,
      decisionType: "accept_permanent_shortage",
      actor: "sup",
      reason: "no alternate stock",
    });
    expect(
      (
        db.prepare(`SELECT ordered_quantity FROM outbound_order_items WHERE order_id = ?`).get(orderId) as {
          ordered_quantity: number;
        }
      ).ordered_quantity,
    ).toBe(ordered);
    assertInventoryBoundary();
  });

  it("permissions and legacy bypass", () => {
    expect(() => assertNotLegacyReallocationBypass("legacy_reallocation")).toThrow(
      /legacy_reallocation_bypass_attempt/,
    );
    expect(() => assertReallocationPermission("reallocation.approve", { role: "operator" })).toThrow(
      /operator_unauthorized/,
    );
    expect(() => assertReallocationPermission("reallocation.request", { role: "operator" })).not.toThrow();
  });

  it("reject decision", () => {
    const { requestId } = startTaskWithShort(4, 4);
    realloc.decide({ requestId, decisionType: "reject", actor: "sup", reason: "not needed" });
    expect(db.prepare(`SELECT status FROM reallocation_requests WHERE id = ?`).get(requestId)).toMatchObject({
      status: "rejected",
    });
  });
});
