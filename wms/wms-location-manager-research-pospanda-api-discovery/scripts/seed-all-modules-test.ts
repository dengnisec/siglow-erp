/**
 * Fill SETTIMO with exercisable records for every WMS module.
 * Stock writes go through InventoryService only.
 *
 * Usage (stop desktop first): npx tsx scripts/seed-all-modules-test.ts
 */
import path from "node:path";
import { LocationRepository, openDatabase } from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import { InboundService } from "../src/services/inbound/InboundService.js";
import { TransferService } from "../src/services/transfer/TransferService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { RoutingService } from "../src/services/routing/RoutingService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import { PickingExecutionService } from "../src/services/picking/PickingExecutionService.js";
import { WavePlanningService } from "../src/services/wave/WavePlanningService.js";
import { WaveTaskService } from "../src/services/wave/WaveTaskService.js";
import { ShipmentConfirmationService } from "../src/services/shipment/index.js";
import { PickingOptimizationService } from "../src/services/smartPicking/PickingOptimizationService.js";
import { CycleCountService } from "../src/services/cycleCount/index.js";
import { ReplenishmentService } from "../src/services/replenishment/index.js";
import { StocktakeService } from "../src/services/stocktake/StocktakeService.js";
import { MobileCountJobService } from "../src/services/mobile/MobileCountJobService.js";
import { AbcAnalysisService } from "../src/services/abc/AbcAnalysisService.js";
import { OperationsDashboardService } from "../src/services/operationsDashboard/index.js";
import { WarehouseHeatmapService } from "../src/services/warehouseMapOps/WarehouseHeatmapService.js";
import { WarehouseReportsService } from "../src/services/warehouseReports/index.js";

const TAG = "TEST-ALL-MODULES";
const ACTOR = "test-seed";
const DEVICE = "SEED-PDA";

const dbPath =
  process.env.WMS_DB_PATH ?? path.join(process.cwd(), "data", "wms-dev.sqlite");

const db = openDatabase(dbPath, { wal: true, busyTimeoutMs: 15000 });
const inventory = new InventoryService(db);
const locations = new LocationRepository(db);
const inbound = new InboundService(db);
const transfer = new TransferService(db);
const outbound = new OutboundOrderCoreService(db);
const allocation = new AllocationService(db);
const routing = new RoutingService(db);
const pickingTasks = new PickingTaskService(db);
const pickingExec = new PickingExecutionService(db);
const waves = new WavePlanningService(db);
const waveTasks = new WaveTaskService(db);
const shipments = new ShipmentConfirmationService(db);
const smartPick = new PickingOptimizationService(db);
const cycleCount = new CycleCountService(db);
const replenishment = new ReplenishmentService(db);
const stocktake = new StocktakeService(db);
const mobileJobs = new MobileCountJobService(db);
const abc = new AbcAnalysisService(db);
const ops = new OperationsDashboardService(db);
const heatmap = new WarehouseHeatmapService(db);
const reports = new WarehouseReportsService(db);

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86400000).toISOString();
}

