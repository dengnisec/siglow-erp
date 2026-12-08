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
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import {
  WavePlanningService,
  WaveTaskService,
  WavePickingExecutionService,
  assertNotLegacyBatchPickingBypass,
  assertWavePermission,
} from "../src/services/wave/index.js";

describe("Wave picking (Stage 19.5)", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let allocation: AllocationService;
  let routing: RoutingService;
  let planning: WavePlanningService;
  let waveTasks: WaveTaskService;
  let exec: WavePickingExecutionService;
  let picking: PickingTaskService;
  let warehouseId: number;
  let productId: number;
  let locationId: number;
  let locationCode: string;
  let barcode: string;
  let orderA: number;
  let orderB: number;
  let onHand: number;
  let revision: number;
  let txnCount: number;

  function seedOrder(qty: number): number {
    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: qty }],
      createdBy: "tester",
    });
    const id = detail.order.id;
    core.setReady(id, "tester");
    allocation.commit({ orderId: id, strategyCode: "FIFO", allowPartial: false });
    routing.commit({ orderId: id, strategyCode: "LOCATION_SEQUENCE", actor: "tester" });
    return id;
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    core = new OutboundOrderCoreService(db);
    allocation = new AllocationService(db);
    routing = new RoutingService(db);
    planning = new WavePlanningService(db);
    waveTasks = new WaveTaskService(db);
    exec = new WavePickingExecutionService(db);
    picking = new PickingTaskService(db);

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
    productLocations.create({ product_id: productId, location_id: locationId, quantity: 100 });

    orderA = seedOrder(5);
    orderB = seedOrder(3);

    const pl = db.prepare(`SELECT quantity, revision FROM product_locations LIMIT 1`).get() as {
      quantity: number;
      revision: number;
    };
    onHand = pl.quantity;
    revision = pl.revision;
    txnCount = (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c;
  });

  function assertNoInventorySideEffects(orderIds: number[]): void {
    const pl = db.prepare(`SELECT quantity, revision FROM product_locations LIMIT 1`).get() as {
      quantity: number;
      revision: number;
    };
    expect(pl.quantity).toBe(onHand);
    expect(pl.revision).toBe(revision);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c).toBe(
      txnCount,
    );
    for (const orderId of orderIds) {
      expect(
        (
          db
            .prepare(
              `SELECT COALESCE(SUM(shipped_quantity),0) AS q FROM outbound_order_items WHERE order_id = ?`,
            )
            .get(orderId) as { q: number }
        ).q,
      ).toBe(0);
      expect(
        (
          db
            .prepare(
              `SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_reservations WHERE order_id = ? AND status='active'`,
            )
            .get(orderId) as { q: number }
        ).q,
      ).toBeGreaterThan(0);
    }
  }

  function startWave(type: "batch" | "cluster" = "batch"): number {
    const created = planning.create({
      warehouseId,
      orderIds: [orderA, orderB],
      waveType: type,
      actor: "tester",
    });
    waveTasks.release(created.waveId, "tester");
    waveTasks.assign({
      waveId: created.waveId,
      operatorId: "op1",
      operatorName: "Op One",
      deviceId: "dev-1",
    });
    waveTasks.start(created.waveId, "tester");
    return created.waveId;
  }

  it("candidates: same warehouse eligible; rejects active task / wave / stale route / released reservation", () => {
    const cands = planning.candidates({ warehouseId, strategyCode: "SAME_PRODUCT", seedOrderId: orderA });
    expect(cands.filter((c) => c.eligible).map((c) => c.orderId).sort()).toEqual([orderA, orderB].sort());

    const wh2 = new WarehouseRepository(db).create({ code: "WH2", name: "Other" }).id;
    const other = planning.candidates({ warehouseId: wh2 });
    expect(other).toHaveLength(0);

    picking.create({ outboundOrderId: orderA, actor: "tester" });
    const afterTask = planning.candidates({ warehouseId });
    expect(afterTask.find((c) => c.orderId === orderA)?.eligible).toBe(false);
    expect(afterTask.find((c) => c.orderId === orderA)?.hardFailures).toContain("order_already_in_active_task");

    db.prepare(`UPDATE picking_tasks SET status = 'cancelled', updated_at = ? WHERE outbound_order_id = ?`).run(
      new Date().toISOString(),
      orderA,
    );

    const wave = planning.create({ warehouseId, orderIds: [orderA], waveType: "batch" });
    const afterWave = planning.candidates({ warehouseId });
    expect(afterWave.find((c) => c.orderId === orderA)?.hardFailures).toContain("order_already_in_active_wave");
    waveTasks.cancel(wave.waveId, "tester");

    allocation.release({ orderId: orderB, actor: "tester", reason: "test" });
    const afterRelease = planning.candidates({ warehouseId });
    const releasedCand = afterRelease.find((c) => c.orderId === orderB);
    expect(releasedCand == null || releasedCand.eligible === false).toBe(true);
  });

  it("preview is read-only and merges stops while preserving order detail", () => {
    const before = (db.prepare(`SELECT COUNT(*) AS c FROM picking_waves`).get() as { c: number }).c;
    const preview = planning.preview({
      warehouseId,
      orderIds: [orderA, orderB],
      waveType: "batch",
      strategyCode: "SAME_PRODUCT",
    });
    expect(preview.totals.stopCount).toBe(1);
    expect(preview.totals.estimatedStopSavings).toBeGreaterThan(0);
    expect(preview.stops[0]!.items.length).toBe(2);
    expect(preview.stops[0]!.items.map((i) => i.orderId).sort()).toEqual([orderA, orderB].sort());
    expect(preview.explanation).toBeTruthy();
    expect((db.prepare(`SELECT COUNT(*) AS c FROM picking_waves`).get() as { c: number }).c).toBe(before);
  });

  it("commit creates wave relations/stops/items and is idempotent for same set", () => {
    const a = planning.create({ warehouseId, orderIds: [orderA, orderB], waveType: "batch" });
    expect(a.waveNo.startsWith("WAVE-")).toBe(true);
    const detail = waveTasks.getDetail(a.waveId);
    expect(detail.orders).toHaveLength(2);
    expect(detail.stops).toHaveLength(1);
    expect(detail.items).toHaveLength(2);

    const again = planning.create({ warehouseId, orderIds: [orderA, orderB], waveType: "batch" });
    expect(again.waveId).toBe(a.waveId);

    const orderC = seedOrder(2);
    expect(() =>
      planning.create({ warehouseId, orderIds: [orderA, orderC], waveType: "batch" }),
    ).toThrow(/order_already_in_active_wave/);

    expect(() => picking.create({ outboundOrderId: orderA })).toThrow(/order_already_in_active_wave/);
  });

  it("batch mode: pool pick does not bump order picked until sortation; oversort rejected; unsorted blocks complete", () => {
    const waveId = startWave("batch");
    exec.scanLocation({
      waveId,
      scannedValue: locationCode,
      clientEventId: "loc1",
      deviceId: "dev-1",
    });
    exec.scanProduct({
      waveId,
      scannedValue: barcode,
      clientEventId: "prod1",
      deviceId: "dev-1",
    });
    const pick = exec.confirmPick({
      waveId,
      quantity: 8,
      productId,
      clientEventId: "pick1",
      deviceId: "dev-1",
    });
    expect(pick.accepted).toBe(true);
    expect(pick.orderPickedIncreased).toBe(false);

    const linePicked = (
      db
        .prepare(`SELECT COALESCE(SUM(picked_quantity),0) AS q FROM outbound_order_items WHERE order_id IN (?,?)`)
        .get(orderA, orderB) as { q: number }
    ).q;
    expect(linePicked).toBe(0);

    const pool = (
      db.prepare(`SELECT * FROM picking_wave_picked_pools WHERE wave_id = ?`).get(waveId) as Record<
        string,
        unknown
      >
    );
    expect(Number(pool.picked_total)).toBe(8);
    expect(Number(pool.sorted_total)).toBe(0);

    expect(() => waveTasks.complete(waveId)).toThrow();
    expect(() => exec.completeStop(waveId)).toThrow(/unsorted|ITEMS/i);

    const items = db
      .prepare(`SELECT * FROM picking_wave_task_items WHERE wave_id = ? ORDER BY outbound_order_id`)
      .all(waveId) as Array<Record<string, unknown>>;
    const itemA = items.find((i) => Number(i.outbound_order_id) === orderA)!;
    const itemB = items.find((i) => Number(i.outbound_order_id) === orderB)!;

    exec.confirmSort({
      waveId,
      poolId: Number(pool.id),
      waveItemId: Number(itemA.id),
      quantity: 5,
      clientEventId: "sortA",
      deviceId: "dev-1",
    });
    expect(() =>
      exec.confirmSort({
        waveId,
        poolId: Number(pool.id),
        waveItemId: Number(itemB.id),
        quantity: 99,
        clientEventId: "sortOver",
        deviceId: "dev-1",
      }),
    ).toThrow(/quantity_oversort/);

    exec.confirmSort({
      waveId,
      poolId: Number(pool.id),
      waveItemId: Number(itemB.id),
      quantity: 3,
      clientEventId: "sortB",
      deviceId: "dev-1",
    });

    const after = (
      db
        .prepare(`SELECT COALESCE(SUM(picked_quantity),0) AS q FROM outbound_order_items WHERE order_id IN (?,?)`)
        .get(orderA, orderB) as { q: number }
    ).q;
    expect(after).toBe(8);

    exec.completeStop(waveId, "tester");
    const done = waveTasks.complete(waveId, "tester");
    expect(done.status).toBe("completed");
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderA)).toMatchObject({
      status: "picked",
    });
    expect(db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderB)).toMatchObject({
      status: "picked",
    });
    assertNoInventorySideEffects([orderA, orderB]);
  });

  it("cluster mode: correct container vs wrong container; order qty isolation", () => {
    const waveId = startWave("cluster");
    const containers = db
      .prepare(`SELECT * FROM picking_wave_containers WHERE wave_id = ?`)
      .all(waveId) as Array<Record<string, unknown>>;
    const cA = containers.find((c) => Number(c.outbound_order_id) === orderA)!;
    const cB = containers.find((c) => Number(c.outbound_order_id) === orderB)!;

    exec.scanLocation({
      waveId,
      scannedValue: locationCode,
      clientEventId: "cloc",
      deviceId: "dev-1",
    });
    exec.scanProduct({
      waveId,
      scannedValue: barcode,
      clientEventId: "cprod",
      deviceId: "dev-1",
    });
    const wrong = exec.scanContainer({
      waveId,
      scannedValue: String(cB.container_code),
      outboundOrderId: orderA,
      clientEventId: "cwrong",
      deviceId: "dev-1",
    });
    expect(wrong.accepted).toBe(false);

    const ok = exec.scanContainer({
      waveId,
      scannedValue: String(cA.container_code),
      outboundOrderId: orderA,
      clientEventId: "cok",
      deviceId: "dev-1",
    });
    expect(ok.accepted).toBe(true);

    const pick = exec.confirmPick({
      waveId,
      quantity: 5,
      productId,
      containerId: Number(cA.id),
      clientEventId: "cpick",
      deviceId: "dev-1",
    });
    expect(pick.accepted).toBe(true);
    expect(pick.orderPickedIncreased).toBe(true);
    expect(
      (
        db
          .prepare(`SELECT picked_quantity FROM outbound_order_items WHERE order_id = ?`)
          .get(orderA) as { picked_quantity: number }
      ).picked_quantity,
    ).toBe(5);
    expect(
      (
        db
          .prepare(`SELECT picked_quantity FROM outbound_order_items WHERE order_id = ?`)
          .get(orderB) as { picked_quantity: number }
      ).picked_quantity,
    ).toBe(0);

    exec.confirmPick({
      waveId,
      quantity: 3,
      productId,
      containerId: Number(cB.id),
      clientEventId: "cpickB",
      deviceId: "dev-1",
    });
    exec.completeStop(waveId);
    waveTasks.complete(waveId);
    assertNoInventorySideEffects([orderA, orderB]);
  });

  it("manual short assignment required; does not silently split shortage", () => {
    const waveId = startWave("batch");
    exec.scanLocation({
      waveId,
      scannedValue: locationCode,
      clientEventId: "sloc",
      deviceId: "dev-1",
    });
    exec.confirmPick({
      waveId,
      quantity: 6,
      productId,
      clientEventId: "spick",
      deviceId: "dev-1",
    });
    const pool = db.prepare(`SELECT * FROM picking_wave_picked_pools WHERE wave_id = ?`).get(waveId) as Record<
      string,
      unknown
    >;
    const items = db
      .prepare(`SELECT * FROM picking_wave_task_items WHERE wave_id = ? ORDER BY outbound_order_id`)
      .all(waveId) as Array<Record<string, unknown>>;
    const itemA = items.find((i) => Number(i.outbound_order_id) === orderA)!;
    const itemB = items.find((i) => Number(i.outbound_order_id) === orderB)!;
    exec.confirmSort({
      waveId,
      poolId: Number(pool.id),
      waveItemId: Number(itemA.id),
      quantity: 4,
      clientEventId: "ssA",
      deviceId: "dev-1",
    });
    exec.confirmSort({
      waveId,
      poolId: Number(pool.id),
      waveItemId: Number(itemB.id),
      quantity: 2,
      clientEventId: "ssB",
      deviceId: "dev-1",
    });

    expect(() =>
      exec.reportShort({
        waveId,
        strategy: "MANUAL",
        clientEventId: "shortEmpty",
        deviceId: "dev-1",
      }),
    ).toThrow(/short_assignment_required/);

    exec.reportShort({
      waveId,
      strategy: "MANUAL",
      assignments: [
        { waveItemId: Number(itemA.id), shortQuantity: 1 },
        { waveItemId: Number(itemB.id), shortQuantity: 1 },
      ],
      clientEventId: "shortOk",
      deviceId: "dev-1",
    });
    exec.completeStop(waveId);
    const done = waveTasks.complete(waveId);
    expect(done.status).toBe("completed_with_shortage");
    assertNoInventorySideEffects([orderA, orderB]);
  });

  it("client event replay 100 times does not double pick/sort", () => {
    const waveId = startWave("batch");
    exec.scanLocation({
      waveId,
      scannedValue: locationCode,
      clientEventId: "rloc",
      deviceId: "dev-1",
    });
    for (let i = 0; i < 100; i++) {
      const r = exec.confirmPick({
        waveId,
        quantity: 8,
        productId,
        clientEventId: "rpick",
        deviceId: "dev-1",
      });
      if (i === 0) expect(r.accepted).toBe(true);
      else expect(r.duplicate).toBe(true);
    }
    const pool = db.prepare(`SELECT * FROM picking_wave_picked_pools WHERE wave_id = ?`).get(waveId) as Record<
      string,
      unknown
    >;
    expect(Number(pool.picked_total)).toBe(8);

    const itemA = db
      .prepare(`SELECT * FROM picking_wave_task_items WHERE wave_id = ? AND outbound_order_id = ?`)
      .get(waveId, orderA) as Record<string, unknown>;
    for (let i = 0; i < 100; i++) {
      const r = exec.confirmSort({
        waveId,
        poolId: Number(pool.id),
        waveItemId: Number(itemA.id),
        quantity: 5,
        clientEventId: "rsort",
        deviceId: "dev-1",
      });
      if (i === 0) expect(r.accepted).toBe(true);
      else expect(r.duplicate).toBe(true);
    }
    expect(Number((db.prepare(`SELECT sorted_total FROM picking_wave_picked_pools WHERE id = ?`).get(pool.id) as { sorted_total: number }).sorted_total)).toBe(5);
    assertNoInventorySideEffects([orderA, orderB]);
  });

  it("two devices: second device unauthorized by default", () => {
    const waveId = startWave("batch");
    expect(() =>
      exec.scanLocation({
        waveId,
        scannedValue: locationCode,
        clientEventId: "d2",
        deviceId: "dev-2",
      }),
    ).toThrow(/device_unauthorized/);
  });

  it("stale after reservation release; partial progress becomes conflict; no silent rebuild", () => {
    const created = planning.create({
      warehouseId,
      orderIds: [orderA, orderB],
      waveType: "batch",
    });
    allocation.release({ orderId: orderA, actor: "tester", reason: "test" });
    const wave = db.prepare(`SELECT status FROM picking_waves WHERE id = ?`).get(created.waveId) as {
      status: string;
    };
    expect(["stale", "conflict"]).toContain(wave.status);

    const waveId2 = (() => {
      // rebuild orders
      orderA = seedOrder(5);
      orderB = seedOrder(3);
      return startWave("batch");
    })();
    exec.scanLocation({
      waveId: waveId2,
      scannedValue: locationCode,
      clientEventId: "staleLoc",
      deviceId: "dev-1",
    });
    exec.confirmPick({
      waveId: waveId2,
      quantity: 2,
      productId,
      clientEventId: "stalePick",
      deviceId: "dev-1",
    });
    allocation.release({ orderId: orderA, actor: "tester", reason: "mid" });
    const after = db.prepare(`SELECT status FROM picking_waves WHERE id = ?`).get(waveId2) as {
      status: string;
    };
    expect(after.status).toBe("conflict");
    expect(() =>
      exec.confirmPick({
        waveId: waveId2,
        quantity: 1,
        productId,
        clientEventId: "afterConflict",
        deviceId: "dev-1",
      }),
    ).toThrow();
  });

  it("pause resume; cancel without progress; legacy bypass rejected; permissions", () => {
    const waveId = startWave("batch");
    waveTasks.pause(waveId, "tester");
    expect(db.prepare(`SELECT status FROM picking_waves WHERE id = ?`).get(waveId)).toMatchObject({
      status: "paused",
    });
    waveTasks.resume(waveId, "tester");
    expect(db.prepare(`SELECT status FROM picking_waves WHERE id = ?`).get(waveId)).toMatchObject({
      status: "in_progress",
    });

    const planned = planning.create({
      warehouseId,
      orderIds: [seedOrder(1)],
      waveType: "manual",
    });
    waveTasks.cancel(planned.waveId, "tester");
    expect(db.prepare(`SELECT status FROM picking_waves WHERE id = ?`).get(planned.waveId)).toMatchObject({
      status: "cancelled",
    });

    expect(() => assertNotLegacyBatchPickingBypass("legacy_batch_picking")).toThrow(
      /legacy_batch_picking_bypass_attempt/,
    );
    expect(() => assertWavePermission("wave.create", { role: "operator" })).toThrow(/operator_unauthorized/);
    expect(() => assertWavePermission("wave.execute", { role: "operator" })).not.toThrow();
  });

  it("wave numbers are unique and concurrent-safe via sequence table", () => {
    const nos = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const oid = seedOrder(1);
      const w = planning.create({ warehouseId, orderIds: [oid], waveType: "batch" });
      expect(nos.has(w.waveNo)).toBe(false);
      nos.add(w.waveNo);
      waveTasks.cancel(w.waveId);
    }
  });
});
