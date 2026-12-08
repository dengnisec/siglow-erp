/**
 * Stage 16.2.1 — Quick Count large-scale performance harness.
 * Run: npm run test:perf:stocktake-quick
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openDatabase, type SqliteDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import {
  buildProductRevisionToken,
  emptyProductRevisionToken,
  StocktakeQuickService,
  StocktakeService,
  type QuickSummaryFilter,
} from "../src/services/stocktake/index.js";

const SEED = 20260719;
const PRODUCT_COUNT = 20_000;
const ENTRY_COUNT = 100_000;
const PAGE = 100;
const LOC_COUNT = 40;
const UNSCANNED_END = 2000;
const MATCH_END = 6000;
const SURPLUS_END = 8000;
const SHORTAGE_END = 10_000;
const FILLER_END = 18_000;
const UNEXPECTED_END = 19_000;
const HEAVY_IDX = 2500;
const HEAVY_EXTRA = 20_000;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stocktake-quick-perf-16.2.1.json");
const OUT_MD = path.join(ROOT, "docs", "stocktake-quick-perf-16.2.1.md");

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx]!;
}

function mem(label: string) {
  const m = process.memoryUsage();
  return {
    label,
    heapUsed: m.heapUsed,
    rss: m.rss,
    external: m.external,
    heapUsedMb: Number((m.heapUsed / 1024 / 1024).toFixed(2)),
    rssMb: Number((m.rss / 1024 / 1024).toFixed(2)),
    externalMb: Number((m.external / 1024 / 1024).toFixed(2)),
  };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
}

function refOf(i: number) {
  return `QC${String(i).padStart(5, "0")}`;
}
function barcodeOf(i: number) {
  return `805${String(i).padStart(10, "0")}`;
}

function explain(db: SqliteDatabase, sql: string, params: unknown[] = []) {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{
    detail: string;
  }>;
  const details = rows.map((r) => r.detail);
  const joined = details.join(" | ");
  return {
    sql,
    details,
    usesIndex: /USING (?:COVERING )?INDEX/i.test(joined),
    scan: /SCAN /i.test(joined),
    tempBTree: /TEMP B-TREE|USE TEMP B-TREE/i.test(joined),
  };
}

async function main(): Promise<void> {
  const report: Record<string, unknown> = {
    stage: "16.2.1",
    seed: SEED,
    productCount: PRODUCT_COUNT,
    entryCount: ENTRY_COUNT,
    machine: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      totalMemGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
    },
    sqlite: { journal_mode: "WAL", foreign_keys: "ON", busy_timeout_ms: 5000 },
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-qc-perf-"));
  const dbPath = path.join(dir, "perf.sqlite");
  report.dbPath = dbPath;
  const memories = [mem("before")];

  const db = openDatabase(dbPath);
  migrate(db);
  const stocktake = new StocktakeService(db);
  const quick = new StocktakeQuickService(db);
  const rand = mulberry32(SEED);
  const ts = new Date().toISOString();

  const wh = db
    .prepare(
      `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
       VALUES ('QCPERF', 'Quick Perf', NULL, ?, ?)`,
    )
    .run(ts, ts);
  const warehouseId = Number(wh.lastInsertRowid);
  const locationIds: number[] = [];
  const insertLoc = db.prepare(
    `INSERT INTO locations (
       warehouse_id, aisle, zone, level, position, location_code, status,
       remark, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
  );
  db.transaction(() => {
    for (let i = 0; i < LOC_COUNT; i += 1) {
      const aisle = String.fromCharCode(65 + (i % 8));
      const zone = (i % 5) + 1;
      const level = (i % 4) + 1;
      const position = i + 1;
      const r = insertLoc.run(
        warehouseId,
        aisle,
        zone,
        level,
        position,
        `${aisle}-${zone}-${level}-${position}`,
        ts,
        ts,
      );
      locationIds.push(Number(r.lastInsertRowid));
    }
  })();

  const insertProduct = db.prepare(
    `INSERT INTO products (reference, name, barcode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const insertPl = db.prepare(
    `INSERT INTO product_locations (
       product_id, location_id, quantity, batch_no, revision, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const productIds: number[] = new Array(PRODUCT_COUNT);
  const snapshotQty: number[] = new Array(PRODUCT_COUNT).fill(0);

  const tSeedProducts = performance.now();
  db.transaction(() => {
    for (let i = 0; i < PRODUCT_COUNT; i += 1) {
      const r = insertProduct.run(
        refOf(i),
        `Product ${i}`,
        barcodeOf(i),
        ts,
        ts,
      );
      const pid = Number(r.lastInsertRowid);
      productIds[i] = pid;
      if (i >= FILLER_END) continue;
      const relationCount = 1 + (i % 3);
      let total = 0;
      for (let rIdx = 0; rIdx < relationCount; rIdx += 1) {
        const loc = locationIds[(i + rIdx * 7) % locationIds.length]!;
        const qty = ((i + rIdx * 3) % 40) + 1;
        const batch =
          rIdx === 0 && i % 5 === 0
            ? null
            : rIdx === 1
              ? `B${(i % 97) + 1}`
              : i % 11 === 0
                ? null
                : `B${(i % 53) + 1}`;
        insertPl.run(pid, loc, qty, batch, 1 + (i % 5), ts, ts);
        total += qty;
      }
      snapshotQty[i] = total;
    }
  })();
  report.seedProductsMs = Math.round(performance.now() - tSeedProducts);
  report.productDistribution = {
    unscanned: UNSCANNED_END,
    match: MATCH_END - UNSCANNED_END,
    surplus: SURPLUS_END - MATCH_END,
    shortage: SHORTAGE_END - SURPLUS_END,
    fillerScanned: FILLER_END - SHORTAGE_END,
    unexpected: UNEXPECTED_END - FILLER_END,
    noStockUnscanned: PRODUCT_COUNT - UNEXPECTED_END,
  };

  const order = stocktake.createOrder({
    warehouseId,
    scopeType: "warehouse",
    countMode: "quick",
    remark: "Stage 16.2.1 perf",
  });
  const locIds = stocktake.resolveScopeLocationIds(order);

  const tRead = performance.now();
  const plRows = db
    .prepare(
      `SELECT product_id, location_id, batch_no, quantity, revision
       FROM product_locations
       WHERE location_id IN (${locIds.map(() => "?").join(",")})
       ORDER BY product_id, location_id, ifnull(batch_no, ''), id`,
    )
    .all(...locIds) as Array<{
    product_id: number;
    location_id: number;
    batch_no: string | null;
    quantity: number;
    revision: number;
  }>;
  const inventoryReadMs = performance.now() - tRead;

  const tGroup = performance.now();
  const byProduct = new Map<
    number,
    Array<{
      locationId: number;
      batchNo: string | null;
      quantity: number;
      revision: number;
    }>
  >();
  for (const row of plRows) {
    const list = byProduct.get(row.product_id) ?? [];
    list.push({
      locationId: row.location_id,
      batchNo: row.batch_no,
      quantity: row.quantity,
      revision: row.revision,
    });
    byProduct.set(row.product_id, list);
  }
  const groupMs = performance.now() - tGroup;

  const tHash = performance.now();
  for (const [, rels] of byProduct) buildProductRevisionToken(rels);
  const hashMs = performance.now() - tHash;

  const tStart = performance.now();
  quick.start(order.id);
  const startTxnMs = performance.now() - tStart;
  memories.push(mem("after_start_snapshot"));
  report.start = {
    inventoryReadMs: Number(inventoryReadMs.toFixed(2)),
    productGroupMs: Number(groupMs.toFixed(2)),
    sortAndSha256Ms: Number(hashMs.toFixed(2)),
    snapshotWriteAndTxnMs: Number(startTxnMs.toFixed(2)),
    snapshotProductCount: (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_quick_snapshot WHERE stocktake_order_id = ?`,
        )
        .get(order.id) as { c: number }
    ).c,
  };

  const tokenA = buildProductRevisionToken([
    { locationId: 1, batchNo: null, quantity: 5, revision: 2 },
    { locationId: 2, batchNo: "B1", quantity: 3, revision: 1 },
  ]);
  assert(
    tokenA ===
      buildProductRevisionToken([
        { locationId: 2, batchNo: "B1", quantity: 3, revision: 1 },
        { locationId: 1, batchNo: null, quantity: 5, revision: 2 },
      ]),
    "token sort stable",
  );
  assert(
    tokenA !==
      buildProductRevisionToken([
        { locationId: 1, batchNo: null, quantity: 4, revision: 2 },
        { locationId: 2, batchNo: "B1", quantity: 4, revision: 1 },
      ]),
    "ABA",
  );
  assert(
    tokenA !==
      buildProductRevisionToken([
        { locationId: 1, batchNo: null, quantity: 0, revision: 3 },
        { locationId: 2, batchNo: "B1", quantity: 8, revision: 2 },
      ]),
    "move",
  );
  assert(
    tokenA !==
      buildProductRevisionToken([
        { locationId: 1, batchNo: "BX", quantity: 5, revision: 2 },
        { locationId: 2, batchNo: "B1", quantity: 3, revision: 1 },
      ]),
    "batch",
  );
  assert(emptyProductRevisionToken().length === 64, "empty token");

  type Plan = { idx: number; qty: number; voided: boolean; scannedAt: string };
  const plans: Plan[] = [];
  const countedActive = new Map<number, number>();
  function pushPlan(idx: number, qty: number, voided = false) {
    plans.push({
      idx,
      qty,
      voided,
      scannedAt: new Date(
        Date.UTC(
          2026,
          6,
          1 + (plans.length % 28),
          plans.length % 24,
          plans.length % 60,
          0,
        ),
      ).toISOString(),
    });
    if (!voided) countedActive.set(idx, (countedActive.get(idx) ?? 0) + qty);
  }

  for (let i = UNSCANNED_END; i < MATCH_END; i += 1) {
    pushPlan(i, Math.max(1, snapshotQty[i]!));
  }
  for (let i = MATCH_END; i < SURPLUS_END; i += 1) {
    pushPlan(i, snapshotQty[i]! + 5 + (i % 7));
  }
  for (let i = SURPLUS_END; i < SHORTAGE_END; i += 1) {
    pushPlan(i, Math.max(1, snapshotQty[i]! - 3 - (i % 5)));
  }
  for (let i = SHORTAGE_END; i < FILLER_END; i += 1) {
    pushPlan(i, Math.max(1, snapshotQty[i]!));
  }
  for (let i = FILLER_END; i < UNEXPECTED_END; i += 1) {
    pushPlan(i, 2 + (i % 4));
  }
  for (let k = 0; k < HEAVY_EXTRA; k += 1) pushPlan(HEAVY_IDX, 1);
  while (plans.length < ENTRY_COUNT) {
    pushPlan(
      SHORTAGE_END + Math.floor(rand() * (FILLER_END - SHORTAGE_END)),
      1,
    );
  }
  assert(plans.length === ENTRY_COUNT, `plans=${plans.length}`);

  let voidedPlanCount = 0;
  for (let i = 0; i < plans.length; i += 1) {
    if (i % 20 !== 0) continue;
    const p = plans[i]!;
    // Only void filler-range entries so status buckets stay stable.
    if (p.idx < SHORTAGE_END || p.idx >= FILLER_END || p.idx === HEAVY_IDX) {
      continue;
    }
    if (p.voided) continue;
    p.voided = true;
    countedActive.set(
      p.idx,
      Math.max(0, (countedActive.get(p.idx) ?? 0) - p.qty),
    );
    voidedPlanCount += 1;
  }

  const insertEntry = db.prepare(
    `INSERT INTO stocktake_quick_entries (
       stocktake_order_id, product_id, barcode, quantity,
       scanned_at, created_by, device_ref, remark,
       voided_at, voided_by, void_reason, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
  );
  const tEntries = performance.now();
  db.transaction(() => {
    for (const p of plans) {
      insertEntry.run(
        order.id,
        productIds[p.idx],
        barcodeOf(p.idx),
        p.qty,
        p.scannedAt,
        p.idx % 3 === 0 ? "op-a" : "op-b",
        p.voided ? p.scannedAt : null,
        p.voided ? "perf-void" : null,
        p.voided ? "seed void" : null,
        ts,
      );
    }
  })();
  report.seedEntriesMs = Math.round(performance.now() - tEntries);
  memories.push(mem("after_100k_entries"));
  report.entryDistribution = {
    total: ENTRY_COUNT,
    voided: voidedPlanCount,
    heavyExtraEntries: HEAVY_EXTRA,
    heavyIdx: HEAVY_IDX,
  };

  const entryTotal = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM stocktake_quick_entries WHERE stocktake_order_id = ?`,
      )
      .get(order.id) as { c: number }
  ).c;
  assert(entryTotal === ENTRY_COUNT, `entries ${entryTotal}`);
  const voidedDb = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM stocktake_quick_entries
         WHERE stocktake_order_id = ? AND voided_at IS NOT NULL`,
      )
      .get(order.id) as { c: number }
  ).c;
  assert(voidedDb === voidedPlanCount, `voided ${voidedDb}`);
  const heavyAcc = (
    db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) AS q FROM stocktake_quick_entries
         WHERE stocktake_order_id = ? AND product_id = ? AND voided_at IS NULL`,
      )
      .get(order.id, productIds[HEAVY_IDX]) as { q: number }
  ).q;
  assert(heavyAcc === countedActive.get(HEAVY_IDX), `heavy ${heavyAcc}`);

  const tOverview = performance.now();
  const overview = quick.getOverview(order.id);
  report.overviewMs = Number((performance.now() - tOverview).toFixed(2));
  memories.push(mem("after_summary_query"));
  assert(overview.entryCount === ENTRY_COUNT, "entryCount");
  assert(
    overview.unscannedProductCount === UNSCANNED_END,
    `unscanned ${overview.unscannedProductCount}`,
  );
  assert(
    overview.unexpectedCount === UNEXPECTED_END - FILLER_END,
    `unexpected ${overview.unexpectedCount}`,
  );
  assert(overview.matchCount >= 1, "match");
  assert(overview.surplusCount >= 1, "surplus");
  assert(overview.shortageCount >= 1, "shortage");
  assert(overview.changedCount === 0, "changed");
  assert(
    overview.needsReviewCount >=
      overview.surplusCount + overview.shortageCount,
    "needs_review",
  );
  report.correctness = {
    entryCount: overview.entryCount,
    voidedCount: voidedDb,
    heavyBarcodeAccumulated: heavyAcc,
    matchCount: overview.matchCount,
    surplusCount: overview.surplusCount,
    shortageCount: overview.shortageCount,
    unscannedCount: overview.unscannedProductCount,
    unexpectedCount: overview.unexpectedCount,
    changedCount: overview.changedCount,
    needsReviewCount: overview.needsReviewCount,
    productCount: overview.productCount,
  };

  const scanSamples: number[] = [];
  quick.scan({ orderId: order.id, barcode: barcodeOf(12_000), quantity: 1 });
  const t1k = performance.now();
  for (let i = 0; i < 1000; i += 1) {
    const t0 = performance.now();
    quick.scan({
      orderId: order.id,
      barcode: barcodeOf(12_000 + (i % 50)),
      quantity: 1,
    });
    scanSamples.push(performance.now() - t0);
  }
  const scan1kMs = performance.now() - t1k;
  scanSamples.sort((a, b) => a - b);
  report.scan_1k = {
    totalMs: Number(scan1kMs.toFixed(2)),
    avgMs: Number((scan1kMs / 1000).toFixed(4)),
    p50Ms: Number(percentile(scanSamples, 50).toFixed(4)),
    p95Ms: Number(percentile(scanSamples, 95).toFixed(4)),
    p99Ms: Number(percentile(scanSamples, 99).toFixed(4)),
  };
  report.scan_single = {
    p50Ms: (report.scan_1k as { p50Ms: number }).p50Ms,
    p95Ms: (report.scan_1k as { p95Ms: number }).p95Ms,
    p99Ms: (report.scan_1k as { p99Ms: number }).p99Ms,
    sampleSize: 1000,
  };

  const heavyBarcode = barcodeOf(HEAVY_IDX);
  const before10k = (
    db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) AS q FROM stocktake_quick_entries
         WHERE stocktake_order_id = ? AND product_id = ? AND voided_at IS NULL`,
      )
      .get(order.id, productIds[HEAVY_IDX]) as { q: number }
  ).q;
  const t10k = performance.now();
  let lastAcc = 0;
  for (let i = 0; i < 10_000; i += 1) {
    lastAcc = quick.scan({
      orderId: order.id,
      barcode: heavyBarcode,
      quantity: 1,
    }).accumulatedQuantity;
  }
  const scan10kMs = performance.now() - t10k;
  const after10k = (
    db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) AS q FROM stocktake_quick_entries
         WHERE stocktake_order_id = ? AND product_id = ? AND voided_at IS NULL`,
      )
      .get(order.id, productIds[HEAVY_IDX]) as { q: number }
  ).q;
  assert(after10k === before10k + 10_000, "10k accumulate");
  assert(lastAcc === after10k, "returned accumulate");
  report.scan_same_barcode_10k = {
    totalMs: Number(scan10kMs.toFixed(2)),
    avgMs: Number((scan10kMs / 10_000).toFixed(4)),
    finalAccumulated: after10k,
    entryCountForProduct: (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_quick_entries
           WHERE stocktake_order_id = ? AND product_id = ?`,
        )
        .get(order.id, productIds[HEAVY_IDX]) as { c: number }
    ).c,
  };

  const currentEntries = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM stocktake_quick_entries WHERE stocktake_order_id = ?`,
      )
      .get(order.id) as { c: number }
  ).c;
  function timeEntries(
    label: string,
    input: Parameters<StocktakeQuickService["listEntriesPage"]>[0],
  ) {
    const tAll = performance.now();
    const page = quick.listEntriesPage(input);
    const serviceMs = performance.now() - tAll;
    assert(page.rows.length <= PAGE, `${label} page`);
    return {
      label,
      serviceMs: Number(serviceMs.toFixed(2)),
      rows: page.rows.length,
      totalRows: page.totalRows,
      page: page.page,
      pageCount: page.pageCount,
    };
  }
  const midPage = Math.max(1, Math.ceil(currentEntries / PAGE / 2));
  const lastPage = Math.ceil(currentEntries / PAGE);
  report.entriesPagination = [
    timeEntries("first", { orderId: order.id, page: 1, pageSize: PAGE }),
    timeEntries("middle", { orderId: order.id, page: midPage, pageSize: PAGE }),
    timeEntries("last", { orderId: order.id, page: lastPage, pageSize: PAGE }),
    timeEntries("barcode", {
      orderId: order.id,
      page: 1,
      pageSize: PAGE,
      barcode: heavyBarcode,
    }),
    timeEntries("reference", {
      orderId: order.id,
      page: 1,
      pageSize: PAGE,
      reference: refOf(HEAVY_IDX),
    }),
    timeEntries("time_range", {
      orderId: order.id,
      page: 1,
      pageSize: PAGE,
      scannedFrom: "2026-07-10T00:00:00.000Z",
      scannedTo: "2026-07-20T23:59:59.999Z",
    }),
    timeEntries("active", {
      orderId: order.id,
      page: 1,
      pageSize: PAGE,
      voided: "active",
    }),
    timeEntries("voided", {
      orderId: order.id,
      page: 1,
      pageSize: PAGE,
      voided: "voided",
    }),
    timeEntries("combo", {
      orderId: order.id,
      page: 1,
      pageSize: PAGE,
      voided: "active",
      scannedFrom: "2026-07-01T00:00:00.000Z",
      barcode: barcodeOf(12_345),
    }),
  ];
  {
    const tC = performance.now();
    const c = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_quick_entries e
           JOIN products p ON p.id = e.product_id WHERE e.stocktake_order_id = ?`,
        )
        .get(order.id) as { c: number }
    ).c;
    const countMs = performance.now() - tC;
    const tR = performance.now();
    db.prepare(
      `SELECT e.*, p.reference AS product_reference, p.name AS product_name,
              p.barcode AS product_barcode
       FROM stocktake_quick_entries e JOIN products p ON p.id = e.product_id
       WHERE e.stocktake_order_id = ?
       ORDER BY e.scanned_at DESC, e.id DESC LIMIT ? OFFSET ?`,
    ).all(order.id, PAGE, 0);
    report.entriesPaginationSplit = {
      firstPageCountMs: Number(countMs.toFixed(2)),
      firstPageRowsMs: Number((performance.now() - tR).toFixed(2)),
      count: c,
    };
  }

  const filters: QuickSummaryFilter[] = [
    "all",
    "scanned",
    "unscanned",
    "match",
    "surplus",
    "shortage",
    "unexpected",
    "changed_during_count",
    "needs_review",
  ];
  const summaryPerf: Record<string, unknown> = {};
  for (const filter of filters) {
    const tAgg = performance.now();
    const first = quick.listSummaryPage({
      orderId: order.id,
      page: 1,
      pageSize: PAGE,
      filter,
    });
    const firstMs = performance.now() - tAgg;
    const mid = Math.max(1, Math.ceil(first.pageCount / 2));
    const tMid = performance.now();
    const middle = quick.listSummaryPage({
      orderId: order.id,
      page: mid,
      pageSize: PAGE,
      filter,
    });
    const midMs = performance.now() - tMid;
    assert(first.rows.length <= PAGE, `summary ${filter}`);
    summaryPerf[filter] = {
      filteredTotal: first.filteredTotal,
      firstPageMs: Number(firstMs.toFixed(2)),
      midPageMs: Number(midMs.toFixed(2)),
      totalMs: Number((firstMs + midMs).toFixed(2)),
      firstRows: first.rows.length,
      midRows: middle.rows.length,
    };
  }
  report.summaryFilters = summaryPerf;

  function mutateProducts(n: number, offset: number) {
    const update = db.prepare(
      `UPDATE product_locations
       SET quantity = quantity + 1, revision = revision + 1, updated_at = ?
       WHERE product_id = ?`,
    );
    db.transaction(() => {
      for (let i = 0; i < n; i += 1) {
        update.run(new Date().toISOString(), productIds[offset + i]!);
      }
    })();
  }

  function measureReview(label: string, changeN: number, offset: number) {
    if (changeN > 0) mutateProducts(changeN, offset);
    const tLive = performance.now();
    const live = db
      .prepare(
        `SELECT product_id, location_id, batch_no, quantity, revision
         FROM product_locations
         WHERE location_id IN (${locIds.map(() => "?").join(",")})`,
      )
      .all(...locIds) as Array<{
      product_id: number;
      location_id: number;
      batch_no: string | null;
      quantity: number;
      revision: number;
    }>;
    const liveMs = performance.now() - tLive;
    const tTok = performance.now();
    const by = new Map<
      number,
      Array<{
        locationId: number;
        batchNo: string | null;
        quantity: number;
        revision: number;
      }>
    >();
    for (const row of live) {
      const list = by.get(row.product_id) ?? [];
      list.push({
        locationId: row.location_id,
        batchNo: row.batch_no,
        quantity: row.quantity,
        revision: row.revision,
      });
      by.set(row.product_id, list);
    }
    const snaps = db
      .prepare(
        `SELECT product_id, snapshot_revision_token
         FROM stocktake_quick_snapshot WHERE stocktake_order_id = ?`,
      )
      .all(order.id) as Array<{
      product_id: number;
      snapshot_revision_token: string;
    }>;
    let changed = 0;
    for (const s of snaps) {
      const rel = by.get(s.product_id) ?? [];
      const tok =
        rel.length === 0
          ? emptyProductRevisionToken()
          : buildProductRevisionToken(rel);
      if (tok !== s.snapshot_revision_token) changed += 1;
    }
    const tokMs = performance.now() - tTok;
    if (stocktake.getOrder(order.id)!.status !== "counting") {
      db.prepare(`UPDATE stocktake_orders SET status = 'counting' WHERE id = ?`).run(
        order.id,
      );
    }
    const tEnter = performance.now();
    quick.enterReview(order.id);
    const ov = quick.getOverview(order.id);
    const enterMs = performance.now() - tEnter;
    db.prepare(`UPDATE stocktake_orders SET status = 'counting' WHERE id = ?`).run(
      order.id,
    );
    return {
      label,
      changeN,
      liveReadMs: Number(liveMs.toFixed(2)),
      tokenRecomputeAndCompareMs: Number(tokMs.toFixed(2)),
      enterReviewPlusOverviewMs: Number(enterMs.toFixed(2)),
      changedDetected: changed,
      overviewChangedCount: ov.changedCount,
    };
  }

  const review0 = measureReview("changes_0", 0, 0);
  assert(review0.changedDetected === 0, `0 got ${review0.changedDetected}`);
  const review100 = measureReview("changes_100", 100, 0);
  assert(review100.changedDetected === 100, `100 got ${review100.changedDetected}`);
  const review2000 = measureReview("changes_2000", 2000, 100);
  assert(
    review2000.changedDetected === 2100,
    `2100 got ${review2000.changedDetected}`,
  );
  report.reviewTokens = { review0, review100, review2000 };
  memories.push(mem("after_enter_review"));

  report.explainQueryPlan = [
    explain(
      db,
      `SELECT e.* FROM stocktake_quick_entries e
       WHERE e.stocktake_order_id = ?
       ORDER BY e.scanned_at DESC, e.id DESC LIMIT 100 OFFSET 0`,
      [order.id],
    ),
    explain(
      db,
      `SELECT product_id, COALESCE(SUM(quantity), 0) AS q
       FROM stocktake_quick_entries
       WHERE stocktake_order_id = ? AND voided_at IS NULL
       GROUP BY product_id`,
      [order.id],
    ),
    explain(
      db,
      `SELECT COALESCE(SUM(quantity), 0) AS q FROM stocktake_quick_entries
       WHERE stocktake_order_id = ? AND product_id = ? AND voided_at IS NULL`,
      [order.id, productIds[HEAVY_IDX]],
    ),
    explain(
      db,
      `SELECT e.* FROM stocktake_quick_entries e
       WHERE e.stocktake_order_id = ? AND e.barcode = ?
       ORDER BY e.scanned_at DESC LIMIT 100`,
      [order.id, heavyBarcode],
    ),
    explain(
      db,
      `SELECT s.* FROM stocktake_quick_snapshot s WHERE s.stocktake_order_id = ?`,
      [order.id],
    ),
    explain(
      db,
      `SELECT product_id, location_id, batch_no, quantity, revision
       FROM product_locations WHERE location_id = ?`,
      [locationIds[0]],
    ),
  ];

  const rollback: Record<string, unknown> = {};
  {
    const o2 = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
      countMode: "quick",
      remark: "rollback-start",
    });
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_fail_snapshot
      AFTER INSERT ON stocktake_quick_snapshot
      WHEN (SELECT COUNT(*) FROM stocktake_quick_snapshot
            WHERE stocktake_order_id = NEW.stocktake_order_id) > 50
      BEGIN SELECT RAISE(ABORT, 'PERF_START_FAIL'); END;
    `);
    let failed = false;
    try {
      quick.start(o2.id);
    } catch {
      failed = true;
    }
    db.exec(`DROP TRIGGER IF EXISTS trg_fail_snapshot`);
    const snapLeft = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_quick_snapshot WHERE stocktake_order_id = ?`,
        )
        .get(o2.id) as { c: number }
    ).c;
    const status = stocktake.getOrder(o2.id)!.status;
    assert(failed && snapLeft === 0 && status === "draft", "start rollback");
    rollback.startMidFail = { failed, snapLeft, status };
  }
  {
    const before = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_quick_entries WHERE stocktake_order_id = ?`,
        )
        .get(order.id) as { c: number }
    ).c;
    let failed = false;
    try {
      quick.scan({
        orderId: order.id,
        barcode: "NO_SUCH_BARCODE_XYZ",
        quantity: 1,
      });
    } catch {
      failed = true;
    }
    const after = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_quick_entries WHERE stocktake_order_id = ?`,
        )
        .get(order.id) as { c: number }
    ).c;
    assert(failed && after === before, "scan fail");
    rollback.scanFail = { failed, before, after };
  }
  {
    db.prepare(`UPDATE stocktake_orders SET status = 'draft' WHERE id = ?`).run(
      order.id,
    );
    let failed = false;
    try {
      quick.enterReview(order.id);
    } catch {
      failed = true;
    }
    const status = stocktake.getOrder(order.id)!.status;
    assert(failed && status === "draft", "enter-review fail");
    db.prepare(`UPDATE stocktake_orders SET status = 'counting' WHERE id = ?`).run(
      order.id,
    );
    rollback.enterReviewFail = { failed, status };
  }
  {
    db.prepare(`UPDATE stocktake_orders SET status = 'review' WHERE id = ?`).run(
      order.id,
    );
    const beforeOrders = (
      db.prepare(`SELECT COUNT(*) AS c FROM stocktake_orders`).get() as {
        c: number;
      }
    ).c;
    let failed = false;
    try {
      quick.createDetailedReview({ quickOrderId: order.id, productIds: [] });
    } catch {
      failed = true;
    }
    const afterOrders = (
      db.prepare(`SELECT COUNT(*) AS c FROM stocktake_orders`).get() as {
        c: number;
      }
    ).c;
    assert(failed && afterOrders === beforeOrders, "empty products no orphan");
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_fail_items
      AFTER INSERT ON stocktake_items
      WHEN (SELECT COUNT(*) FROM stocktake_items
            WHERE stocktake_order_id = NEW.stocktake_order_id) > 3
      BEGIN SELECT RAISE(ABORT, 'PERF_DETAILED_FAIL'); END;
    `);
    const before2 = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_orders WHERE source_type = 'quick_stocktake'`,
        )
        .get() as { c: number }
    ).c;
    failed = false;
    try {
      quick.createDetailedReview({
        quickOrderId: order.id,
        productIds: productIds.slice(2000, 2100),
      });
    } catch {
      failed = true;
    }
    db.exec(`DROP TRIGGER IF EXISTS trg_fail_items`);
    const after2 = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_orders WHERE source_type = 'quick_stocktake'`,
        )
        .get() as { c: number }
    ).c;
    assert(failed && after2 === before2, "orphan cleaned");
    rollback.createDetailedReviewFail = {
      emptyProductsOk: true,
      midFailCleaned: true,
    };
  }
  report.rollback = rollback;

  if (typeof global.gc === "function") global.gc();
  memories.push(mem("after_gc"));
  report.memory = memories;
  report.needsSummaryCache =
    "No for v1 — 20k summary rebuild in Main OK; Renderer page ≤100. Revisit if firstPageMs >> 2s.";
  report.indexesAdded = [
    "021_stocktake_quick_performance_indexes",
    "ix_stocktake_quick_entries_order_barcode",
    "ix_stocktake_quick_entries_order_barcode_scanned",
    "ix_stocktake_quick_entries_order_product_active",
    "ix_stocktake_quick_entries_order_void_scanned",
    "ix_product_locations_location_product",
  ];
  report.noteMigrationId =
    "Requested 011_... but 011 is mobile; shipped as 021_stocktake_quick_performance_indexes";

  fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");
  fs.writeFileSync(
    OUT_MD,
    `# Stage 16.2.1 Quick Count Performance Report

Generated: ${new Date().toISOString()}

Companion JSON: \`docs/stocktake-quick-perf-16.2.1.json\`

## Machine / SQLite
\`\`\`json
${JSON.stringify({ machine: report.machine, sqlite: report.sqlite }, null, 2)}
\`\`\`

## Data / Scan / Entries / Summary / Start-Review / EXPLAIN / Memory / Correctness / Rollback
Full numbers are in the JSON file. Key commands:

\`\`\`bash
npm run test:perf:stocktake-quick
\`\`\`

Migration: **021_stocktake_quick_performance_indexes** (011 already used by mobile).
`,
    "utf8",
  );

  console.info("[perf:stocktake-quick] OK");
  console.info(
    JSON.stringify(
      {
        scan_1k: report.scan_1k,
        scan_10k: report.scan_same_barcode_10k,
        start: report.start,
        overviewMs: report.overviewMs,
        summary_all_first: (summaryPerf.all as { firstPageMs: number })
          .firstPageMs,
        outJson: OUT_JSON,
        outMd: OUT_MD,
      },
      null,
      2,
    ),
  );

  db.close();
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
