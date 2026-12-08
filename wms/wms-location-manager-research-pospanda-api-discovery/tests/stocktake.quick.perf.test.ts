/**
 * Stage 16.2 quick-count performance smoke (real SQLite file).
 * Not a full 100k/20k gate — reports timings for CI-friendly smoke.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import {
  StocktakeQuickService,
  StocktakeService,
} from "../src/services/stocktake/index.js";

const tmpFiles: string[] = [];

afterEach(() => {
  for (const f of tmpFiles.splice(0)) {
    try {
      fs.unlinkSync(f);
    } catch {
      /* ignore */
    }
  }
});

function openTmp(): SqliteDatabase {
  const file = path.join(
    os.tmpdir(),
    `wms-quick-perf-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`,
  );
  tmpFiles.push(file);
  const db = openDatabase(file);
  migrate(db);
  return db;
}

describe("stocktake quick perf smoke", () => {
  it("handles 2k products snapshot + 5k scans + paged summary", () => {
    const db = openTmp();
    const warehouses = new WarehouseRepository(db);
    const locations = new LocationRepository(db);
    const products = new ProductRepository(db);
    const pls = new ProductLocationRepository(db);
    const stocktake = new StocktakeService(db);
    const quick = new StocktakeQuickService(db);

    const wh = warehouses.create({ code: "PERF", name: "Perf" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });

    const productCount = 2_000;
    const barcodes: string[] = [];
    for (let i = 0; i < productCount; i += 1) {
      const ref = `P${String(i).padStart(5, "0")}`;
      const barcode = `805${String(i).padStart(10, "0")}`;
      barcodes.push(barcode);
      const p = products.create({
        reference: ref,
        name: `Product ${i}`,
        barcode,
      });
      pls.create({
        product_id: p.id,
        location_id: loc.id,
        quantity: (i % 20) + 1,
      });
    }

    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });

    const t0 = Date.now();
    quick.start(order.id);
    const snapshotMs = Date.now() - t0;

    const scanN = 5_000;
    const t1 = Date.now();
    for (let i = 0; i < scanN; i += 1) {
      quick.scan({
        orderId: order.id,
        barcode: barcodes[i % barcodes.length]!,
        quantity: 1,
      });
    }
    const scanMs = Date.now() - t1;
    const avgScanMs = scanMs / scanN;

    const t2 = Date.now();
    const page = quick.listSummaryPage({
      orderId: order.id,
      page: 1,
      pageSize: 100,
      filter: "all",
    });
    const summaryMs = Date.now() - t2;

    const t3 = Date.now();
    quick.listEntriesPage({ orderId: order.id, page: 25, pageSize: 100 });
    const entriesMidMs = Date.now() - t3;

    console.info(
      `[quick-perf] products=${productCount} snapshotMs=${snapshotMs} scans=${scanN} scanTotalMs=${scanMs} avgScanMs=${avgScanMs.toFixed(3)} summaryMs=${summaryMs} entriesMidMs=${entriesMidMs} summaryRows=${page.filteredTotal}`,
    );

    expect(snapshotMs).toBeLessThan(15_000);
    expect(avgScanMs).toBeLessThan(50);
    expect(summaryMs).toBeLessThan(5_000);
    expect(page.rows.length).toBeLessThanOrEqual(100);
  }, 120_000);
});
