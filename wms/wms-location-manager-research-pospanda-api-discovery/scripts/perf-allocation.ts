/**
 * Stage 19.2 — allocation preview/commit micro-benchmark.
 * Run: npm run test:perf:allocation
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-19.2-allocation-perf.json");

const ORDER_COUNT = 50;
const LINES_PER_ORDER = 3;
const LOCATIONS = 20;

function main(): void {
  const db = openMemoryDatabase();
  const core = new OutboundOrderCoreService(db);
  const allocation = new AllocationService(db);
  const warehouses = new WarehouseRepository(db);
  const products = new ProductRepository(db);
  const locations = new LocationRepository(db);
  const productLocations = new ProductLocationRepository(db);

  const warehouseId = warehouses.create({ code: "WH1", name: "Perf" }).id;
  const productIds: number[] = [];
  for (let p = 0; p < 10; p += 1) {
    productIds.push(products.create({ reference: `P${p}`, name: `Product ${p}` }).id);
  }
  const locationIds: number[] = [];
  for (let i = 0; i < LOCATIONS; i += 1) {
    const locId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: i + 1,
      status: "active",
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'picking', picking_priority = ? WHERE id = ?`).run(i, locId);
    locationIds.push(locId);
    for (const productId of productIds) {
      const plId = productLocations.create({
        product_id: productId,
        location_id: locId,
        quantity: 100 + i,
      }).id;
      db.prepare(`UPDATE product_locations SET received_at = ? WHERE id = ?`).run(
        `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
        plId,
      );
    }
  }

  const orderIds: number[] = [];
  for (let o = 0; o < ORDER_COUNT; o += 1) {
    const detail = core.createManual({
      warehouseId,
      lines: Array.from({ length: LINES_PER_ORDER }, (_, li) => ({
        productId: productIds[li % productIds.length]!,
        orderedQuantity: 2 + (li % 4),
      })),
    });
    core.setReady(detail.order.id, "perf");
    orderIds.push(detail.order.id);
  }

  const previewMs: number[] = [];
  for (const orderId of orderIds) {
    const t0 = performance.now();
    allocation.preview(orderId, "COMPOSITE", false);
    previewMs.push(performance.now() - t0);
  }

  const commitMs: number[] = [];
  for (const orderId of orderIds) {
    const t0 = performance.now();
    allocation.commit({ orderId, strategyCode: "COMPOSITE", allowPartial: false, actor: "perf" });
    commitMs.push(performance.now() - t0);
  }

  previewMs.sort((a, b) => a - b);
  commitMs.sort((a, b) => a - b);
  const p = (arr: number[], pct: number) => arr[Math.min(arr.length - 1, Math.floor((pct / 100) * arr.length))]!;

  const report = {
    stage: "19.2",
    generatedAt: new Date().toISOString(),
    orders: ORDER_COUNT,
    linesPerOrder: LINES_PER_ORDER,
    locations: LOCATIONS,
    previewMs: { p50: p(previewMs, 50), p95: p(previewMs, 95), max: previewMs[previewMs.length - 1] },
    commitMs: { p50: p(commitMs, 50), p95: p(commitMs, 95), max: commitMs[commitMs.length - 1] },
  };

  fs.writeFileSync(OUT_JSON, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
  db.close();
}

main();
