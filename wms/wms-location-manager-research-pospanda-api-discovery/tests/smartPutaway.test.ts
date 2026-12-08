import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import { AbcAnalysisService } from "../src/services/abc/index.js";
import {
  assertPutawayPermission,
  PutawayExecutionService,
  PutawayRecommendationService,
  PutawayTaskService,
  assertNotPutawayLegacyBypass,
} from "../src/services/putaway/index.js";

describe("Smart Putaway (Stage 20.2)", () => {
  let db: SqliteDatabase;
  let inventory: InventoryService;
  let tasks: PutawayTaskService;
  let recommend: PutawayRecommendationService;
  let execute: PutawayExecutionService;
  let warehouseId: number;
  let productId: number;
  let stagingId: number;
  let pickA: number;
  let storageC: number;
  let blockedId: number;
  let quarantineId: number;
  let relationId: number;

  function setLocCapacity(
    id: number,
    opts: {
      maxUnits?: number;
      maxWeightG?: number;
      maxVolumeCm3?: number;
      maxLengthMm?: number;
      role?: string;
      level?: number;
    },
  ) {
    db.prepare(
      `UPDATE locations SET
         max_units = COALESCE(?, max_units),
         max_weight_g = COALESCE(?, max_weight_g),
         max_volume_cm3 = COALESCE(?, max_volume_cm3),
         max_length_mm = COALESCE(?, max_length_mm),
         location_role = COALESCE(?, location_role),
         level = COALESCE(?, level)
       WHERE id = ?`,
    ).run(
      opts.maxUnits ?? null,
      opts.maxWeightG ?? null,
      opts.maxVolumeCm3 ?? null,
      opts.maxLengthMm ?? null,
      opts.role ?? null,
      opts.level ?? null,
      id,
    );
  }

  function setProductDims(opts: {
    weightG?: number | null;
    volumeCm3?: number | null;
    lengthMm?: number | null;
    widthMm?: number | null;
    heightMm?: number | null;
    isHeavy?: boolean;
  }) {
    db.prepare(
      `UPDATE products SET
         weight_g = ?, volume_cm3 = ?, length_mm = ?, width_mm = ?, height_mm = ?,
         is_heavy = ?
       WHERE id = ?`,
    ).run(
      opts.weightG ?? null,
      opts.volumeCm3 ?? null,
      opts.lengthMm ?? null,
      opts.widthMm ?? null,
      opts.heightMm ?? null,
      opts.isHeavy ? 1 : 0,
      productId,
    );
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    inventory = new InventoryService(db);
    tasks = new PutawayTaskService(db);
    recommend = new PutawayRecommendationService(db);
    execute = new PutawayExecutionService(db);

    warehouseId = new WarehouseRepository(db).create({ code: "WH-PUT", name: "Putaway WH" }).id;
    productId = new ProductRepository(db).create({
      reference: "SKU-PUT",
      name: "Putaway Item",
      barcode: "BPUT",
    }).id;
    const locs = new LocationRepository(db);
    stagingId = locs.create({
      warehouse_id: warehouseId,
      aisle: "R",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    pickA = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    storageC = locs.create({
      warehouse_id: warehouseId,
      aisle: "Z",
      zone: 9,
      level: 3,
      position: 10,
      status: "active",
    }).id;
    blockedId = locs.create({
      warehouse_id: warehouseId,
      aisle: "X",
      zone: 1,
      level: 1,
      position: 2,
      status: "active",
    }).id;
    quarantineId = locs.create({
      warehouse_id: warehouseId,
      aisle: "Q",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;

    setLocCapacity(stagingId, { role: "receiving", maxUnits: 10000 });
    setLocCapacity(pickA, { role: "picking", maxUnits: 100, maxWeightG: 50000, maxVolumeCm3: 1e6 });
    setLocCapacity(storageC, {
      role: "storage",
      maxUnits: 500,
      maxWeightG: 200000,
      maxVolumeCm3: 5e6,
      level: 3,
    });
    setLocCapacity(blockedId, { role: "blocked", maxUnits: 100 });
    setLocCapacity(quarantineId, { role: "quarantine", maxUnits: 100 });
    setProductDims({ weightG: 100, volumeCm3: 200, lengthMm: 100, widthMm: 50, heightMm: 40 });

    const pl = inventory.increaseInventory({
      productId,
      locationId: stagingId,
      batchNo: "BATCH-1",
      quantity: 100,
      sourceType: "inbound",
      sourceRef: "IN-PUT-1",
      receivedAt: "2026-06-01T10:00:00.000Z",
      expiryDate: "2027-01-01",
    });
    relationId = pl.productLocation.id;
  });

  function createTask(qty = 40, batch = "BATCH-1") {
    return tasks.createTask({
      warehouseId,
      sourceType: "receiving",
      sourceId: "IN-PUT-1",
      inventoryRelationId: relationId,
      productId,
      batchNo: batch,
      expiryDate: "2027-01-01",
      quantityToPutaway: qty,
      currentLocationId: stagingId,
      createdBy: "tester",
    });
  }

  it("scope: no ERP/Carrier/Packing; does not mutate Allocation/Picking tables on recommend", () => {
    const task = createTask();
    const beforeAlloc = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocation_runs`).get() as { c: number }).c,
    );
    const beforePick = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM picking_tasks`).get() as { c: number }).c,
    );
    const beforeQty = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q,
    );
    recommend.recommendPreview({ taskId: task.id });
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocation_runs`).get() as { c: number }).c),
    ).toBe(beforeAlloc);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM picking_tasks`).get() as { c: number }).c),
    ).toBe(beforePick);
    expect(
      Number((db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q),
    ).toBe(beforeQty);
  });

  it("hard filters blocked/quarantine and capacity/weight/volume/dimension", () => {
    const task = createTask(10);
    const run = recommend.recommendPreview({ taskId: task.id });
    const ids = (run.candidates ?? []).map((c) => c.locationId);
    expect(ids).not.toContain(blockedId);
    expect(ids).not.toContain(quarantineId);
    expect(ids).not.toContain(stagingId);

    setLocCapacity(pickA, { maxUnits: 5 });
    const run2 = recommend.recommendPreview({ taskId: task.id, quantity: 10 });
    expect((run2.candidates ?? []).map((c) => c.locationId)).not.toContain(pickA);

    setLocCapacity(pickA, { maxUnits: 100, maxWeightG: 50 });
    setProductDims({ weightG: 100, volumeCm3: 200 });
    const run3 = recommend.recommendPreview({ taskId: createTask(2).id, quantity: 2 });
    expect((run3.candidates ?? []).map((c) => c.locationId)).not.toContain(pickA);

    setLocCapacity(storageC, { maxVolumeCm3: 100 });
    setProductDims({ weightG: 1, volumeCm3: 200 });
    const run4 = recommend.recommendPreview({ taskId: createTask(2).id, quantity: 2 });
    expect((run4.candidates ?? []).map((c) => c.locationId)).not.toContain(storageC);

    setLocCapacity(pickA, { maxUnits: 100, maxWeightG: 50000, maxVolumeCm3: 1e6, maxLengthMm: 50 });
    setProductDims({ weightG: 1, volumeCm3: 1, lengthMm: 100, widthMm: 10, heightMm: 10 });
    const run5 = recommend.recommendPreview({ taskId: createTask(1).id, quantity: 1 });
    expect((run5.candidates ?? []).map((c) => c.locationId)).not.toContain(pickA);
  });

  it("unknown weight is not treated as zero; BLOCK_IF_UNKNOWN fails", () => {
    setProductDims({ weightG: null, volumeCm3: 10 });
    tasks.savePolicy({
      warehouseId,
      unknownWeightStrategy: "BLOCK_IF_UNKNOWN",
      unknownDimensionStrategy: "ALLOW_WITH_WARNING",
    });
    const task = createTask(5);
    const run = recommend.recommendPreview({ taskId: task.id });
    expect(run.status).toBe("failed");
    expect(run.warnings?.some((w) => w.includes("putaway_data_incomplete"))).toBe(true);
  });

  it("ALLOW_WITH_WARNING keeps unknown weight as warning not zero consumption", () => {
    setProductDims({ weightG: null, volumeCm3: 10 });
    tasks.savePolicy({ warehouseId, unknownWeightStrategy: "ALLOW_WITH_WARNING" });
    setLocCapacity(pickA, { maxWeightG: 1, maxUnits: 100 });
    const task = createTask(5);
    const run = recommend.recommendPreview({ taskId: task.id });
    // pickA has tiny max weight but unknown weight — still may pass weight check when null
    expect(run.candidateCount).toBeGreaterThan(0);
    const top = run.candidates?.[0];
    expect(top?.warnings.some((w) => w.includes("unknown") || w.includes("weight"))).toBe(true);
  });

  it("ABC A prefers picking; C prefers higher storage — reuses formal ABC", () => {
    const abc = new AbcAnalysisService(db);
    const policy = abc.ensureDefaultPolicy(warehouseId);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO abc_calculation_runs (
         run_no, warehouse_id, policy_id, mode, status, period_start, period_end,
         classification_method, a_threshold_percent, b_threshold_percent,
         product_count, classified_count, unclassified_count, warning_count,
         data_quality, average_inventory_method, classification_version,
         created_at, updated_at
       ) VALUES ('RUN-T', ?, ?, 'commit', 'completed', '2026-01-01', '2026-07-01',
         'OUTBOUND_QUANTITY', 80, 95, 1, 1, 0, 0, 'HIGH', 'opening_closing_estimated', 1, ?, ?)`,
    ).run(warehouseId, policy.id, now, now);
    const runId = Number(
      (db.prepare(`SELECT id FROM abc_calculation_runs ORDER BY id DESC LIMIT 1`).get() as { id: number })
        .id,
    );
    db.prepare(
      `INSERT INTO abc_classification_results (
         run_id, warehouse_id, product_id, classification_version,
         abc_class, xyz_class, abc_xyz, lifecycle_flag, data_quality,
         valid_from, calculated_at, is_current, created_at
       ) VALUES (?, ?, ?, 1, 'A', 'X', 'A-X', 'active', 'HIGH', ?, ?, 1, ?)`,
    ).run(runId, warehouseId, productId, now, now, now);

    const task = createTask(5);
    const run = recommend.recommendPreview({ taskId: task.id });
    expect(run.candidates?.[0]?.locationRole).toBe("picking");

    db.prepare(
      `UPDATE abc_classification_results SET abc_class = 'C', abc_xyz = 'C-X' WHERE product_id = ?`,
    ).run(productId);
    const task2 = createTask(5);
    const runC = recommend.recommendPreview({ taskId: task2.id });
    expect(runC.candidates?.[0]?.locationId).toBe(storageC);
  });

  it("same product / same batch scoring and Top N explainable", () => {
    inventory.increaseInventory({
      productId,
      locationId: pickA,
      batchNo: "BATCH-1",
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-EXIST",
    });
    const task = createTask(5);
    const run = recommend.recommendPreview({ taskId: task.id, topN: 5 });
    expect((run.candidates ?? []).length).toBeGreaterThanOrEqual(1);
    expect((run.candidates ?? []).length).toBeLessThanOrEqual(5);
    const top = run.candidates![0]!;
    expect(top.locationId).toBe(pickA);
    expect(top.scoreBreakdown).toBeTruthy();
    expect(top.positiveReasons).toContain("existing_home_same_batch");
    expect(top.positiveReasons).toContain("same_product_present");
  });

  it("new SKU (no storage home) uses smart ranking, not an existing-home pin", () => {
    const task = createTask(5);
    const run = recommend.recommendPreview({ taskId: task.id });
    const reasons = (run.candidates ?? []).flatMap((c) => c.positiveReasons);
    expect(reasons).not.toContain("existing_home_location");
    expect(reasons).not.toContain("existing_home_same_batch");
    expect(run.warnings ?? []).not.toContain("existing_home_unavailable");
  });

  it("old SKU prefers existing storage home over ABC picking", () => {
    const abc = new AbcAnalysisService(db);
    const policy = abc.ensureDefaultPolicy(warehouseId);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO abc_calculation_runs (
         run_no, warehouse_id, policy_id, mode, status, period_start, period_end,
         classification_method, a_threshold_percent, b_threshold_percent,
         product_count, classified_count, unclassified_count, warning_count,
         data_quality, average_inventory_method, classification_version,
         created_at, updated_at
       ) VALUES ('RUN-HOME', ?, ?, 'commit', 'completed', '2026-01-01', '2026-07-01',
         'OUTBOUND_QUANTITY', 80, 95, 1, 1, 0, 0, 'HIGH', 'opening_closing_estimated', 1, ?, ?)`,
    ).run(warehouseId, policy.id, now, now);
    const runId = Number(
      (db.prepare(`SELECT id FROM abc_calculation_runs ORDER BY id DESC LIMIT 1`).get() as { id: number })
        .id,
    );
    db.prepare(
      `INSERT INTO abc_classification_results (
         run_id, warehouse_id, product_id, classification_version,
         abc_class, xyz_class, abc_xyz, lifecycle_flag, data_quality,
         valid_from, calculated_at, is_current, created_at
       ) VALUES (?, ?, ?, 1, 'A', 'X', 'A-X', 'active', 'HIGH', ?, ?, 1, ?)`,
    ).run(runId, warehouseId, productId, now, now, now);

    inventory.increaseInventory({
      productId,
      locationId: storageC,
      batchNo: "BATCH-1",
      quantity: 8,
      sourceType: "inbound",
      sourceRef: "IN-HOME",
    });
    const task = createTask(5);
    const run = recommend.recommendPreview({ taskId: task.id });
    expect(run.candidates?.[0]?.locationId).toBe(storageC);
    expect(run.candidates?.[0]?.positiveReasons).toContain("existing_home_same_batch");
  });

  it("falls back to smart ranking when existing home cannot fit", () => {
    inventory.increaseInventory({
      productId,
      locationId: pickA,
      batchNo: "BATCH-1",
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-FULL",
    });
    setLocCapacity(pickA, { maxUnits: 6 });
    const task = createTask(10);
    const run = recommend.recommendPreview({ taskId: task.id, quantity: 10 });
    expect((run.candidates ?? []).map((c) => c.locationId)).not.toContain(pickA);
    expect(run.warnings).toContain("existing_home_unavailable");
    expect(run.candidates?.[0]?.locationId).toBe(storageC);
  });

  it("preview is idempotent and binds snapshot; expired/conflict rejected", () => {
    const task = createTask(5);
    const a = recommend.recommendPreview({ taskId: task.id });
    const b = recommend.recommendPreview({ taskId: task.id });
    expect(a.id).toBe(b.id);
    expect(a.inputHash).toBe(b.inputHash);

    db.prepare(`UPDATE putaway_recommendation_runs SET expires_at = ? WHERE id = ?`).run(
      "2020-01-01T00:00:00.000Z",
      a.id,
    );
    expect(() => recommend.assertRunExecutable(a.id, task)).toThrow(/putaway_recommendation_expired/);

    const c = recommend.recommendPreview({ taskId: task.id });
    inventory.increaseInventory({
      productId,
      locationId: stagingId,
      batchNo: "BATCH-1",
      quantity: 1,
      sourceType: "inbound",
      sourceRef: "IN-CHG",
    });
    expect(() => recommend.assertRunExecutable(c.id, tasks.getTask(task.id))).not.toThrow();

    db.prepare(`UPDATE locations SET max_units = 1 WHERE id = ?`).run(pickA);
    expect(() => recommend.assertRunExecutable(c.id, tasks.getTask(task.id))).toThrow(
      /putaway_snapshot_conflict/,
    );
  });

  it("batch execute can confirm later tasks after an earlier putaway moved stock", async () => {
    setLocCapacity(pickA, { maxUnits: 100 });
    setLocCapacity(storageC, { maxUnits: 100 });
    const t1 = createTask(5);
    const t2 = createTask(5);
    const { runs } = await recommend.batchRecommendPreview({
      warehouseId,
      taskIds: [t1.id, t2.id],
    });
    expect(runs).toHaveLength(2);
    const loc1 = runs[0]!.recommendedLocationId;
    const loc2 = runs[1]!.recommendedLocationId;
    expect(loc1).toBeTruthy();
    expect(loc2).toBeTruthy();
    expect(loc1).not.toBe(loc2);

    execute.execute({
      taskId: t1.id,
      targetLocationId: loc1!,
      quantity: 5,
      recommendationRunId: runs[0]!.id,
      deviceId: "d-batch-1",
      clientEventId: "batch-exec-1",
    });
    execute.execute({
      taskId: t2.id,
      targetLocationId: loc2!,
      quantity: 5,
      recommendationRunId: runs[1]!.id,
      deviceId: "d-batch-2",
      clientEventId: "batch-exec-2",
    });
    expect(tasks.getTask(t1.id).status).toBe("completed");
    expect(tasks.getTask(t2.id).status).toBe("completed");
  });

  it("batch recommend simulates capacity so two tasks do not overbook same location", async () => {
    setLocCapacity(pickA, { maxUnits: 30 });
    setLocCapacity(storageC, { maxUnits: 30 });
    // only two storage candidates with small capacity
    const t1 = createTask(25);
    const t2 = createTask(25);
    const { runs } = await recommend.batchRecommendPreview({
      warehouseId,
      taskIds: [t1.id, t2.id],
    });
    expect(runs).toHaveLength(2);
    const loc1 = runs[0]!.recommendedLocationId;
    const loc2 = runs[1]!.recommendedLocationId;
    // With 30 max each and 25 qty, they should not share the same location
    if (loc1 != null && loc2 != null) {
      expect(loc1 === loc2).toBe(false);
    }
  });

  it("batch recommend fills empty locations in walk order and keeps similar SKUs nearby", async () => {
    const products = new ProductRepository(db);
    const locs = new LocationRepository(db);
    const a2 = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
    }).id;
    const a3 = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 3,
    }).id;
    setLocCapacity(pickA, { maxUnits: 1000 });
    setLocCapacity(a2, { role: "storage", maxUnits: 1000 });
    setLocCapacity(a3, { role: "storage", maxUnits: 1000 });
    setLocCapacity(storageC, { maxUnits: 1000 });

    const taskIds: number[] = [];
    for (const ref of ["901096", "901094", "901095"]) {
      const pid = products.create({ reference: ref, name: ref }).id;
      const pl = inventory.increaseInventory({
        productId: pid,
        locationId: stagingId,
        quantity: 10,
        sourceType: "inbound",
        sourceRef: `IN-${ref}`,
      });
      taskIds.push(
        tasks.createTask({
          warehouseId,
          sourceType: "receiving",
          sourceId: `IN-${ref}`,
          inventoryRelationId: pl.productLocation.id,
          productId: pid,
          quantityToPutaway: 10,
          currentLocationId: stagingId,
          createdBy: "tester",
        }).id,
      );
    }

    const { runs } = await recommend.batchRecommendPreview({
      warehouseId,
      taskIds,
    });
    expect(runs).toHaveLength(3);
    const ordered = [...runs].sort((a, b) => {
      const ra = tasks.getTask(Number(a.taskId)).productReference ?? "";
      const rb = tasks.getTask(Number(b.taskId)).productReference ?? "";
      return ra.localeCompare(rb, undefined, { numeric: true });
    });
    expect(ordered.map((r) => r.candidates?.[0]?.locationCode)).toEqual([
      "A-01-01-01",
      "A-01-01-02",
      "A-01-01-03",
    ]);
    expect(ordered[0]?.candidates?.[0]?.positiveReasons).toContain("empty_slot_in_sequence");
    expect(ordered[1]?.candidates?.[0]?.positiveReasons).toContain("nearby_similar_sku");
    expect(ordered[2]?.candidates?.[0]?.positiveReasons).toContain("nearby_similar_sku");
  });

  it("reports batch recommend progress for each task", async () => {
    const t1 = createTask(5);
    const t2 = createTask(5);
    const ticks: Array<[number, number]> = [];
    await recommend.batchRecommendPreview({
      warehouseId,
      taskIds: [t1.id, t2.id],
      onProgress: (done, total) => ticks.push([done, total]),
    });
    expect(ticks[0]).toEqual([0, 2]);
    expect(ticks.at(-1)).toEqual([2, 2]);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
  });

  it("execute via InventoryService.transfer; partial putaway; inventory conserved", () => {
    const task = createTask(50);
    const run = recommend.recommendPreview({ taskId: task.id });
    const target = run.recommendedLocationId!;
    const before = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q,
    );
    const beforeRes = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c,
    );

    const r1 = execute.execute({
      taskId: task.id,
      targetLocationId: target,
      quantity: 30,
      recommendationRunId: run.id,
      deviceId: "dev-1",
      clientEventId: "evt-1",
      operatorId: "op1",
    });
    expect(r1.duplicate).toBe(false);
    expect(r1.task.status).toBe("partially_completed");
    expect(r1.task.quantityPutaway).toBe(30);
    expect(r1.transfer?.outTxId).toBeTruthy();

    const r2 = execute.execute({
      taskId: task.id,
      targetLocationId: target,
      quantity: 20,
      recommendationRunId: recommend.recommendPreview({ taskId: task.id }).id,
      deviceId: "dev-1",
      clientEventId: "evt-2",
      operatorId: "op1",
    });
    expect(r2.task.status).toBe("completed");
    expect(r2.task.quantityPutaway).toBe(50);

    const after = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q,
    );
    expect(after).toBe(before);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c),
    ).toBe(beforeRes);
  });

  it("idempotent client event replay 100 times does not double move", () => {
    const task = createTask(10);
    const run = recommend.recommendPreview({ taskId: task.id });
    const target = run.recommendedLocationId!;
    const before = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations WHERE location_id = ?`).get(
        target,
      ) as { q: number }).q,
    );
    for (let i = 0; i < 100; i++) {
      const r = execute.execute({
        taskId: task.id,
        targetLocationId: target,
        quantity: 10,
        recommendationRunId: run.id,
        deviceId: "dev-idem",
        clientEventId: "same-event",
        operatorId: "op",
      });
      if (i === 0) expect(r.duplicate).toBe(false);
      else expect(r.duplicate).toBe(true);
    }
    const after = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations WHERE location_id = ?`).get(
        target,
      ) as { q: number }).q,
    );
    expect(after - before).toBe(10);
    expect(tasks.getTask(task.id).quantityPutaway).toBe(10);
  });

  it("override second candidate requires reason; non-candidate re-hard-checks", () => {
    const task = createTask(5);
    const run = recommend.recommendPreview({ taskId: task.id });
    expect((run.candidates ?? []).length).toBeGreaterThanOrEqual(2);
    const second = run.candidates?.at(1);
    expect(second).toBeTruthy();
    if (!second) throw new Error("missing second candidate");

    expect(() =>
      execute.execute({
        taskId: task.id,
        targetLocationId: second.locationId,
        quantity: 5,
        recommendationRunId: run.id,
        deviceId: "d",
        clientEventId: "ov1",
      }),
    ).toThrow(/putaway_override_reason_required/);

    const ok = execute.execute({
      taskId: task.id,
      targetLocationId: second.locationId,
      quantity: 5,
      recommendationRunId: run.id,
      overrideReasonCode: "operator_efficiency",
      deviceId: "d",
      clientEventId: "ov2",
    });
    expect(ok.task.quantityPutaway).toBe(5);

    const task2 = createTask(5);
    const run2 = recommend.recommendPreview({ taskId: task2.id });
    expect(() =>
      execute.execute({
        taskId: task2.id,
        targetLocationId: blockedId,
        quantity: 1,
        recommendationRunId: run2.id,
        overrideReasonCode: "supervisor_instruction",
        deviceId: "d",
        clientEventId: "ov3",
      }),
    ).toThrow(/putaway_location_blocked/);
  });

  it("scan mismatches do not move stock; concurrent capacity competition safe", () => {
    const task = createTask(10);
    expect(() =>
      execute.recordScanEvent({
        taskId: task.id,
        eventType: "scan_source",
        deviceId: "d",
        clientEventId: "s1",
        payload: { locationId: pickA },
      }),
    ).toThrow(/putaway_source_mismatch/);

    setLocCapacity(pickA, { maxUnits: 10 });
    setLocCapacity(storageC, { maxUnits: 5 });
    // Make pickA the only big enough candidate by filling storage via hard filter
    const t1 = createTask(8);
    const t2 = createTask(8);
    const r1 = recommend.recommendPreview({ taskId: t1.id });
    const r2 = recommend.recommendPreview({ taskId: t2.id });
    // Both may recommend pickA (preview doesn't lease). Execute first succeeds, second fails capacity.
    const target = r1.recommendedLocationId!;
    execute.execute({
      taskId: t1.id,
      targetLocationId: target,
      quantity: 8,
      recommendationRunId: r1.id,
      deviceId: "d1",
      clientEventId: "c1",
    });
    expect(() =>
      execute.execute({
        taskId: t2.id,
        targetLocationId: target,
        quantity: 8,
        recommendationRunId: r2.id,
        overrideReasonCode: "operator_efficiency",
        deviceId: "d2",
        clientEventId: "c2",
      }),
    ).toThrow(/putaway_capacity_insufficient|putaway_snapshot_conflict|putaway_recommendation_expired/);
  });

  it("legacy bypass rejected with audit anomaly", () => {
    expect(() =>
      assertNotPutawayLegacyBypass("set_location", db, {
        warehouseId,
        productId,
        locationId: pickA,
      }),
    ).toThrow(/putaway_legacy_bypass_attempt/);
    const n = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM audit_anomalies WHERE anomaly_type = 'putaway_legacy_bypass_attempt'`,
          )
          .get() as { c: number }
      ).c,
    );
    expect(n).toBeGreaterThan(0);
  });

  it("operator cannot manage policy", () => {
    expect(() => assertPutawayPermission("putaway.policy-manage", { role: "operator" })).toThrow(
      /operator_unauthorized/,
    );
    expect(() => assertPutawayPermission("putaway.execute", { role: "operator" })).not.toThrow();
  });

  it("heavy prefers low level", () => {
    setProductDims({ weightG: 5000, volumeCm3: 100, isHeavy: true });
    const high = new LocationRepository(db).create({
      warehouse_id: warehouseId,
      aisle: "H",
      zone: 1,
      level: 5,
      position: 1,
      status: "active",
    }).id;
    setLocCapacity(high, { role: "storage", maxUnits: 100, level: 5 });
    setLocCapacity(pickA, { role: "storage", maxUnits: 100, level: 1 });
    const task = createTask(2);
    const run = recommend.recommendPreview({ taskId: task.id });
    const top = run.candidates?.at(0);
    expect(top).toBeTruthy();
    if (!top) throw new Error("missing top candidate");
    expect(top.level).toBeLessThanOrEqual(1);
    expect(top.positiveReasons).toContain("heavy_low_level");
  });
});
