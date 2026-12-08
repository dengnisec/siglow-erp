/**
 * Stage 19.4 — picking scan micro-benchmark.
 * Run: npm run test:perf:picking
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openMemoryDatabase } from "../src/db/index.js";
import {
  LocationRepository,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
} from "../src/db/index.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import { RoutingService } from "../src/services/routing/RoutingService.js";
import { PickingExecutionService } from "../src/services/picking/PickingExecutionService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-19.4-picking-perf.json");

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
  const warehouses = new WarehouseRepository(db);
  const products = new ProductRepository(db);
  const locations = new LocationRepository(db);
  const productLocations = new ProductLocationRepository(db);

  const warehouseId = warehouses.create({ code: "WH1", name: "Perf" }).id;
  const productId = products.create({ reference: "P1", name: "P", barcode: "BC1" }).id;
  const locs: Array<{ id: number; code: string }> = [];
  for (let i = 0; i < 50; i += 1) {
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: i + 1,
      status: "active",
    });
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);
    productLocations.create({ product_id: productId, location_id: loc.id, quantity: 100 });
    locs.push({ id: loc.id, code: loc.location_code });
  }

  const detail = core.createManual({
    warehouseId,
    lines: [{ productId, orderedQuantity: 40 }],
  });
  core.setReady(detail.order.id, "perf");
  allocation.commit({ orderId: detail.order.id, strategyCode: "FIFO", allowPartial: true });
  routing.commit({ orderId: detail.order.id, strategyCode: "LOCATION_SEQUENCE" });
  const created = tasks.create({ outboundOrderId: detail.order.id });
  tasks.assign({
    taskId: created.taskId,
    operatorId: "op",
    operatorName: "Op",
    deviceId: "dev-perf",
  });
  tasks.start(created.taskId);

  const locMs: number[] = [];
  const prodMs: number[] = [];
  const qtyMs: number[] = [];
  const detailMs: number[] = [];

  for (let i = 0; i < 40; i += 1) {
    let t0 = performance.now();
    exec.scanLocation({
      taskId: created.taskId,
      scannedValue: locs[0]!.code,
      clientEventId: `loc-${i}`,
      deviceId: "dev-perf",
    });
    locMs.push(performance.now() - t0);

    t0 = performance.now();
    const prod = exec.scanProduct({
      taskId: created.taskId,
      scannedValue: "BC1",
      clientEventId: `prod-${i}`,
      deviceId: "dev-perf",
    });
    prodMs.push(performance.now() - t0);

    if (prod.accepted && prod.itemId) {
      t0 = performance.now();
      exec.confirmQuantity({
        taskId: created.taskId,
        itemId: Number(prod.itemId),
        quantity: 1,
        clientEventId: `qty-${i}`,
        deviceId: "dev-perf",
      });
      qtyMs.push(performance.now() - t0);
    }

    t0 = performance.now();
    tasks.getDetail(created.taskId);
    detailMs.push(performance.now() - t0);
  }

  // Idempotency stress
  for (let i = 0; i < 100; i += 1) {
    exec.scanLocation({
      taskId: created.taskId,
      scannedValue: locs[0]!.code,
      clientEventId: "idem-stress",
      deviceId: "dev-perf",
    });
  }

  const mem = process.memoryUsage();
  const results = {
    heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
    rssMB: Math.round(mem.rss / 1024 / 1024),
    scan_location_p95_ms: Number(percentile(locMs, 95).toFixed(2)),
    scan_product_p95_ms: Number(percentile(prodMs, 95).toFixed(2)),
    confirm_qty_p95_ms: Number(percentile(qtyMs, 95).toFixed(2)),
    task_detail_p95_ms: Number(percentile(detailMs, 95).toFixed(2)),
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  db.close();
}

main();