function isoDaysFromNow(days: number): string {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

function log(section: string, msg: string) {
  console.log(`[${section}] ${msg}`);
}

function section(name: string, fn: () => void) {
  try {
    fn();
    log(name, "OK");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[${name}] FAIL: ${message}`);
  }
}

function warehouseId(): number {
  const row = db
    .prepare(`SELECT id FROM warehouses WHERE code = 'SETTIMO'`)
    .get() as { id: number } | undefined;
  if (!row) throw new Error("SETTIMO warehouse not found");
  return row.id;
}

function receivingId(wid: number): number {
  const row = db
    .prepare(
      `SELECT id FROM locations
       WHERE warehouse_id = ? AND status = 'active'
         AND location_role IN ('receiving','returns')
       ORDER BY id LIMIT 1`,
    )
    .get(wid) as { id: number } | undefined;
  if (!row) throw new Error("No receiving location");
  return row.id;
}

function ensurePickingFace(wid: number, position: number): number {
  const existing = locations.findByCoordinates(wid, "PK", 1, 1, position);
  const loc =
    existing ??
    locations.create({
      warehouse_id: wid,
      aisle: "PK",
      zone: 1,
      level: 1,
      position,
      status: "active",
      remark: TAG,
    });
  db.prepare(
    `UPDATE locations
     SET location_role = 'picking', max_units = 80, status = 'active'
     WHERE id = ?`,
  ).run(loc.id);
  return loc.id;
}

type StockHit = {
  productId: number;
  reference: string;
  barcode: string | null;
  name: string;
  locationId: number;
  locationCode: string;
  quantity: number;
  batchNo: string | null;
};

function topStock(wid: number, limit: number): StockHit[] {
  return db
    .prepare(
      `SELECT p.id AS productId, p.reference, p.barcode, p.name,
              pl.location_id AS locationId, l.location_code AS locationCode,
              pl.quantity, pl.batch_no AS batchNo
       FROM product_locations pl
       JOIN products p ON p.id = pl.product_id
       JOIN locations l ON l.id = pl.location_id
       WHERE l.warehouse_id = ?
         AND l.status = 'active'
         AND l.location_role IN ('storage','picking')
         AND pl.quantity >= 20
         AND IFNULL(p.is_active, 1) = 1
       ORDER BY pl.quantity DESC, p.id
       LIMIT ?`,
    )
    .all(wid, limit) as StockHit[];
}

function distinctProducts(rows: StockHit[], n: number): StockHit[] {
  const seen = new Set<number>();
  const out: StockHit[] = [];
  for (const row of rows) {
    if (seen.has(row.productId)) continue;
    seen.add(row.productId);
    out.push(row);
    if (out.length >= n) break;
  }
  return out;
}

function emptyStorage(wid: number, n: number): Array<{ id: number; location_code: string }> {
  return db
    .prepare(
      `SELECT l.id, l.location_code
       FROM locations l
       WHERE l.warehouse_id = ?
         AND l.status = 'active'
         AND l.location_role = 'storage'
         AND l.aisle NOT IN ('RCV','PK')
         AND NOT EXISTS (
           SELECT 1 FROM product_locations pl
           WHERE pl.location_id = l.id AND pl.quantity > 0
         )
       ORDER BY l.aisle, l.zone, l.level, l.position
       LIMIT ?`,
    )
    .all(wid, n) as Array<{ id: number; location_code: string }>;
}

function alreadySeededStock(): boolean {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM inventory_transactions WHERE source_ref = ?`)
    .get(TAG) as { n: number };
  return Number(row.n) > 0;
}

function alreadySeededOrders(): boolean {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM outbound_orders WHERE customer_code = ?`)
    .get(TAG) as { n: number };
  return Number(row.n) > 0;
}

function allocateAndRoute(orderId: number) {
  allocation.commit({
    orderId,
    strategyCode: "FIFO",
    allowPartial: false,
    actor: ACTOR,
  });
  routing.commit({
    orderId,
    strategyCode: "LOCATION_SEQUENCE",
    actor: ACTOR,
  });
}

function createReadyOrder(
  wid: number,
  lines: Array<{ productId: number; orderedQuantity: number }>,
  notes: string,
) {
  const detail = outbound.createManual({
    warehouseId: wid,
    customerCode: TAG,
    customerName: "Test all modules",
    notes,
    createdBy: ACTOR,
    lines,
  });
  outbound.setReady(detail.order.id, ACTOR);
  return detail.order.id;
}

function completePicking(taskId: number) {
  pickingTasks.assign({
    taskId,
    operatorId: "op-test",
    operatorName: "Test Operator",
    deviceId: DEVICE,
    actor: ACTOR,
  });
  pickingTasks.start(taskId, ACTOR);
  for (let i = 0; i < 40; i++) {
    const td = pickingTasks.getDetail(taskId);
    const stop = td.current_stop;
    if (!stop) break;
    const locCode = String(stop.location_code_snapshot ?? "");
    pickingExec.scanLocation({
      taskId,
      scannedValue: locCode,
      clientEventId: `seed-loc-${taskId}-${stop.id}-${i}`,
      deviceId: DEVICE,
    });
    const items = td.items.filter(
      (item) => Number(item.picking_task_stop_id) === Number(stop.id),
    );
    for (const item of items) {
      const scan = String(item.barcode_snapshot || item.product_reference_snapshot || "");
      pickingExec.scanProduct({
        taskId,
        scannedValue: scan,
        allowReferenceMatch: true,
        clientEventId: `seed-prod-${item.id}`,
        deviceId: DEVICE,
      });
      pickingExec.confirmQuantity({
        taskId,
        itemId: Number(item.id),
        quantity: Number(item.required_quantity),
        clientEventId: `seed-qty-${item.id}`,
        deviceId: DEVICE,
      });
    }
    const done = pickingExec.completeStop(taskId, ACTOR);
    if (done.done) break;
  }
  pickingTasks.completeTask(taskId, ACTOR);
}

const wid = warehouseId();
const rcvId = receivingId(wid);
log("warehouse", `SETTIMO id=${wid} receiving=${rcvId}`);

const stockRows = topStock(wid, 80);
const skus = distinctProducts(stockRows, 8);
if (skus.length < 5) {
  throw new Error(`Need at least 5 in-stock SKUs, found ${skus.length}`);
}
const [skuA, skuB, skuC, skuD, skuE, skuF, skuG, skuH] = [
  ...skus,
  ...skus,
  ...skus,
];

section("picking-faces", () => {
  const faces = [1, 2, 3, 4, 5, 6].map((p) => ensurePickingFace(wid, p));
  log("picking-faces", `PK faces ${faces.join(",")}`);
});

section("aging-and-pickface-stock", () => {
  if (alreadySeededStock()) {
    log("aging-and-pickface-stock", "skip (already seeded)");
    return;
  }
  const empties = emptyStorage(wid, 12);
  const aged = [
    { days: 400, expiry: isoDaysFromNow(20) },
    { days: 200, expiry: isoDaysFromNow(80) },
    { days: 120, expiry: isoDaysFromNow(200) },
    { days: 45, expiry: isoDaysFromNow(400) },
  ];
  aged.forEach((spec, idx) => {
    const loc = empties[idx];
    const sku = skus[idx % skus.length]!;
    if (!loc) return;
    inventory.increaseInventory({
      productId: sku.productId,
      locationId: loc.id,
      quantity: 25,
      batchNo: `AGE-${spec.days}`,
      receivedAt: isoDaysAgo(spec.days),
      expiryDate: spec.expiry,
      audit: {
        transactionType: "manual_adjustment",
        sourceType: "manual_adjustment",
        sourceRef: TAG,
        remark: `aged ${spec.days}d`,
      },
    });
  });

  const pk1 = ensurePickingFace(wid, 1);
  const pk2 = ensurePickingFace(wid, 2);
  inventory.increaseInventory({
    productId: skuA!.productId,
    locationId: pk1,
    quantity: 3,
    batchNo: "PK-LOW",
    receivedAt: isoDaysAgo(10),
    audit: {
      transactionType: "manual_adjustment",
      sourceType: "manual_adjustment",
      sourceRef: TAG,
      remark: "pick-face below min",
    },
  });
  inventory.increaseInventory({
    productId: skuB!.productId,
    locationId: pk2,
    quantity: 4,
    batchNo: "PK-LOW",
    receivedAt: isoDaysAgo(8),
    audit: {
      transactionType: "manual_adjustment",
      sourceType: "manual_adjustment",
      sourceRef: TAG,
      remark: "pick-face below min",
    },
  });
});

section("inbound", () => {
  const existing = db
    .prepare(`SELECT COUNT(*) AS n FROM inbound_orders WHERE remark = ?`)
    .get(TAG) as { n: number };
  if (Number(existing.n) > 0) {
    log("inbound", "skip (already seeded)");
    return;
  }
  const draft = inbound.createOrder({ remark: TAG, createdBy: ACTOR });
  inbound.upsertItem({
    orderId: draft.id,
    productId: skuC!.productId,
    locationId: rcvId,
    receivedQty: 40,
    expectedQty: 40,
    remark: TAG,
  });
  const receiving = inbound.createOrder({ remark: TAG, createdBy: ACTOR });
  inbound.upsertItem({
    orderId: receiving.id,
    productId: skuD!.productId,
    locationId: rcvId,
    receivedQty: 30,
    expectedQty: 50,
    remark: TAG,
  });
  inbound.startReceiving(receiving.id);
  log("inbound", `draft ${draft.order_no} / receiving ${receiving.order_no}`);
});

section("transfer", () => {
  const existing = db
    .prepare(`SELECT COUNT(*) AS n FROM transfer_orders WHERE remark = ?`)
    .get(TAG) as { n: number };
  if (Number(existing.n) > 0) {
    log("transfer", "skip (already seeded)");
    return;
  }
  const empties = emptyStorage(wid, 4);
  const target = empties[0];
  if (!target) throw new Error("No empty storage for transfer target");
  const draft = transfer.createOrder({ remark: TAG, createdBy: ACTOR });
  transfer.upsertItem({
    orderId: draft.id,
    productId: skuA!.productId,
    sourceLocationId: skuA!.locationId,
    targetLocationId: target.id,
    batchNo: skuA!.batchNo,
    quantity: 5,
    remark: TAG,
  });
  const moving = transfer.createOrder({ remark: TAG, createdBy: ACTOR });
  const target2 = empties[1] ?? target;
  transfer.upsertItem({
    orderId: moving.id,
    productId: skuB!.productId,
    sourceLocationId: skuB!.locationId,
    targetLocationId: target2.id,
    batchNo: skuB!.batchNo,
    quantity: 4,
    remark: TAG,
  });
  transfer.startTransferring(moving.id);
  log("transfer", `draft ${draft.order_no} / transferring ${moving.order_no}`);
});

section("outbound-pipeline", () => {
  if (alreadySeededOrders()) {
    log("outbound-pipeline", "skip (already seeded)");
    return;
  }

  const shippedId = createReadyOrder(
    wid,
    [
      { productId: skuA!.productId, orderedQuantity: 2 },
      { productId: skuB!.productId, orderedQuantity: 2 },
      { productId: skuC!.productId, orderedQuantity: 2 },
      { productId: skuD!.productId, orderedQuantity: 2 },
      { productId: skuE!.productId, orderedQuantity: 2 },
    ],
    "seed shipped (ABC feed)",
  );
  allocateAndRoute(shippedId);
  const shippedTask = pickingTasks.create({ outboundOrderId: shippedId, actor: ACTOR });
  completePicking(shippedTask.taskId);
  const { shipmentId } = shipments.createDraft({
    outboundOrderId: shippedId,
    actor: ACTOR,
  });
  const preview = shipments.preview(shipmentId, ACTOR);
  shipments.confirm({
    shipmentId,
    idempotencyKey: `${TAG}-ship-1`,
    snapshotToken: preview.snapshotToken,
    mode: "full",
    actor: ACTOR,
  });
  log("outbound-pipeline", `shipped order ${shippedId}`);

  const pdaId = createReadyOrder(
    wid,
    [{ productId: skuF!.productId, orderedQuantity: 3 }],
    "seed PDA picking in progress",
  );
  allocateAndRoute(pdaId);
  const pdaTask = pickingTasks.create({ outboundOrderId: pdaId, actor: ACTOR });
  pickingTasks.assign({
    taskId: pdaTask.taskId,
    operatorId: "op-test",
    operatorName: "Test Operator",
    deviceId: DEVICE,
    actor: ACTOR,
  });
  pickingTasks.start(pdaTask.taskId, ACTOR);
  log("outbound-pipeline", `PDA task ${pdaTask.taskNo}`);

  const wave1 = createReadyOrder(
    wid,
    [{ productId: skuG!.productId, orderedQuantity: 2 }],
    "seed wave order 1",
  );
  const wave2 = createReadyOrder(
    wid,
    [{ productId: skuH!.productId, orderedQuantity: 2 }],
    "seed wave order 2",
  );
  allocateAndRoute(wave1);
  allocateAndRoute(wave2);
  const wave = waves.create({
    warehouseId: wid,
    orderIds: [wave1, wave2],
    waveType: "batch",
    strategyCode: "MANUAL",
    actor: ACTOR,
    source: "wave_create",
  });
  waveTasks.release(wave.waveId, ACTOR);
  waveTasks.assign({
    waveId: wave.waveId,
    operatorId: "op-test",
    operatorName: "Test Operator",
    deviceId: DEVICE,
    actor: ACTOR,
  });
  log("outbound-pipeline", `wave ${wave.waveNo}`);

  const smartId = createReadyOrder(
    wid,
    [{ productId: skuA!.productId, orderedQuantity: 2 }],
    "seed smart picking ready",
  );
  try {
    smartPick.ensureDefaultPolicy(wid);
    const run = smartPick.previewOrder({ orderId: smartId, actor: ACTOR });
    log("outbound-pipeline", `smart picking preview ${run.id ?? "ok"}`);
  } catch (err) {
    log(
      "outbound-pipeline",
      `smart picking preview skipped: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const reallocId = createReadyOrder(
    wid,
    [{ productId: skuC!.productId, orderedQuantity: 2 }],
    "seed short-pick / reallocation",
  );
  allocateAndRoute(reallocId);
  const reallocTask = pickingTasks.create({ outboundOrderId: reallocId, actor: ACTOR });
  pickingTasks.assign({
    taskId: reallocTask.taskId,
    operatorId: "op-test",
    operatorName: "Test Operator",
    deviceId: DEVICE,
    actor: ACTOR,
  });
  pickingTasks.start(reallocTask.taskId, ACTOR);
  const td = pickingTasks.getDetail(reallocTask.taskId);
  const stop = td.current_stop;
  const item = td.items[0];
  if (stop && item) {
    pickingExec.scanLocation({
      taskId: reallocTask.taskId,
      scannedValue: String(stop.location_code_snapshot ?? ""),
      clientEventId: `seed-realloc-loc-${item.id}`,
      deviceId: DEVICE,
    });
    pickingExec.reportShort({
      taskId: reallocTask.taskId,
      itemId: Number(item.id),
      shortQuantity: Number(item.required_quantity),
      reasonCode: "insufficient_stock",
      clientEventId: `seed-realloc-short-${item.id}`,
      deviceId: DEVICE,
    });
  }
  log("outbound-pipeline", `reallocation short on ${reallocTask.taskNo}`);
});

