import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { ValidationError } from "../src/db/validation.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import {
  assertNotSmartPickingLegacyBypass,
  assertSmartPickingPermission,
  LayerAvailabilityService,
  PickingOptimizationService,
} from "../src/services/smartPicking/index.js";
import { InventoryAgingLayerService } from "../src/services/aging/InventoryAgingLayerService.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";

describe("Smart Picking (Stage 20.3)", () => {
  let db: SqliteDatabase;
  let inventory: InventoryService;
  let core: OutboundOrderCoreService;
  let opt: PickingOptimizationService;
  let layers: LayerAvailabilityService;
  let aging: InventoryAgingLayerService;
  let warehouseId: number;
  let productId: number;
  let locA: number;
  let locB: number;
  let quarantineId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    inventory = new InventoryService(db);
    core = new OutboundOrderCoreService(db);
    opt = new PickingOptimizationService(db);
    layers = new LayerAvailabilityService(db);
    aging = new InventoryAgingLayerService(db);

    warehouseId = new WarehouseRepository(db).create({ code: "WH-SP", name: "Smart Pick WH" }).id;
    productId = new ProductRepository(db).create({
      reference: "SKU-SP",
      name: "Smart Pick Item",
      barcode: "BSP",
    }).id;
    const locs = new LocationRepository(db);
    locA = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    locB = locs.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 2,
      level: 1,
      position: 5,
      status: "active",
    }).id;
    quarantineId = locs.create({
      warehouse_id: warehouseId,
      aisle: "Q",
      zone: 9,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id IN (?, ?)`).run(locA, locB);
    db.prepare(`UPDATE locations SET location_role = 'quarantine' WHERE id = ?`).run(quarantineId);
    db.prepare(`UPDATE products SET units_per_carton = 24 WHERE id = ?`).run(productId);
  });

  function seedLayer(opts: {
    locationId: number;
    qty: number;
    batch?: string;
    receivedAt: string;
    expiryDate?: string | null;
  }) {
    return inventory.increaseInventory({
      productId,
      locationId: opts.locationId,
      batchNo: opts.batch ?? "LOT-1",
      quantity: opts.qty,
      sourceType: "inbound",
      sourceRef: `IN-${opts.receivedAt}`,
      receivedAt: opts.receivedAt,
      expiryDate: opts.expiryDate === undefined ? "2027-12-01" : opts.expiryDate,
    });
  }

  function readyOrder(qty: number, priority: "normal" | "high" | "urgent" = "normal") {
    const detail = core.createManual({
      warehouseId,
      priority,
      lines: [{ productId, orderedQuantity: qty }],
      createdBy: "tester",
    });
    core.setReady(detail.order.id, "tester");
    return detail;
  }

  function onHand(): number {
    return Number(
      (db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as { q: number })
        .q,
    );
  }

  function txnCount(): number {
    return Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );
  }

  function shippedQty(orderId: number): number {
    return Number(
      (
        db
          .prepare(
            `SELECT COALESCE(SUM(shipped_quantity),0) AS q FROM outbound_order_items WHERE order_id = ?`,
          )
          .get(orderId) as { q: number }
      ).q,
    );
  }

  it("scope: no ERP/Carrier/Packing; preview does not write reservation/allocation/on_hand", () => {
    seedLayer({ locationId: locA, qty: 50, receivedAt: "2026-01-01T00:00:00.000Z" });
    const order = readyOrder(10);
    const beforeOnHand = onHand();
    const beforeTxn = txnCount();
    const beforeRes = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c,
    );
    const beforeAlloc = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocations`).get() as { c: number }).c,
    );

    const preview = opt.previewOrder({ orderId: order.order.id, actor: "tester" });
    expect(preview.plans.length).toBeGreaterThanOrEqual(2);
    expect(preview.plans[0]!.lines.every((l) => l.agingLayerId > 0)).toBe(true);

    expect(onHand()).toBe(beforeOnHand);
    expect(txnCount()).toBe(beforeTxn);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c),
    ).toBe(beforeRes);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocations`).get() as { c: number }).c),
    ).toBe(beforeAlloc);
    expect(shippedQty(order.order.id)).toBe(0);
  });

  it("FIFO allocates oldest received aging layer first", () => {
    seedLayer({
      locationId: locA,
      qty: 5,
      receivedAt: "2026-03-01T00:00:00.000Z",
      expiryDate: "2027-06-01",
    });
    seedLayer({
      locationId: locA,
      qty: 5,
      receivedAt: "2026-01-01T00:00:00.000Z",
      expiryDate: "2027-06-01",
    });
    opt.savePolicy({ warehouseId, primaryAgingMode: "FIFO", fullCaseFirst: false });
    const order = readyOrder(4);
    const preview = opt.previewOrder({ orderId: order.order.id });
    const plan = preview.plans[0]!;
    expect(plan.lines[0]!.receivedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(plan.lines[0]!.quantity).toBe(4);
  });

  it("FEFO allocates earliest expiry aging layer first", () => {
    seedLayer({
      locationId: locA,
      qty: 8,
      batch: "E1",
      receivedAt: "2026-01-01T00:00:00.000Z",
      expiryDate: "2027-12-01",
    });
    seedLayer({
      locationId: locB,
      qty: 8,
      batch: "E2",
      receivedAt: "2026-02-01T00:00:00.000Z",
      expiryDate: "2027-03-01",
    });
    opt.savePolicy({ warehouseId, primaryAgingMode: "FEFO", fullCaseFirst: false });
    const order = readyOrder(5);
    const preview = opt.previewOrder({ orderId: order.order.id });
    expect(preview.plans[0]!.lines[0]!.expiryDate).toBe("2027-03-01");
  });

  it("full case first uses units_per_carton and reports loose units", () => {
    seedLayer({ locationId: locA, qty: 100, receivedAt: "2026-01-01T00:00:00.000Z" });
    opt.savePolicy({
      warehouseId,
      primaryAgingMode: "FIFO",
      fullCaseFirst: true,
      agingBeforeFullCase: true,
    });
    const order = readyOrder(48);
    const preview = opt.previewOrder({ orderId: order.order.id });
    const plan = preview.plans.find((p) => p.strategyLabel.includes("FULL_CASE")) ?? preview.plans[0]!;
    expect(plan.fullCaseQuantity).toBe(48);
    expect(plan.looseUnitQuantity).toBe(0);
    expect(plan.lines[0]!.fullCaseQuantity).toBe(48);
  });

  it("hard filters quarantine / expired / zero available", () => {
    seedLayer({ locationId: quarantineId, qty: 50, receivedAt: "2026-01-01T00:00:00.000Z" });
    seedLayer({
      locationId: locA,
      qty: 5,
      batch: "EXP",
      receivedAt: "1999-01-01T00:00:00.000Z",
      expiryDate: "2000-01-01",
    });
    const candidates = layers.listLayerCandidates({
      warehouseId,
      productId,
      agingMode: "FEFO",
      fefoNullExpiryMode: "AFTER_DATED",
    });
    expect(candidates.every((c) => !c.eligible || c.locationId !== quarantineId)).toBe(true);
    expect(
      candidates.filter((c) => c.expiryDate === "2000-01-01").every((c) => c.rejectionReason === "expired"),
    ).toBe(true);
  });

  it("commit binds aging_layer_id on reservation and does not change on_hand", () => {
    seedLayer({ locationId: locA, qty: 40, receivedAt: "2026-01-01T00:00:00.000Z" });
    const order = readyOrder(10);
    const beforeOnHand = onHand();
    const beforeTxn = txnCount();
    const preview = opt.previewOrder({ orderId: order.order.id });
    const committed = opt.commitOrder({
      orderId: order.order.id,
      runId: preview.id,
      actor: "tester",
      clientEventId: "commit-once-1",
    });
    expect(committed.status).toBe("committed");

    const res = db
      .prepare(
        `SELECT aging_layer_id, active_quantity, quantity, status
         FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
      )
      .all(order.order.id) as Array<Record<string, unknown>>;
    expect(res.length).toBeGreaterThan(0);
    expect(res.every((r) => r.aging_layer_id != null)).toBe(true);
    expect(Number(res[0]!.active_quantity ?? res[0]!.quantity)).toBe(10);

    expect(onHand()).toBe(beforeOnHand);
    expect(txnCount()).toBe(beforeTxn);
    expect(shippedQty(order.order.id)).toBe(0);

    const layerAvail = layers.listLayerCandidates({
      warehouseId,
      productId,
      agingMode: "FIFO",
      fefoNullExpiryMode: "AFTER_DATED",
    });
    const reservedLayer = layerAvail.find(
      (c) => c.agingLayerId === Number(res[0]!.aging_layer_id),
    )!;
    expect(reservedLayer.reservedLayerQuantity).toBe(10);
    expect(reservedLayer.availableLayerQuantity).toBe(reservedLayer.remainingQuantity - 10);
  });

  it("idempotent commit with clientEventId (100 replays)", () => {
    seedLayer({ locationId: locA, qty: 30, receivedAt: "2026-01-01T00:00:00.000Z" });
    const order = readyOrder(6);
    const preview = opt.previewOrder({ orderId: order.order.id });
    const first = opt.commitOrder({
      orderId: order.order.id,
      runId: preview.id,
      clientEventId: "replay-key",
      actor: "tester",
    });
    for (let i = 0; i < 100; i++) {
      const again = opt.commitOrder({
        orderId: order.order.id,
        runId: preview.id,
        clientEventId: "replay-key",
        actor: "tester",
      });
      expect(again.id).toBe(first.id);
    }
    const resCount = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
          )
          .get(order.order.id) as { c: number }
      ).c,
    );
    expect(resCount).toBe(1);
  });

  it("expired preview cannot commit after inventory change", () => {
    seedLayer({ locationId: locA, qty: 20, receivedAt: "2026-01-01T00:00:00.000Z" });
    const order = readyOrder(5);
    const preview = opt.previewOrder({ orderId: order.order.id });
    seedLayer({ locationId: locB, qty: 3, receivedAt: "2026-02-01T00:00:00.000Z" });
    expect(() =>
      opt.commitOrder({ orderId: order.order.id, runId: preview.id, actor: "tester" }),
    ).toThrow(ValidationError);
  });

  it("partial allocation reports shortage without purchasing", () => {
    seedLayer({ locationId: locA, qty: 70, receivedAt: "2026-01-01T00:00:00.000Z" });
    opt.savePolicy({ warehouseId, allowPartialAllocation: true });
    const order = readyOrder(100);
    const preview = opt.previewOrder({ orderId: order.order.id });
    const plan = preview.plans[0]!;
    expect(plan.allocatedQuantity).toBe(70);
    expect(plan.shortageQuantity).toBe(30);
    const committed = opt.commitOrder({
      orderId: order.order.id,
      runId: preview.id,
      actor: "tester",
    });
    expect(committed.status).toBe("committed");
    expect(plan.shortageQuantity).toBe(30);
  });

  it("shipOutbound consumes preferred reserved aging layer", () => {
    seedLayer({
      locationId: locA,
      qty: 10,
      receivedAt: "2026-01-01T00:00:00.000Z",
      expiryDate: "2027-01-01",
    });
    seedLayer({
      locationId: locA,
      qty: 10,
      receivedAt: "2026-06-01T00:00:00.000Z",
      expiryDate: "2027-01-01",
    });
    opt.savePolicy({ warehouseId, primaryAgingMode: "FIFO", fullCaseFirst: false });
    const order = readyOrder(5);
    const preview = opt.previewOrder({ orderId: order.order.id });
    opt.commitOrder({ orderId: order.order.id, runId: preview.id, actor: "tester" });
    const res = db
      .prepare(
        `SELECT id, aging_layer_id, inventory_relation_id, quantity
         FROM inventory_reservations WHERE order_id = ? AND status = 'active' LIMIT 1`,
      )
      .get(order.order.id) as {
      id: number;
      aging_layer_id: number;
      inventory_relation_id: number;
      quantity: number;
    };
    const beforeLayers = aging.listActiveLayers(res.inventory_relation_id, "FIFO");
    const preferredBefore = beforeLayers.find((l) => l.id === res.aging_layer_id)!;
    expect(preferredBefore.remainingQuantity).toBeGreaterThanOrEqual(5);

    inventory.shipOutbound({
      inventoryRelationId: res.inventory_relation_id,
      quantity: 5,
      reservationId: res.id,
      shipmentId: 99,
      shipmentItemId: 1,
      shipmentNo: "SHIP-SP-1",
      outboundOrderId: order.order.id,
      idempotencyKey: "ship-sp-1",
    });

    const preferredAfter = aging.listActiveLayers(res.inventory_relation_id, "FIFO").find(
      (l) => l.id === res.aging_layer_id,
    );
    const remainingPreferred = preferredAfter?.remainingQuantity ?? 0;
    expect(remainingPreferred).toBe(preferredBefore.remainingQuantity - 5);
  });

  it("release frees layer available quantity for reallocation", () => {
    seedLayer({ locationId: locA, qty: 20, receivedAt: "2026-01-01T00:00:00.000Z" });
    const order = readyOrder(8);
    const preview = opt.previewOrder({ orderId: order.order.id });
    opt.commitOrder({ orderId: order.order.id, runId: preview.id, actor: "tester" });
    const layerId = Number(
      (
        db
          .prepare(
            `SELECT aging_layer_id FROM inventory_reservations WHERE order_id = ? AND status='active'`,
          )
          .get(order.order.id) as { aging_layer_id: number }
      ).aging_layer_id,
    );
    expect(layers.layerReserved(layerId)).toBe(8);
    new AllocationService(db).release({
      orderId: order.order.id,
      actor: "tester",
      reason: "short_pick",
    });
    expect(layers.layerReserved(layerId)).toBe(0);
    const again = opt.previewOrder({ orderId: order.order.id });
    expect(again.plans[0]!.allocatedQuantity).toBe(8);
  });

  it("two orders cannot oversell the same aging layer", () => {
    seedLayer({ locationId: locA, qty: 10, receivedAt: "2026-01-01T00:00:00.000Z" });
    opt.savePolicy({ warehouseId, allowPartialAllocation: false });
    const a = readyOrder(8);
    const b = readyOrder(8);
    opt.commitOrder({ orderId: a.order.id, actor: "a" });
    expect(() => opt.commitOrder({ orderId: b.order.id, actor: "b" })).toThrow();
    const totalReserved = Number(
      (
        db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
             FROM inventory_reservations WHERE status = 'active'`,
          )
          .get() as { q: number }
      ).q,
    );
    expect(totalReserved).toBeLessThanOrEqual(10);
    expect(totalReserved).toBe(8);
  });

  it("score breakdown present on each plan; compare returns multiple plans", () => {
    seedLayer({ locationId: locA, qty: 40, receivedAt: "2026-01-01T00:00:00.000Z" });
    seedLayer({ locationId: locB, qty: 40, receivedAt: "2026-02-01T00:00:00.000Z" });
    const order = readyOrder(12);
    const run = opt.compareStrategies({ orderId: order.order.id });
    expect(run.plans.length).toBeGreaterThanOrEqual(2);
    for (const p of run.plans) {
      expect(p.scoreBreakdown).toBeTruthy();
      expect(typeof p.totalScore).toBe("number");
      expect(p.distanceQuality === "estimated" || p.distanceQuality === "exact").toBe(true);
    }
  });

  it("policy versions are append-only", () => {
    const p1 = opt.savePolicy({ warehouseId, primaryAgingMode: "FIFO" });
    const p2 = opt.savePolicy({ warehouseId, primaryAgingMode: "FEFO" });
    expect(p2.version).toBe(p1.version + 1);
    const versions = Number(
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM picking_policy_versions WHERE policy_id = ?`)
          .get(p1.id) as { c: number }
      ).c,
    );
    expect(versions).toBe(2);
  });

  it("legacy bypass guard rejects forbidden sources", () => {
    expect(() => assertNotSmartPickingLegacyBypass("direct_relation_allocate", db)).toThrow(
      ValidationError,
    );
    expect(() => assertSmartPickingPermission("smart-picking.commit", { role: "operator" })).toThrow(
      ValidationError,
    );
  });

  it("dashboard returns metrics without starting Stage 20.4 map modules", () => {
    seedLayer({ locationId: locA, qty: 10, receivedAt: "2026-01-01T00:00:00.000Z" });
    readyOrder(3);
    const dash = opt.dashboard(warehouseId);
    expect(dash.pendingOptimizeOrders).toBeGreaterThanOrEqual(1);
    expect(
      Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name LIKE 'warehouse_map_live%'`,
            )
            .get() as { c: number }
        ).c,
      ),
    ).toBe(0);
  });
});
