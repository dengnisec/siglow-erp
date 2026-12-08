/**
 * Stage 19.6 — reallocation preview/apply micro-benchmark.
 * Run: npx tsx scripts/perf-reallocation.ts
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
} from "../src/db/index.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import { RoutingService } from "../src/services/routing/RoutingService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import { PickingExecutionService } from "../src/services/picking/PickingExecutionService.js";
import {
  DynamicReallocationService,
  ReallocationDecisionService,
  ExecutionPatchService,
} from "../src/services/reallocation/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-19.6-reallocation-perf.json");

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

function main(): void {
  const db = openMemoryDatabase();
  const core = new OutboundOrderCoreService(db);
  const allocation = new AllocationService(db);
  const routing = new RoutingService(db);
  const tasks = new PickingTaskService(db);
  const exec = new PickingExecutionService(db);
  const realloc = new DynamicReallocationService(db);
  const decisions = new ReallocationDecisionService(db);
  const patches = new ExecutionPatchService(db);
  const warehouses = new WarehouseRepository(db);
  const products = new ProductRepository(db);
  const locations = new LocationRepository(db);
  const productLocations = new ProductLocationRepository(db);

  const warehouseId = warehouses.create({ code: "WH1", name: "Perf" }).id;
  const productId = products.create({ reference: "P1", name: "P", barcode: "BC1" }).id;
  for (let i = 0; i < 20; i += 1) {
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: i + 1,
      status: "active",
    });
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);
    productLocations.create({
      product_id: productId,
      location_id: loc.id,
      quantity: 100,
      batch_no: "B1",
    });
  }

  const detail = core.createManual({
    warehouseId,
    lines: [{ productId, orderedQuantity: 10 }],
    createdBy: "perf",
  });
  core.setReady(detail.order.id, "perf");
  allocation.commit({ orderId: detail.order.id, strategyCode: "FIFO", allowPartial: false });
  routing.commit({ orderId: detail.order.id, strategyCode: "LOCATION_SEQUENCE", actor: "perf" });
  const created = tasks.create({ outboundOrderId: detail.order.id });
  tasks.assign({
    taskId: created.taskId,
    operatorId: "op",
    operatorName: "Op",
    deviceId: "dev-perf",
  });
  tasks.start(created.taskId);
  const td = tasks.getDetail(created.taskId);
  const item = td.items[0]!;
  exec.scanLocation({
    taskId: created.taskId,
    scannedValue: String(td.stops[0]!.location_code_snapshot),
    clientEventId: "loc",
    deviceId: "dev-perf",
  });
  const short = exec.reportShort({
    taskId: created.taskId,
    itemId: Number(item.id),
    shortQuantity: 5,
    reasonCode: "insufficient_stock",
    clientEventId: "short",
    deviceId: "dev-perf",
  });
  const requestId = Number(short.reallocationRequestId);

  const previewMs: number[] = [];
  let lastPreview = realloc.preview({
    requestId,
    strategyCode: "SAME_BATCH_FIRST",
    allowBatchSubstitution: true,
  });
  for (let i = 0; i < 30; i += 1) {
    const t0 = performance.now();
    lastPreview = realloc.preview({
      requestId,
      strategyCode: "SAME_BATCH_FIRST",
      allowBatchSubstitution: true,
    });
    previewMs.push(performance.now() - t0);
  }

  realloc.decide({
    requestId,
    decisionType: "approve_recommended",
    runId: lastPreview.runId,
    actor: "sup",
    allowBatchSubstitution: true,
  });

  const detailMs: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = performance.now();
    realloc.getDetail(requestId);
    detailMs.push(performance.now() - t0);
  }

  const commitMs: number[] = [];
  const t0 = performance.now();
  const applied = decisions.apply({
    requestId,
    snapshotToken: lastPreview.snapshotToken,
    actor: "sup",
  });
  commitMs.push(performance.now() - t0);

  const patchMs: number[] = [];
  for (let i = 0; i < 30; i += 1) {
    const t1 = performance.now();
    patches.getPatchDetail(applied.patchSetId);
    patchMs.push(performance.now() - t1);
  }

  const mem = process.memoryUsage();
  const report = {
    heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
    preview_p95_ms: Math.round(percentile(previewMs, 95) * 100) / 100,
    commit_ms: Math.round(percentile(commitMs, 95) * 100) / 100,
    request_detail_p95_ms: Math.round(percentile(detailMs, 95) * 100) / 100,
    execution_patch_p95_ms: Math.round(percentile(patchMs, 95) * 100) / 100,
    notes: {
      complexity:
        "candidate search reuses AvailabilityService + rankAndAllocate; apply is O(selections) in one IMMEDIATE txn",
      locks: "SQLite IMMEDIATE transaction on apply; availability re-checked per selection",
    },
  };

  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`wrote ${OUT_JSON}`);
}

main();