section("cycle-count", () => {
  cycleCount.policies.getActiveForWarehouse(wid);
  const published = cycleCount.plans.publish({
    warehouseId: wid,
    limit: 24,
    splitBy: "aisle",
    createdBy: ACTOR,
    clientEventId: `${TAG}-cycle-count`,
    isBlind: false,
  });
  log(
    "cycle-count",
    `plan ${published.plan.plan_no} tasks=${published.tasks.length}`,
  );
});

section("replenishment", () => {
  replenishment.policies.getActivePolicy(wid);
  const pk1 = ensurePickingFace(wid, 1);
  const pk2 = ensurePickingFace(wid, 2);
  replenishment.policies.saveProfile({
    warehouseId: wid,
    productId: skuA!.productId,
    locationId: pk1,
    isPrimary: true,
    minimumQuantity: 20,
    maximumQuantity: 60,
    safetyStockQuantity: 8,
  });
  replenishment.policies.saveProfile({
    warehouseId: wid,
    productId: skuB!.productId,
    locationId: pk2,
    isPrimary: true,
    minimumQuantity: 20,
    maximumQuantity: 60,
    safetyStockQuantity: 8,
  });
  replenishment.planning.preview({
    warehouseId: wid,
    triggerType: "MIN_MAX",
    createdBy: ACTOR,
    clientEventId: `${TAG}-replen-preview`,
  });
  const committed = replenishment.planning.commit({
    warehouseId: wid,
    triggerType: "MIN_MAX",
    createdBy: ACTOR,
    clientEventId: `${TAG}-replen-commit`,
  });
  log("replenishment", `commit suggestions=${committed.suggestionCount ?? "?"}`);
});

