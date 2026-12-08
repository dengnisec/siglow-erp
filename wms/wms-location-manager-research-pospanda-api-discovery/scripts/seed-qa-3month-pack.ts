/**
 * Wipe business data (keep warehouses/locations/map), then seed ~500 QA rows
 * with timestamps spanning ~90 days for module testing.
 *
 * Usage (desktop must be stopped):
 *   npm run rebuild:node
 *   npx tsx scripts/seed-qa-3month-pack.ts
 */
import path from "node:path";
import { LocationRepository, openDatabase, ProductRepository } from "../src/db/index.js";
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
import { PutawayTaskService } from "../src/services/putaway/PutawayTaskService.js";
import { PickingOptimizationService } from "../src/services/smartPicking/PickingOptimizationService.js";
import { CycleCountService } from "../src/services/cycleCount/index.js";
import { ReplenishmentService } from "../src/services/replenishment/index.js";
import { StocktakeService } from "../src/services/stocktake/StocktakeService.js";
import { MobileCountJobService } from "../src/services/mobile/MobileCountJobService.js";
import { AbcAnalysisService } from "../src/services/abc/AbcAnalysisService.js";
import { OperationsDashboardService } from "../src/services/operationsDashboard/index.js";
import { WarehouseHeatmapService } from "../src/services/warehouseMapOps/WarehouseHeatmapService.js";
import { WarehouseReportsService } from "../src/services/warehouseReports/index.js";

const TAG = "QA-3M";
const ACTOR = "qa-seed";
const DEVICE = "QA-PDA";
const SPAN_DAYS = 90;
const PRODUCT_COUNT = 80;
const STOCK_LINES = 220;
const HISTORIC_SHIP_TX = 100;
const INBOUND_ORDERS = 25;
const OPEN_OUTBOUND = 12;

const dbPath =
  process.env.WMS_DB_PATH ?? path.join(process.cwd(), "data", "wms-dev.sqlite");

const db = openDatabase(dbPath, { wal: true, busyTimeoutMs: 30000 });
const inventory = new InventoryService(db);
const products = new ProductRepository(db);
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
const putawayTasks = new PutawayTaskService(db);
const smartPick = new PickingOptimizationService(db);
const cycleCount = new CycleCountService(db);
const replenishment = new ReplenishmentService(db);
const stocktake = new StocktakeService(db);
const mobileJobs = new MobileCountJobService(db);
const abc = new AbcAnalysisService(db);
const ops = new OperationsDashboardService(db);
const heatmap = new WarehouseHeatmapService(db);
const reports = new WarehouseReportsService(db);

const KEEP = new Set([
  "schema_migrations",
  "warehouses",
  "locations",
  "warehouse_map_layouts",
  "warehouse_map_blocks",
  "warehouse_map_location_bindings",
  "warehouse_map_view_state",
  "app_settings",
  "inventory_aging_bucket_config",
  "inventory_aging_slow_moving_rules",
  "sqlite_sequence",
]);

function log(msg: string) {
  console.log(`[qa-seed] ${msg}`);
}

