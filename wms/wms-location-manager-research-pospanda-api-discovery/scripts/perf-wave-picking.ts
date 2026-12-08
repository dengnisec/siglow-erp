/**
 * Stage 19.5 — wave planning / scan micro-benchmark.
 * Run: npx tsx scripts/perf-wave-picking.ts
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
import {
  WavePlanningService,
  WaveTaskService,
  WavePickingExecutionService,
} from "../src/services/wave/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-19.5-wave-picking-perf.json");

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
  const planning = new WavePlanningService(db);
  const waveTasks = new WaveTaskService(db);
  const exec = new WavePickingExecutionService(db);
  const warehouses = new WarehouseRepository(db);
  const products = new ProductRepository(db);
  const locations = new LocationRepository(db);
  const productLocations = new ProductLocationRepository(db);

  const warehouseId = warehouses.create({ code: "WH1", name: "Perf" }).id;
  const productId = products.create({ reference: "P1", name: "P", barcode: "BC1" }).id;
  const loc = locations.create({
    warehouse_id: warehouseId,
    aisle: "A",
    zone: 1,
    level: 1,
    position: 1,
    status: "active",
  });
  db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);
  productLocations.create({ product_id: productId, location_id: loc.id, quantity: 50000 });

  const orderIds: number[] = [];
  for (let i = 0; i < 100; i += 1) {
    const d = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 5 }],
      createdBy: "perf",
    });
    core.setReady(d.order.id, "perf");
    allocation.commit({ orderId: d.order.id, strategyCode: "FIFO", allowPartial: false });
    routing.commit({ orderId: d.order.id, strategyCode: "LOCATION_SEQUENCE", actor: "perf" });
    orderIds.push(d.order.id);
  }

  // Extra candidates for search scale
  for (let i = 0; i < 50; i += 1) {
    const d = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 2 }],
      createdBy: "perf",
    });
    core.setReady(d.order.id, "perf");
    allocation.commit({ orderId: d.order.id, strategyCode: "FIFO", allowPartial: false });
    routing.commit({ orderId: d.order.id, strategyCode: "LOCATION_SEQUENCE", actor: "perf" });
  }

  const candMs: number[] = [];
  for (let i = 0; i < 20; i += 1) {
    const t0 = performance.now();
    planning.candidates({ warehouseId, strategyCode: "SAME_PRODUCT", seedOrderId: orderIds[0] ?? null });
    candMs.push(performance.now() - t0);
  }

  const previewMs: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    const t0 = performance.now();
    planning.preview({
      warehouseId,
      orderIds: orderIds.slice(0, 100),
      waveType: "batch",
      strategyCode: "SAME_PRODUCT",
    });
    previewMs.push(performance.now() - t0);
  }

  const commitMs: number[] = [];
  const tCommit0 = performance.now();
  const created = planning.create({
    warehouseId,
    orderIds: orderIds.slice(0, 100),
    waveType: "batch",
    actor: "perf",
  });
  commitMs.push(performance.now() - tCommit0);

  waveTasks.release(created.waveId, "perf");
  waveTasks.assign({
    waveId: created.waveId,
    operatorId: "op",
    operatorName: "Op",
    deviceId: "dev-perf",
  });
  waveTasks.start(created.waveId, "perf");

  const detailMs: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = performance.now();
    waveTasks.getDetail(created.waveId);
    detailMs.push(performance.now() - t0);
  }

  const scanMs: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = performance.now();
    exec.scanLocation({
      waveId: created.waveId,
      scannedValue: loc.location_code,
      clientEventId: `perf-loc-${i}`,
      deviceId: "dev-perf",
    });
    scanMs.push(performance.now() - t0);
  }

  const pickMs: number[] = [];
  const tPick0 = performance.now();
  exec.confirmPick({
    waveId: created.waveId,
    quantity: 10,
    productId,
    clientEventId: "perf-pick-1",
    deviceId: "dev-perf",
  });
  pickMs.push(performance.now() - tPick0);

  const mem = process.memoryUsage();
  const report = {
    heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
    candidate_p95_ms: Math.round(percentile(candMs, 95) * 100) / 100,
    preview_100_orders_p95_ms: Math.round(percentile(previewMs, 95) * 100) / 100,
    commit_100_orders_ms: Math.round(percentile(commitMs, 95) * 100) / 100,
    wave_detail_p95_ms: Math.round(percentile(detailMs, 95) * 100) / 100,
    scan_location_p95_ms: Math.round(percentile(scanMs, 95) * 100) / 100,
    confirm_pick_ms: Math.round(percentile(pickMs, 95) * 100) / 100,
    notes: {
      complexity: "candidates O(n orders * snapshot); merge stops O(items); scans O(1) keyed by stop",
      locks: "SQLite write transactions on create/pick/sort; unique indexes prevent double occupancy",
    },
  };

  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`wrote ${OUT_JSON}`);
}

main();