section("stocktake", () => {
  const existing = db
    .prepare(`SELECT COUNT(*) AS n FROM stocktake_orders WHERE remark = ?`)
    .get(TAG) as { n: number };
  if (Number(existing.n) > 0) {
    log("stocktake", "skip (already seeded)");
    return;
  }
  const locIds = stockRows.slice(0, 8).map((r) => r.locationId);
  const order = stocktake.createOrder({
    warehouseId: wid,
    scopeType: "locations",
    locationIds: locIds,
    remark: TAG,
    createdBy: ACTOR,
    countMode: "detailed",
  });
  stocktake.start(order.id);
  log("stocktake", `counting ${order.order_no}`);
});

section("mobile-count", () => {
  const existing = db
    .prepare(`SELECT COUNT(*) AS n FROM mobile_count_jobs WHERE job_name = ?`)
    .get(TAG) as { n: number };
  if (Number(existing.n) > 0) {
    log("mobile-count", "skip (already seeded)");
    return;
  }
  const from = stockRows[0]?.locationCode ?? "A-01-01-01";
  const to = stockRows[7]?.locationCode ?? from;
  const job = mobileJobs.createJob({
    jobName: TAG,
    warehouseId: wid,
    scopeNote: "Seeded for PDA sync-center test",
    createdBy: ACTOR,
    assignments: [
      {
        zoneName: "Aisle A sample",
        locationFrom: from,
        locationTo: to,
      },
    ],
  });
  const jobId = Number((job as { job?: { id?: number }; id?: number }).job?.id ?? (job as { id?: number }).id);
  mobileJobs.publishJob(jobId);
  log("mobile-count", `published job ${jobId}`);
});

