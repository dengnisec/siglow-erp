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
  WavePlanningService,
  WaveTaskService,
  WavePickingExecutionService,
} from "../src/services/wave/index.js";
import {
  DynamicReallocationService,
  ReallocationDecisionService,
  assertNotLegacyReallocationBypass,
} from "../src/services/reallocation/index.js";

describe("Stage 19.6 acceptance fixes — wave short + prePickingReallocate guard", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let allocation: AllocationService;
  let routing: RoutingService;
  let planning: WavePlanningService;
  let waveTasks: WaveTaskService;
  let waveExec: WavePickingExecutionService;
  let picking: PickingTaskService;
  let pickExec: PickingExecutionService;
  let realloc: DynamicReallocationService;
  let decisions: ReallocationDecisionService;
  let warehouseId: number;
  let productId: number;
  let locationA: { id: number; code: string };
  let barcode: string;
  let orderA: number;
  let orderB: number;
  let onHandA: number;
  let onHandB: number;
  let revisionA: number;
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
    waveExec = new WavePickingExecutionService(db);
    picking = new PickingTaskService(db);
    pickExec = new PickingExecutionService(db);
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
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id IN (?, ?)`).run(locA.id, locB.id);
    // Loc A has limited stock so both orders allocate here; Loc B is alternate for recovery.
    productLocations.create({
      product_id: productId,
      location_id: locA.id,
      quantity: 20,
      batch_no: "BATCH-A",
    });
    productLocations.create({
      product_id: productId,
      location_id: locB.id,
      quantity: 20,
      batch_no: "BATCH-A",
    });

    orderA = seedOrder(5);
    orderB = seedOrder(3);

    const pls = db.prepare(`SELECT quantity, revision FROM product_locations ORDER BY id`).all() as Array<{
      quantity: number;
      revision: number;
    }>;
    onHandA = pls[0]!.quantity;
    onHandB = pls[1]!.quantity;
    revisionA = pls[0]!.revision;
    txnCount = (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c;
  });

  function assertInventoryBoundary(orderIds: number[]): void {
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
    }
  }

  function startWave(): number {
    const created = planning.create({
      warehouseId,
      orderIds: [orderA, orderB],
      waveType: "batch",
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

  function shortOnlyOrderA(waveId: number, shortQty = 1): {
    itemA: Record<string, unknown>;
    itemB: Record<string, unknown>;
    shortRes: Record<string, unknown>;
  } {
    waveExec.scanLocation({
      waveId,
      scannedValue: locationA.code,
      clientEventId: `loc-${waveId}`,
      deviceId: "dev-1",
    });
    // Pick enough for both orders minus short on A only (5+3=8, pick 7 → short 1 on A after sort)
    waveExec.confirmPick({
      waveId,
      quantity: 7,
      productId,
      clientEventId: `pick-${waveId}`,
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
    waveExec.confirmSort({
      waveId,
      poolId: Number(pool.id),
      waveItemId: Number(itemA.id),
      quantity: 5 - shortQty,
      clientEventId: `sortA-${waveId}`,
      deviceId: "dev-1",
    });
    waveExec.confirmSort({
      waveId,
      poolId: Number(pool.id),
      waveItemId: Number(itemB.id),
      quantity: 3,
      clientEventId: `sortB-${waveId}`,
      deviceId: "dev-1",
    });
    const shortRes = waveExec.reportShort({
      waveId,
      strategy: "MANUAL",
      assignments: [{ waveItemId: Number(itemA.id), shortQuantity: shortQty }],
      reasonCode: "location_empty",
      clientEventId: `shortA-${waveId}`,
      deviceId: "dev-1",
    });
    return { itemA, itemB, shortRes };
  }

  it("Wave Short auto-creates unique Reallocation Request with required links", () => {
    const waveId = startWave();
    const { itemA, shortRes } = shortOnlyOrderA(waveId, 1);
    const ids = shortRes.reallocationRequestIds as number[];
    expect(ids).toHaveLength(1);
    const req = db.prepare(`SELECT * FROM reallocation_requests WHERE id = ?`).get(ids[0]!) as Record<
      string,
      unknown
    >;
    expect(req.source_type).toBe("wave_shortage");
    expect(Number(req.wave_id)).toBe(waveId);
    expect(Number(req.wave_item_id)).toBe(Number(itemA.id));
    expect(Number(req.outbound_order_id)).toBe(orderA);
    expect(Number(req.outbound_order_line_id)).toBe(Number(itemA.outbound_order_line_id));
    expect(Number(req.original_allocation_id)).toBe(Number(itemA.allocation_id));
    expect(req.original_reservation_id).toBeTruthy();
    expect(Number(req.product_id)).toBe(productId);
    expect(String(req.original_batch_no)).toBe("BATCH-A");
    expect(Number(req.required_recovery_quantity)).toBe(1);
    assertInventoryBoundary([orderA, orderB]);
  });

  it("duplicate Wave Short event and createRequest replay stay idempotent (100x → 1 request)", () => {
    const waveId = startWave();
    const { itemA, shortRes } = shortOnlyOrderA(waveId, 1);
    const firstId = (shortRes.reallocationRequestIds as number[])[0]!;

    for (let i = 0; i < 100; i++) {
      const dup = waveExec.reportShort({
        waveId,
        strategy: "MANUAL",
        assignments: [{ waveItemId: Number(itemA.id), shortQuantity: 1 }],
        clientEventId: `shortA-${waveId}`,
        deviceId: "dev-1",
      });
      expect(dup.duplicate).toBe(true);
    }

    for (let i = 0; i < 100; i++) {
      const again = realloc.createRequest({
        sourceType: "wave_shortage",
        outboundOrderId: orderA,
        outboundOrderLineId: Number(itemA.outbound_order_line_id),
        waveId,
        waveItemId: Number(itemA.id),
        originalAllocationId: Number(itemA.allocation_id),
      });
      expect(again.requestId).toBe(firstId);
    }

    const count = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM reallocation_requests
           WHERE wave_item_id = ? AND status NOT IN ('cancelled','rejected','failed')`,
        )
        .get(Number(itemA.id)) as { c: number }
    ).c;
    expect(count).toBe(1);
  });

  it("Wave Short affects only the shorted order; other order unchanged", () => {
    const waveId = startWave();
    const { itemA, itemB, shortRes } = shortOnlyOrderA(waveId, 1);
    expect((shortRes.reallocationRequestIds as number[]).length).toBe(1);

    const reqForB = db
      .prepare(`SELECT COUNT(*) AS c FROM reallocation_requests WHERE outbound_order_id = ?`)
      .get(orderB) as { c: number };
    expect(reqForB.c).toBe(0);

    const afterB = db
      .prepare(`SELECT * FROM picking_wave_task_items WHERE id = ?`)
      .get(Number(itemB.id)) as Record<string, unknown>;
    expect(Number(afterB.short_quantity)).toBe(0);
    expect(Number(afterB.picked_quantity)).toBe(3);
    expect(Number(afterB.allocation_id)).toBe(Number(itemB.allocation_id));

    const afterA = db
      .prepare(`SELECT * FROM picking_wave_task_items WHERE id = ?`)
      .get(Number(itemA.id)) as Record<string, unknown>;
    expect(Number(afterA.short_quantity)).toBe(1);
  });

  it("Wave Recovery Task after main route complete; completed wave rejects patch; no oversell", () => {
    const waveId = startWave();
    const { itemA, shortRes } = shortOnlyOrderA(waveId, 1);
    const requestId = (shortRes.reallocationRequestIds as number[])[0]!;

    // Complete main stop while wave still in_progress
    waveExec.completeStop(waveId);
    const mainStopsBefore = db
      .prepare(`SELECT id, status, sequence_no FROM picking_wave_stops WHERE wave_id = ? ORDER BY sequence_no`)
      .all(waveId) as Array<Record<string, unknown>>;
    expect(mainStopsBefore.every((s) => ["completed", "partially_completed"].includes(String(s.status)))).toBe(
      true,
    );
    const mainStopIds = mainStopsBefore.map((s) => Number(s.id));
    const shortEventCountBefore = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM picking_wave_scan_events WHERE wave_id = ? AND event_type = 'short_report'`)
        .get(waveId) as { c: number }
    ).c;

    const preview = realloc.preview({
      requestId,
      strategyCode: "SAME_BATCH_FIRST",
      allowBatchSubstitution: false,
      actor: "sup",
    });
    expect(preview.recoveryRequired).toBe(1);
    realloc.decide({
      requestId,
      decisionType: "approve_recommended",
      actor: "sup",
      reason: "recover wave short",
    });
    const applied = decisions.apply({ requestId, actor: "sup", snapshotToken: preview.snapshotToken });
    expect(applied.appliedQuantity).toBe(1);

    const patchItems = db
      .prepare(
        `SELECT * FROM execution_patch_items
         WHERE patch_set_id = ? AND patch_kind = 'recovery_task_created'`,
      )
      .all(applied.patchSetId) as Array<Record<string, unknown>>;
    expect(patchItems.length).toBeGreaterThan(0);

    // Original main stops preserved (not rewritten)
    for (const id of mainStopIds) {
      const stop = db.prepare(`SELECT * FROM picking_wave_stops WHERE id = ?`).get(id) as Record<
        string,
        unknown
      >;
      expect(["completed", "partially_completed"].includes(String(stop.status))).toBe(true);
    }
    const recoveryStops = db
      .prepare(
        `SELECT * FROM picking_wave_stops WHERE wave_id = ? AND id NOT IN (${mainStopIds.map(() => "?").join(",")})`,
      )
      .all(waveId, ...mainStopIds) as Array<Record<string, unknown>>;
    expect(recoveryStops.length).toBeGreaterThan(0);
    expect(recoveryStops.every((s) => Number(s.order_count) === 1)).toBe(true);

    // Only order A recovery items; order B item count unchanged for original allocation
    const itemsB = db
      .prepare(`SELECT COUNT(*) AS c FROM picking_wave_task_items WHERE wave_id = ? AND outbound_order_id = ?`)
      .get(waveId, orderB) as { c: number };
    expect(itemsB.c).toBe(1);

    const reservedActive = (
      db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
           FROM inventory_reservations WHERE status='active'`,
        )
        .get() as { q: number }
    ).q;
    const onHandTotal = (
      db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as { q: number }
    ).q;
    expect(reservedActive).toBeLessThanOrEqual(onHandTotal);

    // Original short / scan history retained
    const shortItem = db
      .prepare(`SELECT short_quantity, recovered_quantity FROM picking_wave_task_items WHERE id = ?`)
      .get(Number(itemA.id)) as { short_quantity: number; recovered_quantity: number };
    expect(shortItem.short_quantity).toBe(1);
    expect(shortItem.recovered_quantity).toBe(1);
    expect(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_wave_scan_events WHERE wave_id = ? AND event_type = 'short_report'`,
          )
          .get(waveId) as { c: number }
      ).c,
    ).toBe(shortEventCountBefore);

    assertInventoryBoundary([orderA, orderB]);
  });

  it("Wave completed before patch rejects apply", () => {
    const waveId = startWave();
    const { itemA, shortRes } = shortOnlyOrderA(waveId, 1);
    const requestId = (shortRes.reallocationRequestIds as number[])[0]!;
    waveExec.completeStop(waveId);
    waveTasks.complete(waveId);

    const preview = realloc.preview({
      requestId,
      strategyCode: "SAME_BATCH_FIRST",
      actor: "sup",
    });
    realloc.decide({
      requestId,
      decisionType: "approve_recommended",
      actor: "sup",
      reason: "too late",
    });
    expect(() =>
      decisions.apply({ requestId, actor: "sup", snapshotToken: preview.snapshotToken }),
    ).toThrow(/wave_completed_before_patch/);

    // History untouched by failed apply
    expect(
      Number(
        (
          db.prepare(`SELECT short_quantity FROM picking_wave_task_items WHERE id = ?`).get(Number(itemA.id)) as {
            short_quantity: number;
          }
        ).short_quantity,
      ),
    ).toBe(1);
    assertInventoryBoundary([orderA, orderB]);
  });

  it("prePickingReallocate works before picking; rejects after start / picked / short / wave", () => {
    const preOrder = seedOrder(4);
    const ok = allocation.prePickingReallocate({
      orderId: preOrder,
      strategyCode: "FIFO",
      allowPartial: false,
      actor: "tester",
      reason: "pre_pick_ok",
    });
    expect(ok.runNo).toBeTruthy();

    const taskOrder = seedOrder(4);
    const created = picking.create({ outboundOrderId: taskOrder, actor: "tester" });
    picking.assign({
      taskId: created.taskId,
      operatorId: "op1",
      operatorName: "Op",
      deviceId: "dev-2",
    });
    picking.start(created.taskId, "tester");
    expect(() =>
      allocation.reallocate({
        orderId: taskOrder,
        strategyCode: "FIFO",
        allowPartial: false,
        actor: "tester",
      }),
    ).toThrow(/legacy_reallocation_bypass_attempt/);

    const anomalyAfterStart = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM audit_anomalies WHERE anomaly_type = 'legacy_reallocation_bypass_attempt'`,
        )
        .get() as { c: number }
    ).c;
    expect(anomalyAfterStart).toBeGreaterThan(0);

    // picked_quantity path
    const pickOrder = seedOrder(4);
    const t2 = picking.create({ outboundOrderId: pickOrder, actor: "tester" });
    picking.assign({
      taskId: t2.taskId,
      operatorId: "op1",
      operatorName: "Op",
      deviceId: "dev-3",
    });
    picking.start(t2.taskId, "tester");
    const detail = picking.getDetail(t2.taskId);
    const item = detail.items[0]!;
    const stop = detail.stops[0]!;
    pickExec.scanLocation({
      taskId: t2.taskId,
      scannedValue: String(stop.location_code_snapshot),
      clientEventId: "ploc",
      deviceId: "dev-3",
    });
    pickExec.scanProduct({
      taskId: t2.taskId,
      scannedValue: barcode,
      clientEventId: "pprod",
      deviceId: "dev-3",
    });
    pickExec.confirmQuantity({
      taskId: t2.taskId,
      itemId: Number(item.id),
      quantity: 1,
      clientEventId: "pqty",
      deviceId: "dev-3",
    });
    expect(() =>
      allocation.prePickingReallocate({
        orderId: pickOrder,
        strategyCode: "FIFO",
        allowPartial: false,
      }),
    ).toThrow(/legacy_reallocation_bypass_attempt/);

    // short pick
    const shortOrder = seedOrder(4);
    const t3 = picking.create({ outboundOrderId: shortOrder, actor: "tester" });
    picking.assign({
      taskId: t3.taskId,
      operatorId: "op1",
      operatorName: "Op",
      deviceId: "dev-4",
    });
    picking.start(t3.taskId, "tester");
    const d3 = picking.getDetail(t3.taskId);
    pickExec.scanLocation({
      taskId: t3.taskId,
      scannedValue: String(d3.stops[0]!.location_code_snapshot),
      clientEventId: "sloc",
      deviceId: "dev-4",
    });
    pickExec.reportShort({
      taskId: t3.taskId,
      itemId: Number(d3.items[0]!.id),
      shortQuantity: 4,
      reasonCode: "insufficient_stock",
      clientEventId: "sshort",
      deviceId: "dev-4",
    });
    expect(() =>
      allocation.reallocate({
        orderId: shortOrder,
        strategyCode: "FIFO",
        allowPartial: false,
      }),
    ).toThrow(/legacy_reallocation_bypass_attempt/);

    // wave order — pre-picking reallocate forbidden once included in a wave
    const waveOnly = planning.create({
      warehouseId,
      orderIds: [orderA, orderB],
      waveType: "batch",
      actor: "tester",
    });
    expect(() =>
      allocation.prePickingReallocate({
        orderId: orderA,
        strategyCode: "FIFO",
        allowPartial: false,
      }),
    ).toThrow(/legacy_reallocation_bypass_attempt/);
    void waveOnly;

    expect(() => assertNotLegacyReallocationBypass("short_pick_recovery", db, { orderId: shortOrder })).toThrow(
      /legacy_reallocation_bypass_attempt/,
    );
    const bypassAnomalies = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM audit_anomalies WHERE anomaly_type = 'legacy_reallocation_bypass_attempt'`,
        )
        .get() as { c: number }
    ).c;
    expect(bypassAnomalies).toBeGreaterThanOrEqual(4);
  });
});
