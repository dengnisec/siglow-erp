import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  assertNotReplenishmentLegacyBypass,
  assertReplenishmentPermission,
  ReplenishmentService,
} from "../src/services/replenishment/index.js";
import { ValidationError } from "../src/db/validation.js";

describe("Replenishment (Stage 20.6)", () => {
  let db: SqliteDatabase;
  let svc: ReplenishmentService;
  let inventory: InventoryService;
  let warehouseId: number;
  let productId: number;
  let pickId: number;
  let reserveId: number;
  let bulkId: number;
  let stagingId: number;

  function seedStock(
    locationId: number,
    qty: number,
    batchNo: string | null = null,
    opts?: { receivedAt?: string; expiryDate?: string },
  ) {
    inventory.increaseInventory({
      productId,
      locationId,
      quantity: qty,
      batchNo,
      sourceType: "inbound",
      sourceRef: `seed-${locationId}-${qty}-${batchNo ?? "nb"}-${Math.random()}`,
      ...(opts?.receivedAt ? { receivedAt: opts.receivedAt } : {}),
      ...(opts?.expiryDate ? { expiryDate: opts.expiryDate } : {}),
    });
  }

  function insertActiveReservation(relationId: number, qty: number) {
    const ts = new Date().toISOString();
    // Minimal stub rows to satisfy FKs when present — use nullable-safe direct insert if FKs require real orders.
    // Prefer inserting without FK enforcement for unit test isolation.
    db.pragma("foreign_keys = OFF");
    db.prepare(
      `INSERT INTO inventory_reservations (
         reservation_no, inventory_relation_id, product_id, location_id, batch_no,
         order_id, order_line_id, run_id, quantity, status, active_quantity,
         consumed_quantity, created_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, 1, 1, 1, ?, 'active', ?, 0, ?, ?)`,
    ).run(
      `RSV-TEST-${relationId}-${qty}`,
      relationId,
      productId,
      reserveId,
      qty,
      qty,
      ts,
      ts,
    );
    db.pragma("foreign_keys = ON");
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    svc = new ReplenishmentService(db);
    inventory = new InventoryService(db);

    warehouseId = new WarehouseRepository(db).create({
      code: "WH-REP",
      name: "Replenish WH",
    }).id;
    productId = new ProductRepository(db).create({
      reference: "SKU-REP",
      name: "Replenish Item",
      barcode: "BREP",
    }).id;
    db.prepare(`UPDATE products SET units_per_carton = 10 WHERE id = ?`).run(
      productId,
    );

    const locs = new LocationRepository(db);
    pickId = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    reserveId = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 2,
      position: 1,
      status: "active",
    }).id;
    bulkId = locs.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 2,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    stagingId = locs.create({
      warehouse_id: warehouseId,
      aisle: "R",
      zone: 9,
      level: 1,
      position: 1,
      status: "active",
    }).id;

    db.prepare(
      `UPDATE locations SET location_role = 'picking', max_units = 200 WHERE id = ?`,
    ).run(pickId);
    db.prepare(
      `UPDATE locations SET location_role = 'storage', max_units = 5000 WHERE id = ?`,
    ).run(reserveId);
    db.prepare(
      `UPDATE locations SET location_role = 'storage', max_units = 5000 WHERE id = ?`,
    ).run(bulkId);
    db.prepare(
      `UPDATE locations SET location_role = 'receiving', max_units = 5000 WHERE id = ?`,
    ).run(stagingId);

    svc.policies.savePolicy({
      warehouseId,
      name: "Default",
      defaultMinimum: 20,
      defaultMaximum: 100,
      defaultSafetyStock: 10,
      agingStrategy: "FIFO",
      fullCaseFirst: true,
      topN: 3,
    });
    svc.policies.saveProfile({
      warehouseId,
      productId,
      locationId: pickId,
      isPrimary: true,
      minimumQuantity: 20,
      maximumQuantity: 100,
      safetyStockQuantity: 10,
      targetQuantity: 80,
      caseQuantity: 10,
    });
  });

  it("scope: no ERP/Carrier/Packing and Stage 20.7 not started", () => {
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%erp_shipment%'`).get()).toBeUndefined();
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%carrier%'`).get()).toBeUndefined();
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%packing%'`).get()).toBeUndefined();
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%ops_dashboard%'`).get()).toBeUndefined();
  });

  it("permissions: operator cannot manage policy or commit", () => {
    expect(() =>
      assertReplenishmentPermission("replenishment.policy-manage", {
        role: "operator",
      }),
    ).toThrow(ValidationError);
    expect(() =>
      assertReplenishmentPermission("replenishment.commit", { role: "operator" }),
    ).toThrow(ValidationError);
    assertReplenishmentPermission("replenishment.execute", { role: "operator" });
  });

  it("MIN_MAX trigger computes need and scores TopN candidates excluding picking/receiving", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200, "B1");
    seedStock(bulkId, 100, "B2");
    seedStock(stagingId, 50, "B3");

    const preview = svc.planning.preview({
      warehouseId,
      triggerType: "MIN_MAX",
      createdBy: "test",
    });
    expect(preview.suggestions.length).toBeGreaterThan(0);
    const sug = preview.suggestions[0]!;
    expect(Number(sug.suggested_quantity)).toBeGreaterThan(0);
    expect(Number(sug.on_hand_picking)).toBe(5);
    const candidates = sug.candidates as Array<Record<string, unknown>>;
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.length).toBeLessThanOrEqual(3);
    expect(
      candidates.every((c) => Number(c.source_location_id) !== pickId),
    ).toBe(true);
    expect(
      candidates.every((c) => Number(c.source_location_id) !== stagingId),
    ).toBe(true);
  });

  it("Preview does not change inventory; Commit creates holds but does not transfer", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);

    const before = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations WHERE product_id = ?`)
        .get(productId) as { q: number }
    ).q;

    const preview = svc.planning.preview({
      warehouseId,
      triggerType: "MIN_MAX",
      clientEventId: "prev-1",
    });
    const mid = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations WHERE product_id = ?`)
        .get(productId) as { q: number }
    ).q;
    expect(mid).toBe(before);

    const commit = svc.planning.commit({
      warehouseId,
      runId: preview.runId,
      clientEventId: "commit-1",
      createdBy: "sup",
    });
    expect(commit.taskIds.length).toBe(1);
    const afterCommit = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations WHERE product_id = ?`)
        .get(productId) as { q: number }
    ).q;
    expect(afterCommit).toBe(before);

    const holds = db
      .prepare(
        `SELECT * FROM replenishment_allocations WHERE task_id = ? AND status = 'active'`,
      )
      .all(commit.taskIds[0]) as Array<Record<string, unknown>>;
    expect(holds.length).toBeGreaterThan(0);
    const caps = db
      .prepare(
        `SELECT * FROM replenishment_capacity_reservations WHERE task_id = ? AND released_at IS NULL`,
      )
      .all(commit.taskIds[0]) as Array<Record<string, unknown>>;
    expect(caps.length).toBe(1);
  });

  it("Execute transfers via InventoryService and conserves warehouse total", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);

    const preview = svc.planning.preview({ warehouseId, triggerType: "MIN_MAX" });
    const commit = svc.planning.commit({
      warehouseId,
      runId: preview.runId,
      clientEventId: "ex-commit",
    });
    const taskId = commit.taskIds[0]!;
    const detail = svc.tasks.getTaskDetail(taskId);
    const hold = detail.allocations[0]!;
    const totalBefore = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations WHERE product_id = ?`)
        .get(productId) as { q: number }
    ).q;

    svc.tasks.start(taskId, "op1");
    const qty = Math.min(20, Number(hold.remaining_held_quantity));
    const result = svc.execution.execute({
      taskId,
      sourceLocationId: Number(hold.source_location_id),
      quantity: qty,
      deviceId: "dev-1",
      clientEventId: "exec-1",
      operatorId: "op1",
    });
    expect(result.duplicate).toBe(false);

    const totalAfter = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations WHERE product_id = ?`)
        .get(productId) as { q: number }
    ).q;
    expect(totalAfter).toBe(totalBefore);

    const txs = inventory.listTransactionsBySource("transfer_order", String(detail.task.task_no));
    expect(txs.some((t) => t.transaction_type === "transfer_out")).toBe(true);
    expect(txs.some((t) => t.transaction_type === "transfer_in")).toBe(true);

    // Idempotent replay
    const replay = svc.execution.execute({
      taskId,
      sourceLocationId: Number(hold.source_location_id),
      quantity: qty,
      deviceId: "dev-1",
      clientEventId: "exec-1",
      operatorId: "op1",
    });
    expect(replay.duplicate).toBe(true);
    const totalReplay = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations WHERE product_id = ?`)
        .get(productId) as { q: number }
    ).q;
    expect(totalReplay).toBe(totalAfter);
  });

  it("partial replenishment updates remaining and allows cancel to release holds", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);
    const preview = svc.planning.preview({ warehouseId, triggerType: "MIN_MAX" });
    const commit = svc.planning.commit({
      warehouseId,
      runId: preview.runId,
      clientEventId: "partial-c",
    });
    const taskId = commit.taskIds[0]!;
    const hold = svc.tasks.getTaskDetail(taskId).allocations[0]!;
    svc.execution.execute({
      taskId,
      sourceLocationId: Number(hold.source_location_id),
      quantity: 10,
      deviceId: "d",
      clientEventId: "p1",
    });
    const mid = svc.tasks.getTask(taskId);
    expect(String(mid.status)).toBe("partially_completed");
    expect(Number(mid.completed_quantity)).toBe(10);

    svc.tasks.cancel(taskId, "stop", "sup");
    const cancelled = svc.tasks.getTask(taskId);
    expect(String(cancelled.status)).toBe("cancelled");
    const openHolds = db
      .prepare(
        `SELECT remaining_held_quantity FROM replenishment_allocations
         WHERE task_id = ? AND status IN ('active','partially_released')`,
      )
      .all(taskId) as Array<{ remaining_held_quantity: number }>;
    expect(openHolds.every((h) => h.remaining_held_quantity === 0)).toBe(true);
    // completed move kept
    expect(Number(cancelled.completed_quantity)).toBe(10);
  });

  it("excludes order reservations from source availability", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 100);
    const rel = db
      .prepare(
        `SELECT id FROM product_locations WHERE product_id = ? AND location_id = ?`,
      )
      .get(productId, reserveId) as { id: number };
    insertActiveReservation(rel.id, 80);

    const avail = svc.demand.sourceAvailable(rel.id, 100);
    expect(avail).toBe(20);

    const preview = svc.planning.preview({ warehouseId, triggerType: "MIN_MAX" });
    const sug = preview.suggestions[0]!;
    const candidates = sug.candidates as Array<Record<string, unknown>>;
    const reserveCand = candidates.find(
      (c) => Number(c.source_location_id) === reserveId,
    );
    if (reserveCand) {
      expect(Number(reserveCand.available_quantity)).toBeLessThanOrEqual(20);
    }
  });

  it("two tasks cannot overfill target maximum via capacity leases", () => {
    seedStock(pickId, 1);
    seedStock(reserveId, 500);
    db.prepare(`UPDATE locations SET max_units = 50 WHERE id = ?`).run(pickId);
    svc.policies.saveProfile({
      warehouseId,
      productId,
      locationId: pickId,
      isPrimary: true,
      minimumQuantity: 10,
      maximumQuantity: 50,
      safetyStockQuantity: 5,
      targetQuantity: 50,
    });

    const p1 = svc.planning.preview({
      warehouseId,
      triggerType: "MIN_MAX",
      clientEventId: "cap-p1",
    });
    const c1 = svc.planning.commit({
      warehouseId,
      runId: p1.runId,
      clientEventId: "cap-c1",
    });
    expect(c1.taskIds.length).toBe(1);

    const reserved = db
      .prepare(
        `SELECT COALESCE(SUM(reserved_units),0) AS u
         FROM replenishment_capacity_reservations
         WHERE location_id = ? AND released_at IS NULL`,
      )
      .get(pickId) as { u: number };
    expect(Number(reserved.u)).toBeGreaterThan(0);

    // Active task + capacity lease: further commit for same face is blocked/duplicated
    const p2 = svc.planning.preview({
      warehouseId,
      triggerType: "MIN_MAX",
      clientEventId: "cap-p2",
    });
    expect(p2.suggestions.length).toBe(0);
  });

  it("FEFO prefers earlier expiry layers", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 40, "OLD", {
      receivedAt: "2024-01-01T00:00:00.000Z",
      expiryDate: "2026-09-01",
    });
    seedStock(reserveId, 40, "NEW", {
      receivedAt: "2025-01-01T00:00:00.000Z",
      expiryDate: "2026-08-01",
    });
    svc.policies.savePolicy({
      warehouseId,
      agingStrategy: "FEFO",
      topN: 3,
      weightFifoFefo: 100,
      weightDistance: 0,
      weightSameBatch: 0,
      weightFullCase: 0,
      weightSourceEmpty: 0,
      weightFewSources: 0,
      weightCongestion: 0,
      weightCapacityFit: 0,
    });
    const candidates = svc.planning.scoreSourceCandidates({
      warehouseId,
      productId,
      targetLocationId: pickId,
      need: 20,
      policy: svc.policies.getActivePolicy(warehouseId),
    });
    expect(candidates[0]?.batchNo).toBe("NEW");
  });

  it("commit idempotent by client_event_id", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);
    const preview = svc.planning.preview({ warehouseId, triggerType: "MIN_MAX" });
    const a = svc.planning.commit({
      warehouseId,
      runId: preview.runId,
      clientEventId: "idem-1",
    });
    const b = svc.planning.commit({
      warehouseId,
      runId: preview.runId,
      clientEventId: "idem-1",
    });
    expect(b.duplicate).toBe(true);
    expect(b.runId).toBe(a.runId);
    expect(b.taskIds).toEqual(a.taskIds);
  });

  it("replay execute 100 times does not duplicate transfers", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);
    const preview = svc.planning.preview({ warehouseId, triggerType: "MIN_MAX" });
    const commit = svc.planning.commit({
      warehouseId,
      runId: preview.runId,
      clientEventId: "r100-c",
    });
    const taskId = commit.taskIds[0]!;
    const hold = svc.tasks.getTaskDetail(taskId).allocations[0]!;
    const beforeTx = (
      db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as {
        c: number;
      }
    ).c;
    for (let i = 0; i < 100; i++) {
      svc.execution.execute({
        taskId,
        sourceLocationId: Number(hold.source_location_id),
        quantity: 5,
        deviceId: "dev-r",
        clientEventId: "same-event-100",
      });
    }
    const afterTx = (
      db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as {
        c: number;
      }
    ).c;
    expect(afterTx - beforeTx).toBe(2); // one out + one in
  });

  it("legacy bypass is rejected and audited", () => {
    expect(() =>
      assertNotReplenishmentLegacyBypass("top_up_quantity", db, {
        warehouseId,
        productId,
        locationId: pickId,
      }),
    ).toThrow(/replenishment_legacy_bypass_attempt/);
    const anomaly = db
      .prepare(
        `SELECT anomaly_type FROM audit_anomalies WHERE anomaly_type = 'replenishment_legacy_bypass_attempt' LIMIT 1`,
      )
      .get() as { anomaly_type: string } | undefined;
    expect(anomaly?.anomaly_type).toBe("replenishment_legacy_bypass_attempt");
  });

  it("wave shortage check respects strategy without moving stock", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);
    const before = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`)
        .get() as { q: number }
    ).q;
    const check = svc.planning.waveShortageCheck({ warehouseId, waveId: 1 });
    expect(check.strategy).toBeTruthy();
    const after = (
      db
        .prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`)
        .get() as { q: number }
    ).q;
    expect(after).toBe(before);
  });

  it("compare direct pick vs replenish does not force picking-face-only", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);
    const profile = svc.policies.listProfiles(warehouseId)[0]!;
    const cmp = svc.planning.compareDirectPickVsReplenish({
      warehouseId,
      productId,
      profileId: profile.id,
    });
    expect(cmp.allowReserveDirectPick).toBe(true);
    expect((cmp.directReservePickOption as { allowed: boolean }).allowed).toBe(
      true,
    );
  });

  it("dashboard and metrics compute", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);
    const dash = svc.metrics.dashboard(warehouseId);
    expect(Number(dash.belowMinimumPickingFaces)).toBeGreaterThanOrEqual(1);
    const metrics = svc.metrics.computeMetrics(warehouseId);
    expect(metrics.replenishment_task_count).toBeDefined();
  });

  it("does not consume reservations or change shipped_quantity", () => {
    seedStock(pickId, 5);
    seedStock(reserveId, 200);
    const rel = db
      .prepare(
        `SELECT id FROM product_locations WHERE product_id = ? AND location_id = ?`,
      )
      .get(productId, reserveId) as { id: number };
    insertActiveReservation(rel.id, 10);

    const preview = svc.planning.preview({ warehouseId, triggerType: "MIN_MAX" });
    const commit = svc.planning.commit({
      warehouseId,
      runId: preview.runId,
      clientEventId: "res-c",
    });
    const taskId = commit.taskIds[0]!;
    const hold = svc.tasks.getTaskDetail(taskId).allocations[0]!;
    svc.execution.execute({
      taskId,
      sourceLocationId: Number(hold.source_location_id),
      quantity: 5,
      deviceId: "d",
      clientEventId: "res-e",
    });

    const res = db
      .prepare(
        `SELECT status, active_quantity FROM inventory_reservations WHERE inventory_relation_id = ?`,
      )
      .get(rel.id) as { status: string; active_quantity: number };
    expect(res.status).toBe("active");
    expect(Number(res.active_quantity)).toBe(10);
  });
});
