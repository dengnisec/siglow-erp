/**
 * Stage 19.3 — routing preview/commit micro-benchmark.
 * Run: npm run test:perf:routing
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-19.3-routing-perf.json");

const STOP_COUNTS = [10, 100];
const NODE_COUNT = 500;
const EDGE_COUNT = 2000;

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx]!;
}

function main(): void {
  const db = openMemoryDatabase();
  const core = new OutboundOrderCoreService(db);
  const allocation = new AllocationService(db);
  const routing = new RoutingService(db);
  const warehouses = new WarehouseRepository(db);
  const products = new ProductRepository(db);
  const locations = new LocationRepository(db);
  const productLocations = new ProductLocationRepository(db);

  const warehouseId = warehouses.create({ code: "WH1", name: "Perf" }).id;
  const productId = products.create({ reference: "P1", name: "Product" }).id;
  const locationIds: number[] = [];
  for (let i = 0; i < 200; i += 1) {
    const locId = locations.create({
      warehouse_id: warehouseId,
      aisle: i % 2 === 0 ? "A" : "B",
      zone: (i % 5) + 1,
      level: 1,
      position: i + 1,
      status: "active",
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'picking', picking_priority = ? WHERE id = ?`).run(i % 10, locId);
    locationIds.push(locId);
    productLocations.create({ product_id: productId, location_id: locId, quantity: 50 });
  }

  const ts = new Date().toISOString();
  const insertNode = db.prepare(
    `INSERT INTO warehouse_route_nodes (
       warehouse_id, node_code, node_type, location_id, x, y, z, floor_no, sequence_hint,
       is_active, is_pickable, created_at, updated_at
     ) VALUES (?, ?, 'location', ?, ?, ?, 0, 0, ?, 1, 1, ?, ?)`,
  );
  const nodeIds: number[] = [];
  for (let i = 0; i < NODE_COUNT; i += 1) {
    const locId = locationIds[i % locationIds.length]!;
    const res = insertNode.run(warehouseId, `N${i}`, i < locationIds.length ? locId : null, i % 50, Math.floor(i / 50), i, ts, ts);
    nodeIds.push(Number(res.lastInsertRowid));
  }
  const insertEdge = db.prepare(
    `INSERT INTO warehouse_route_edges (
       warehouse_id, from_node_id, to_node_id, distance, travel_cost, direction, is_active, restriction_code, created_at, updated_at
     ) VALUES (?, ?, ?, NULL, 1, 'bidirectional', 1, NULL, ?, ?)`,
  );
  for (let i = 0; i < EDGE_COUNT; i += 1) {
    const from = nodeIds[i % nodeIds.length]!;
    const to = nodeIds[(i + 1) % nodeIds.length]!;
    insertEdge.run(warehouseId, from, to, ts, ts);
  }

  const mem = process.memoryUsage();
  const results: Record<string, unknown> = {
    nodeCount: NODE_COUNT,
    edgeCount: EDGE_COUNT,
    heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
    rssMB: Math.round(mem.rss / 1024 / 1024),
    cases: {} as Record<string, unknown>,
  };

  for (const stops of STOP_COUNTS) {
    const lines = Array.from({ length: Math.min(stops, locationIds.length) }, () => ({
      productId,
      orderedQuantity: 1,
    }));
    // Use one line per location via multiple orders? Better: one order many lines same product different forced by qty from many locations
    const detail = core.createManual({
      warehouseId,
      lines: lines.slice(0, Math.min(20, stops)).map(() => ({ productId, orderedQuantity: 1 })),
    });
    // Boost ordered qty so allocation spreads
    for (const item of detail.items) {
      db.prepare(`UPDATE outbound_order_items SET ordered_quantity = ? WHERE id = ?`).run(
        Math.ceil(stops / detail.items.length),
        item.id,
      );
    }
    core.setReady(detail.order.id, "perf");
    allocation.commit({ orderId: detail.order.id, strategyCode: "FIFO", allowPartial: true });

    const previewMs: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      routing.preview(detail.order.id, "LOCATION_SEQUENCE");
      previewMs.push(performance.now() - t0);
    }
    const commitMs: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const t0 = performance.now();
      routing.commit({
        orderId: detail.order.id,
        strategyCode: i % 2 === 0 ? "LOCATION_SEQUENCE" : "ZONE_AISLE",
        actor: "perf",
      });
      commitMs.push(performance.now() - t0);
    }

    (results.cases as Record<string, unknown>)[`stops_${stops}`] = {
      preview_p50_ms: Number(percentile(previewMs, 50).toFixed(2)),
      preview_p95_ms: Number(percentile(previewMs, 95).toFixed(2)),
      commit_p50_ms: Number(percentile(commitMs, 50).toFixed(2)),
      commit_p95_ms: Number(percentile(commitMs, 95).toFixed(2)),
    };
  }

  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  db.close();
}

main();
