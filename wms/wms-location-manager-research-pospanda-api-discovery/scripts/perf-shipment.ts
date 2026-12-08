/**
 * Stage 19.7 shipment confirmation micro-benchmark (dev only).
 */
import { performance } from "node:perf_hooks";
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
import { PickingExecutionService } from "../src/services/picking/PickingExecutionService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import { ShipmentConfirmationService } from "../src/services/shipment/index.js";

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

async function main() {
  const db = openMemoryDatabase();
  const core = new OutboundOrderCoreService(db);
  const allocation = new AllocationService(db);
  const routing = new RoutingService(db);
  const tasks = new PickingTaskService(db);
  const exec = new PickingExecutionService(db);
  const shipments = new ShipmentConfirmationService(db);

  const warehouses = new WarehouseRepository(db);
  const products = new ProductRepository(db);
  const locations = new LocationRepository(db);
  const productLocations = new ProductLocationRepository(db);

  const warehouseId = warehouses.create({ code: "WH-PERF", name: "Perf" }).id;
  const barcode = "BC-PERF";
  const productId = products.create({ reference: "PERF", name: "Perf", barcode }).id;
  const loc = locations.create({
    warehouse_id: warehouseId,
    aisle: "A",
    zone: 1,
    level: 1,
    position: 1,
    status: "active",
  });
  db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);
  productLocations.create({ product_id: productId, location_id: loc.id, quantity: 10_000, batch_no: "B" });

  const detail = core.createManual({
    warehouseId,
    lines: [{ productId, orderedQuantity: 100 }],
    createdBy: "perf",
  });
  const orderId = detail.order.id;
  core.setReady(orderId, "perf");
  allocation.commit({ orderId, strategyCode: "FIFO", allowPartial: false });
  routing.commit({ orderId, strategyCode: "LOCATION_SEQUENCE", actor: "perf" });

  const created = tasks.create({ outboundOrderId: orderId, actor: "perf" });
  tasks.assign({ taskId: created.taskId, operatorId: "op", operatorName: "Op", deviceId: "d1" });
  tasks.start(created.taskId, "perf");
  const td = tasks.getDetail(created.taskId);
  exec.scanLocation({
    taskId: created.taskId,
    scannedValue: String(td.stops[0]!.location_code_snapshot),
    clientEventId: "l",
    deviceId: "d1",
  });
  exec.scanProduct({
    taskId: created.taskId,
    scannedValue: barcode,
    clientEventId: "p",
    deviceId: "d1",
  });
  exec.confirmQuantity({
    taskId: created.taskId,
    itemId: Number(td.items[0]!.id),
    quantity: 100,
    clientEventId: "q",
    deviceId: "d1",
  });
  exec.completeStop(created.taskId);
  tasks.completeTask(created.taskId, "perf");

  const { shipmentId } = shipments.createDraft({ outboundOrderId: orderId });

  const previewSamples: number[] = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    shipments.preview(shipmentId, "perf");
    previewSamples.push(performance.now() - t0);
  }

  const preview = shipments.preview(shipmentId, "perf");
  const confirmSamples: number[] = [];
  const t0 = performance.now();
  shipments.confirm({
    shipmentId,
    idempotencyKey: "perf-1",
    snapshotToken: preview.snapshotToken,
    mode: "full",
    actor: "perf",
  });
  confirmSamples.push(performance.now() - t0);

  const detailSamples: number[] = [];
  for (let i = 0; i < 30; i++) {
    const t1 = performance.now();
    shipments.getDetail(shipmentId);
    detailSamples.push(performance.now() - t1);
  }

  const mem = process.memoryUsage();
  const report = {
    previewP95Ms: percentile(previewSamples, 95),
    confirmMs: confirmSamples[0],
    detailP95Ms: percentile(detailSamples, 95),
    heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
  };
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