function isoDaysAgo(days: number, hour = 10): string {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

function dateDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function wipeBusinessData() {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all() as Array<{ name: string }>;

  db.exec("PRAGMA foreign_keys = OFF");
  const tx = db.transaction(() => {
    for (const { name } of tables) {
      if (KEEP.has(name)) continue;
      db.prepare(`DELETE FROM "${name}"`).run();
    }
  });
  tx();
  db.exec("PRAGMA foreign_keys = ON");
  log(`wiped ${tables.filter((t) => !KEEP.has(t.name)).length} tables (kept layout/config)`);
}

function warehouseId(): number {
  const row = db
    .prepare(`SELECT id FROM warehouses WHERE code = 'SETTIMO'`)
    .get() as { id: number } | undefined;
  if (row) return row.id;
  const any = db.prepare(`SELECT id, code FROM warehouses ORDER BY id LIMIT 1`).get() as
    | { id: number; code: string }
    | undefined;
  if (!any) throw new Error("No warehouse found — open app once to create layout first");
  log(`SETTIMO missing; using warehouse ${any.code} id=${any.id}`);
  return any.id;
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

function storageLocations(wid: number, limit: number): Array<{ id: number; location_code: string }> {
  return db
    .prepare(
      `SELECT id, location_code FROM locations
       WHERE warehouse_id = ? AND status = 'active'
         AND location_role IN ('storage','picking')
         AND aisle NOT IN ('RCV')
       ORDER BY aisle, zone, level, position
       LIMIT ?`,
    )
    .all(wid, limit) as Array<{ id: number; location_code: string }>;
}

function backdateTx(txId: number, when: string) {
  db.prepare(`UPDATE inventory_transactions SET created_at = ? WHERE id = ?`).run(when, txId);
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

function completePicking(taskId: number) {
  pickingTasks.assign({
    taskId,
    operatorId: "op-qa",
    operatorName: "QA Operator",
    deviceId: DEVICE,
    actor: ACTOR,
  });
  pickingTasks.start(taskId, ACTOR);
  for (let i = 0; i < 50; i++) {
    const td = pickingTasks.getDetail(taskId);
    const stop = td.current_stop;
    if (!stop) break;
    pickingExec.scanLocation({
      taskId,
      scannedValue: String(stop.location_code_snapshot ?? ""),
      clientEventId: `qa-loc-${taskId}-${stop.id}-${i}`,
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
        clientEventId: `qa-prod-${item.id}`,
        deviceId: DEVICE,
      });
      pickingExec.confirmQuantity({
        taskId,
        itemId: Number(item.id),
        quantity: Number(item.required_quantity),
        clientEventId: `qa-qty-${item.id}`,
        deviceId: DEVICE,
      });
    }
    if (pickingExec.completeStop(taskId, ACTOR).done) break;
  }
  pickingTasks.completeTask(taskId, ACTOR);
}

function safe(name: string, fn: () => void) {
  try {
    fn();
    log(`${name}: OK`);
  } catch (err) {
    console.error(`[qa-seed] ${name}: FAIL`, err instanceof Error ? err.message : err);
  }
}

// ---- run ----
log(`db=${dbPath}`);
wipeBusinessData();

const wid = warehouseId();
const rcvId = receivingId(wid);
log(`warehouse=${wid} receiving=${rcvId}`);

const pickFaces = [1, 2, 3, 4, 5, 6].map((p) => ensurePickingFace(wid, p));
const locs = storageLocations(wid, 400);
if (locs.length < 40) throw new Error(`Need more storage locations, found ${locs.length}`);

const productIds: number[] = [];
for (let i = 1; i <= PRODUCT_COUNT; i++) {
  const ref = `QA-${String(i).padStart(4, "0")}`;
  const barcode = `8059000${String(100000 + i).slice(-6)}`;
  const p = products.create({
    reference: ref,
    name: `QA 测试货号 ${i}`,
    barcode,
  });
  productIds.push(p.id);
}
log(`products: ${productIds.length}`);

type StockRef = {
  productId: number;
  locationId: number;
  locationCode: string;
  batchNo: string;
  quantity: number;
  daysAgo: number;
};

const stockRefs: StockRef[] = [];
for (let i = 0; i < STOCK_LINES; i++) {
  const productId = productIds[i % productIds.length]!;
  const loc = locs[i % locs.length]!;
  const daysAgo = Math.floor((i / STOCK_LINES) * SPAN_DAYS);
  const batchNo = `B${String(daysAgo).padStart(3, "0")}-${(i % 7) + 1}`;
  const qty = 20 + (i % 40);
  const receivedAt = isoDaysAgo(daysAgo, 8 + (i % 8));
  const expiry =
    i % 5 === 0 ? dateDaysFromNow(15 + (i % 60)) : dateDaysFromNow(120 + (i % 200));
  const { transactionId } = inventory.increaseInventory({
    productId,
    locationId: loc.id,
    quantity: qty,
    batchNo,
    receivedAt,
    expiryDate: expiry,
    audit: {
      transactionType: "initial_import",
      sourceType: "initial_inventory_import",
      sourceRef: `${TAG}-STOCK-${i + 1}`,
      remark: `qa stock day-${daysAgo}`,
    },
  });
  backdateTx(transactionId, receivedAt);
  stockRefs.push({
    productId,
    locationId: loc.id,
    locationCode: loc.location_code,
    batchNo,
    quantity: qty,
    daysAgo,
  });
}
log(`stock lines: ${stockRefs.length}`);

// Extra stock on pick faces (low for replenishment)
for (let i = 0; i < pickFaces.length; i++) {
  const productId = productIds[i]!;
  const { transactionId } = inventory.increaseInventory({
    productId,
    locationId: pickFaces[i]!,
    quantity: 3 + (i % 3),
    batchNo: `PK-LOW-${i + 1}`,
    receivedAt: isoDaysAgo(7 + i),
    audit: {
      transactionType: "manual_adjustment",
      sourceType: "manual_adjustment",
      sourceRef: `${TAG}-PK`,
      remark: "pick-face low",
    },
  });
  backdateTx(transactionId, isoDaysAgo(7 + i));
}

// Historic outbound shipments for ABC/turnover (~3 months)
let shipCount = 0;
for (let i = 0; i < HISTORIC_SHIP_TX; i++) {
  const src = stockRefs[i % stockRefs.length]!;
  const daysAgo = 2 + Math.floor((i / HISTORIC_SHIP_TX) * (SPAN_DAYS - 2));
  const when = isoDaysAgo(daysAgo, 14 + (i % 6));
  const qty = 1 + (i % 3);
  try {
    const { transactionId } = inventory.decreaseInventory({
      productId: src.productId,
      locationId: src.locationId,
      batchNo: src.batchNo,
      quantity: qty,
      audit: {
        transactionType: "outbound_shipment",
        sourceType: "shipment",
        sourceRef: `${TAG}-SHIP-${i + 1}`,
        remark: "qa historic shipment",
      },
    });
    backdateTx(transactionId, when);
    shipCount += 1;
  } catch {
    // skip if depleted
  }
}
log(`historic shipments: ${shipCount}`);

safe("inbound", () => {
  for (let i = 0; i < INBOUND_ORDERS; i++) {
    const order = inbound.createOrder({
      remark: `${TAG} inbound ${i + 1}`,
      createdBy: ACTOR,
    });
    const pid = productIds[i % productIds.length]!;
    const expectedQty = 20 + (i % 30);
    const receivedQty = i % 3 === 0 ? 1 : 10 + (i % 20);
    inbound.upsertItem({
      orderId: order.id,
      productId: pid,
      locationId: rcvId,
      receivedQty,
      expectedQty,
      remark: TAG,
    });
    if (i % 4 === 1) inbound.startReceiving(order.id);
    db.prepare(`UPDATE inbound_orders SET created_at = ?, updated_at = ? WHERE id = ?`).run(
      isoDaysAgo(Math.floor((i / INBOUND_ORDERS) * SPAN_DAYS)),
      isoDaysAgo(Math.floor((i / INBOUND_ORDERS) * SPAN_DAYS)),
      order.id,
    );
  }
  // Putaway-ready stock on receiving
  for (let i = 0; i < 8; i++) {
    const pid = productIds[20 + i]!;
    inventory.increaseInventory({
      productId: pid,
      locationId: rcvId,
      quantity: 15,
      batchNo: `RCV-${i + 1}`,
      receivedAt: isoDaysAgo(i + 1),
      audit: {
        transactionType: "inbound",
        sourceType: "inbound_order",
        sourceRef: `${TAG}-RCV-${i + 1}`,
        remark: "awaiting putaway",
      },
    });
    putawayTasks.createTask({
      warehouseId: wid,
      sourceType: "receiving",
      productId: pid,
      currentLocationId: rcvId,
      quantityToPutaway: 15,
      batchNo: `RCV-${i + 1}`,
      createdBy: ACTOR,
      priority: i % 3,
    });
  }
});

safe("transfer", () => {
  for (let i = 0; i < 8; i++) {
    const src = stockRefs[(i * 11) % stockRefs.length]!;
    const target = locs[(i * 17 + 50) % locs.length]!;
    if (src.locationId === target.id) continue;
    const order = transfer.createOrder({ remark: `${TAG} transfer ${i + 1}`, createdBy: ACTOR });
    transfer.upsertItem({
      orderId: order.id,
      productId: src.productId,
      sourceLocationId: src.locationId,
      targetLocationId: target.id,
      batchNo: src.batchNo,
      quantity: 2,
      remark: TAG,
    });
    if (i % 2 === 0) transfer.startTransferring(order.id);
    db.prepare(`UPDATE transfer_orders SET created_at = ?, updated_at = ? WHERE id = ?`).run(
      isoDaysAgo(10 + i * 3),
      isoDaysAgo(10 + i * 3),
      order.id,
    );
  }
});

safe("outbound-open", () => {
  putawayTasks.ensureDefaultPolicy(wid);
  smartPick.ensureDefaultPolicy(wid);

  for (let i = 0; i < OPEN_OUTBOUND; i++) {
    const lines = [0, 1, 2].map((j) => ({
      productId: productIds[(i * 3 + j) % productIds.length]!,
      orderedQuantity: 2 + ((i + j) % 3),
    }));
    const detail = outbound.createManual({
      warehouseId: wid,
      customerCode: TAG,
      customerName: `QA Customer ${(i % 5) + 1}`,
      notes: `${TAG} open outbound ${i + 1}`,
      createdBy: ACTOR,
      lines,
    });
    outbound.setReady(detail.order.id, ACTOR);
    db.prepare(
      `UPDATE outbound_orders SET created_at = ?, updated_at = ? WHERE id = ?`,
    ).run(isoDaysAgo(i * 2), isoDaysAgo(i * 2), detail.order.id);

    if (i < 6) {
      allocateAndRoute(detail.order.id);
    }
    if (i === 0) {
      const task = pickingTasks.create({ outboundOrderId: detail.order.id, actor: ACTOR });
      pickingTasks.assign({
        taskId: task.taskId,
        operatorId: "op-qa",
        operatorName: "QA Operator",
        deviceId: DEVICE,
        actor: ACTOR,
      });
      pickingTasks.start(task.taskId, ACTOR);
    }
    if (i === 1 || i === 2) {
      // wave candidates later
    }
  }

  // Wave from two allocated orders
  const readyAllocated = db
    .prepare(
      `SELECT id FROM outbound_orders
       WHERE warehouse_id = ? AND status = 'allocated' AND customer_code = ?
       ORDER BY id DESC LIMIT 2`,
    )
    .all(wid, TAG) as Array<{ id: number }>;
  if (readyAllocated.length >= 2) {
    const wave = waves.create({
      warehouseId: wid,
      orderIds: readyAllocated.map((r) => r.id),
      waveType: "batch",
      strategyCode: "MANUAL",
      actor: ACTOR,
      source: "wave_create",
    });
    waveTasks.release(wave.waveId, ACTOR);
    waveTasks.assign({
      waveId: wave.waveId,
      operatorId: "op-qa",
      operatorName: "QA Operator",
      deviceId: DEVICE,
      actor: ACTOR,
    });
    log(`wave: ${wave.waveNo}`);
  }

  // One fully shipped modern order for shipment UI + ABC feed
  const shipDetail = outbound.createManual({
    warehouseId: wid,
    customerCode: TAG,
    customerName: "QA Ship Complete",
    notes: `${TAG} shipped sample`,
    createdBy: ACTOR,
    lines: productIds.slice(0, 5).map((productId) => ({
      productId,
      orderedQuantity: 1,
    })),
  });
  outbound.setReady(shipDetail.order.id, ACTOR);
  allocateAndRoute(shipDetail.order.id);
  const shipTask = pickingTasks.create({
    outboundOrderId: shipDetail.order.id,
    actor: ACTOR,
  });
  completePicking(shipTask.taskId);
  const { shipmentId } = shipments.createDraft({
    outboundOrderId: shipDetail.order.id,
    actor: ACTOR,
  });
  const preview = shipments.preview(shipmentId, ACTOR);
  shipments.confirm({
    shipmentId,
    idempotencyKey: `${TAG}-ship-complete`,
    snapshotToken: preview.snapshotToken,
    mode: "full",
    actor: ACTOR,
  });
});

safe("smart-picking-preview", () => {
  const row = db
    .prepare(
      `SELECT id FROM outbound_orders
       WHERE warehouse_id = ? AND status = 'ready' AND customer_code = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(wid, TAG) as { id: number } | undefined;
  if (!row) return;
  smartPick.previewOrder({ orderId: row.id, actor: ACTOR });
});

safe("cycle-count", () => {
  cycleCount.policies.getActiveForWarehouse(wid);
  const published = cycleCount.plans.publish({
    warehouseId: wid,
    limit: 40,
    splitBy: "aisle",
    createdBy: ACTOR,
    clientEventId: `${TAG}-cycle`,
    isBlind: false,
  });
  log(`cycle plan ${published.plan.plan_no} tasks=${published.tasks.length}`);
});

safe("replenishment", () => {
  replenishment.policies.getActivePolicy(wid);
  for (let i = 0; i < 4; i++) {
    replenishment.policies.saveProfile({
      warehouseId: wid,
      productId: productIds[i]!,
      locationId: pickFaces[i]!,
      isPrimary: true,
      minimumQuantity: 20,
      maximumQuantity: 60,
      safetyStockQuantity: 8,
    });
  }
  replenishment.planning.commit({
    warehouseId: wid,
    triggerType: "MIN_MAX",
    createdBy: ACTOR,
    clientEventId: `${TAG}-replen`,
  });
});

safe("stocktake", () => {
  const order = stocktake.createOrder({
    warehouseId: wid,
    scopeType: "locations",
    locationIds: stockRefs.slice(0, 20).map((s) => s.locationId),
    remark: TAG,
    createdBy: ACTOR,
    countMode: "detailed",
  });
  stocktake.start(order.id);
});

safe("mobile-count", () => {
  const job = mobileJobs.createJob({
    jobName: `${TAG}-MOBILE`,
    warehouseId: wid,
    scopeNote: "QA 3-month PDA count",
    createdBy: ACTOR,
    assignments: [
      {
        deviceId: DEVICE,
        locationCodeFrom: stockRefs[0]!.locationCode,
        locationCodeTo: stockRefs[19]!.locationCode,
        zoneName: "QA sample",
        locationFrom: stockRefs[0]!.locationCode,
        locationTo: stockRefs[19]!.locationCode,
      },
    ],
  });
  const jobId = Number(
    (job as { job?: { id?: number }; id?: number }).job?.id ??
      (job as { id?: number }).id,
  );
  mobileJobs.publishJob(jobId);
});

safe("analytics", () => {
  abc.ensureDefaultPolicy(wid);
  const run = abc.run({
    warehouseId: wid,
    mode: "commit",
    actor: ACTOR,
  });
  log(`abc run ${run.runNo} classified=${run.classifiedCount}`);
  ops.policies.ensureDefaultPolicies(wid, ACTOR);
  ops.metrics.refreshSnapshot({ warehouseId: wid, generatedBy: ACTOR });
  ops.runs.commit({
    warehouseId: wid,
    createdBy: ACTOR,
    clientEventId: `${TAG}-ops`,
  });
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
  reports.runs.preview({
    reportCode: "INVENTORY_BALANCE",
    query: { warehouseIds: [wid], datePreset: "last_30_days" },
  });
});

const summary = {
  products: (db.prepare(`SELECT COUNT(*) AS n FROM products`).get() as { n: number }).n,
  stockLines: (
    db.prepare(`SELECT COUNT(*) AS n FROM product_locations WHERE quantity > 0`).get() as {
      n: number;
    }
  ).n,
  inventoryTx: (
    db.prepare(`SELECT COUNT(*) AS n FROM inventory_transactions`).get() as { n: number }
  ).n,
  inbound: (db.prepare(`SELECT COUNT(*) AS n FROM inbound_orders`).get() as { n: number }).n,
  outbound: (db.prepare(`SELECT COUNT(*) AS n FROM outbound_orders`).get() as { n: number }).n,
  putaway: (db.prepare(`SELECT COUNT(*) AS n FROM putaway_tasks`).get() as { n: number }).n,
  transfers: (db.prepare(`SELECT COUNT(*) AS n FROM transfer_orders`).get() as { n: number }).n,
  shipTx: (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM inventory_transactions WHERE transaction_type = 'outbound_shipment'`,
      )
      .get() as { n: number }
  ).n,
  txSpan: db
    .prepare(
      `SELECT MIN(created_at) AS min_at, MAX(created_at) AS max_at FROM inventory_transactions`,
    )
    .get() as { min_at: string; max_at: string },
};

log("==== SUMMARY ====");
console.log(JSON.stringify(summary, null, 2));
log("done — restart desktop with: npm run rebuild:electron && npm run dev:desktop");
db.close();
