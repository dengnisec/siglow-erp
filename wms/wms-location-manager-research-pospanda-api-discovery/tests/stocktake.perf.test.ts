/**
 * Stage 16.1 — real file SQLite stocktake performance (20k rows).
 * Reports detailed timings via console.info for the completion report.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openDatabase,
  type SqliteDatabase,
} from "../src/db/index.js";
import { StocktakeService } from "../src/services/stocktake/StocktakeService.js";

const N = 20_000;
const PAGE = 100;

describe("Stocktake real SQLite 20k performance", () => {
  let dir: string;
  let dbPath: string;
  let db: SqliteDatabase;
  let stocktake: StocktakeService;
  let warehouseId: number;
  let locId: number;
  const report: Record<string, number | string> = {};

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-st-perf-"));
    dbPath = path.join(dir, "perf.sqlite");
    db = openDatabase(dbPath);
    stocktake = new StocktakeService(db);

    const ts = new Date().toISOString();
    const wh = db
      .prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
         VALUES ('PERF', 'Perf', NULL, ?, ?)`,
      )
      .run(ts, ts);
    warehouseId = Number(wh.lastInsertRowid);

    const loc = db
      .prepare(
        `INSERT INTO locations (
           warehouse_id, aisle, zone, level, position, location_code, status,
           remark, created_at, updated_at
         ) VALUES (?, 'P', 1, 1, 1, 'P-1-1-1', 'active', NULL, ?, ?)`,
      )
      .run(warehouseId, ts, ts);
    locId = Number(loc.lastInsertRowid);

    const insertProduct = db.prepare(
      `INSERT INTO products (reference, name, barcode, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?)`,
    );
    const insertPl = db.prepare(
      `INSERT INTO product_locations (
         product_id, location_id, quantity, batch_no, revision, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, 1, ?, ?)`,
    );

    const tSeed = Date.now();
    db.transaction(() => {
      for (let i = 0; i < N; i++) {
        const r = insertProduct.run(`PERF-${i}`, `Item ${i}`, ts, ts);
        insertPl.run(Number(r.lastInsertRowid), locId, (i % 50) + 1, ts, ts);
      }
    })();
    report.seedMs = Date.now() - tSeed;
    report.dbPath = dbPath;
  });

  afterAll(() => {
    db.close();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    console.info("[wms:stocktake:perf:report]", JSON.stringify(report, null, 2));
  });

  it(
    "measures snapshot query+insert, paging, summary, complete workloads",
    { timeout: 60_000 },
    () => {
    const memBefore = process.memoryUsage().heapUsed;

    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locId],
    });

    // --- Snapshot: split query vs insert using service start ---
    const tSnap = Date.now();
    stocktake.start(order.id);
    report.snapshotTotalMs = Date.now() - tSnap;
    expect(stocktake.getDetail(order.id)!.summary.totalItems).toBe(N);

    // Approximate insert count
    const itemCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_items WHERE stocktake_order_id = ?`,
        )
        .get(order.id) as { c: number }
    ).c;
    report.snapshotItems = itemCount;

    // Isolated query timing (re-read same scope)
    const tQ = Date.now();
    db.prepare(
      `SELECT pl.product_id, pl.location_id, pl.batch_no, pl.quantity, pl.revision
       FROM product_locations pl
       WHERE pl.location_id = ?`,
    ).all(locId);
    report.snapshotQueryMs = Date.now() - tQ;

    // --- Pagination ---
    const pageFilters = [
      "all",
      "uncounted",
      "surplus",
      "shortage",
    ] as const;
    for (const filter of pageFilters) {
      const t1 = Date.now();
      const first = stocktake.listItemsPage({
        orderId: order.id,
        page: 1,
        pageSize: PAGE,
        filter,
      });
      report[`page_${filter}_firstMs`] = Date.now() - t1;
      expect(first.rows.length).toBeLessThanOrEqual(PAGE);

      const mid = Math.max(1, Math.ceil(first.pageCount / 2));
      const t2 = Date.now();
      const middle = stocktake.listItemsPage({
        orderId: order.id,
        page: mid,
        pageSize: PAGE,
        filter,
      });
      report[`page_${filter}_midMs`] = Date.now() - t2;
      report[`page_${filter}_rows`] = middle.rows.length;
      expect(middle.rows.length).toBeLessThanOrEqual(PAGE);
    }
    report.rendererMaxRows = PAGE;

    // --- Summary ---
    const tSum = Date.now();
    const summary = stocktake.getDetail(order.id)!.summary;
    report.summaryMs = Date.now() - tSum;
    expect(summary.totalItems).toBe(N);

    // Fill all counts as match (no difference) for first complete scenario
    const fillMatch = db.prepare(
      `UPDATE stocktake_items
       SET counted_quantity = snapshot_quantity,
           difference_quantity = 0,
           counted_at = ?,
           updated_at = ?
       WHERE stocktake_order_id = ?`,
    );
    const ts = new Date().toISOString();
    fillMatch.run(ts, ts, order.id);
    stocktake.enterReview(order.id);

    const tConflict0 = Date.now();
    const conflicts0 = stocktake.findConflicts(order.id);
    report.complete_noDiff_conflictCheckMs = Date.now() - tConflict0;
    expect(conflicts0).toHaveLength(0);

    const revBefore = (
      db.prepare(`SELECT SUM(revision) AS s FROM product_locations`).get() as {
        s: number;
      }
    ).s;
    const txBefore = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
        .get() as { c: number }
    ).c;

    const tComplete0 = Date.now();
    const result0 = stocktake.complete(order.id);
    report.complete_noDiff_totalMs = Date.now() - tComplete0;
    expect(result0.outcome).toBe("completed");
    expect(result0.adjustedLines).toBe(0);
    report.complete_noDiff_adjusted = 0;
    report.complete_noDiff_revisionDelta =
      (
        db.prepare(`SELECT SUM(revision) AS s FROM product_locations`).get() as {
          s: number;
        }
      ).s - revBefore;
    report.complete_noDiff_txDelta =
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
          .get() as { c: number }
      ).c - txBefore;

    // --- Second order: 2000 differences ---
    const order2 = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locId],
    });
    stocktake.start(order2.id);
    db.prepare(
      `UPDATE stocktake_items
       SET counted_quantity = snapshot_quantity,
           difference_quantity = 0,
           counted_at = ?, updated_at = ?
       WHERE stocktake_order_id = ?`,
    ).run(ts, ts, order2.id);
    db.prepare(
      `UPDATE stocktake_items
       SET counted_quantity = snapshot_quantity + 1,
           difference_quantity = 1,
           counted_at = ?, updated_at = ?
       WHERE stocktake_order_id = ?
         AND id IN (
           SELECT id FROM stocktake_items
           WHERE stocktake_order_id = ?
           ORDER BY id LIMIT 2000
         )`,
    ).run(ts, ts, order2.id, order2.id);
    stocktake.enterReview(order2.id);

    const tC2 = Date.now();
    stocktake.findConflicts(order2.id);
    report.complete_2kDiff_conflictCheckMs = Date.now() - tC2;

    const rev2b = (
      db.prepare(`SELECT SUM(revision) AS s FROM product_locations`).get() as {
        s: number;
      }
    ).s;
    const tx2b = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
        .get() as { c: number }
    ).c;
    const tComplete2 = Date.now();
    const result2 = stocktake.complete(order2.id);
    report.complete_2kDiff_totalMs = Date.now() - tComplete2;
    expect(result2.outcome).toBe("completed");
    expect(result2.adjustedLines).toBe(2000);
    report.complete_2kDiff_adjusted = result2.adjustedLines ?? 0;
    report.complete_2kDiff_revisionDelta =
      (
        db.prepare(`SELECT SUM(revision) AS s FROM product_locations`).get() as {
          s: number;
        }
      ).s - rev2b;
    report.complete_2kDiff_txDelta =
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
          .get() as { c: number }
      ).c - tx2b;

    // --- Third order: all 20k differences ---
    const order3 = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locId],
    });
    stocktake.start(order3.id);
    db.prepare(
      `UPDATE stocktake_items
       SET counted_quantity = snapshot_quantity + 1,
           difference_quantity = 1,
           counted_at = ?, updated_at = ?
       WHERE stocktake_order_id = ?`,
    ).run(ts, ts, order3.id);
    stocktake.enterReview(order3.id);

    const tC3 = Date.now();
    stocktake.findConflicts(order3.id);
    report.complete_20kDiff_conflictCheckMs = Date.now() - tC3;

    const rev3b = (
      db.prepare(`SELECT SUM(revision) AS s FROM product_locations`).get() as {
        s: number;
      }
    ).s;
    const tx3b = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
        .get() as { c: number }
    ).c;
    const tComplete3 = Date.now();
    const result3 = stocktake.complete(order3.id);
    report.complete_20kDiff_totalMs = Date.now() - tComplete3;
    expect(result3.outcome).toBe("completed");
    expect(result3.adjustedLines).toBe(N);
    report.complete_20kDiff_adjusted = result3.adjustedLines ?? 0;
    report.complete_20kDiff_revisionDelta =
      (
        db.prepare(`SELECT SUM(revision) AS s FROM product_locations`).get() as {
          s: number;
        }
      ).s - rev3b;
    report.complete_20kDiff_txDelta =
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
          .get() as { c: number }
      ).c - tx3b;

    const memAfter = process.memoryUsage().heapUsed;
    report.heapDeltaMb = Number(
      ((memAfter - memBefore) / (1024 * 1024)).toFixed(2),
    );

    expect(report.snapshotTotalMs as number).toBeLessThan(30_000);
    expect(report.complete_20kDiff_totalMs as number).toBeLessThan(60_000);
  });
});