section("abc", () => {
  abc.ensureDefaultPolicy(wid);
  const run = abc.run({
    warehouseId: wid,
    mode: "commit",
    actor: ACTOR,
  });
  log("abc", `run ${run.runNo} classified=${run.classifiedCount}`);
});

section("ops-dashboard", () => {
  ops.policies.ensureDefaultPolicies(wid, ACTOR);
  ops.metrics.refreshSnapshot({ warehouseId: wid, generatedBy: ACTOR });
  const run = ops.runs.commit({
    warehouseId: wid,
    createdBy: ACTOR,
    clientEventId: `${TAG}-ops`,
  });
  log("ops-dashboard", `alerts created=${String(run.createdCount ?? run.status)}`);
});

section("heatmap", () => {
  heatmap.runHeatmap({
    warehouseId: wid,
    metricType: "occupancy_units",
    periodCode: "30d",
    actor: ACTOR,
    clientEventId: `${TAG}-heatmap-occ`,
    persist: true,
  });
  heatmap.runHeatmap({
    warehouseId: wid,
    metricType: "stock_quantity",
    periodCode: "30d",
    actor: ACTOR,
    clientEventId: `${TAG}-heatmap-qty`,
    persist: true,
  });
});

section("reports", () => {
  reports.runs.preview({
    reportCode: "INVENTORY_BALANCE",
    query: { warehouseIds: [wid], datePreset: "last_30_days" },
  });
});

console.log(`seed-all-modules-test: done → ${dbPath}`);
db.close();
