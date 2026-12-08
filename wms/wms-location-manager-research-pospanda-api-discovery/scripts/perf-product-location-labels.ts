/**
 * Stage 17 perf: 20k product-location rows + resolve + PDF sizes.
 * Run: npx tsx scripts/perf-product-location-labels.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import {
  LabelPrintService,
  ProductLocationLabelService,
  LABEL_TEMPLATE_IDS,
  DEFAULT_LABEL_LAYOUT_OPTIONS,
  DEFAULT_SHEET_LAYOUT,
  mmToPt,
  type LabelJobConfig,
} from "../src/services/printing/index.js";

const N = 20_000;

function mem() {
  const m = process.memoryUsage();
  return {
    heapUsedMb: Number((m.heapUsed / 1024 / 1024).toFixed(2)),
    rssMb: Number((m.rss / 1024 / 1024).toFixed(2)),
  };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-pl-perf-"));
  const dbPath = path.join(dir, "perf.sqlite");
  const db = openDatabase(dbPath);
  migrate(db);
  const ts = new Date().toISOString();
  const wh = Number(
    db
      .prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at) VALUES ('PL','PL',NULL,?,?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );
  const loc = Number(
    db
      .prepare(
        `INSERT INTO locations (warehouse_id, aisle, zone, level, position, location_code, status, remark, created_at, updated_at)
         VALUES (?, 'A', 1, 1, 1, 'A-1-1-1', 'active', NULL, ?, ?)`,
      )
      .run(wh, ts, ts).lastInsertRowid,
  );

  const insP = db.prepare(
    `INSERT INTO products (reference, name, barcode, created_at, updated_at) VALUES (?,?,?,?,?)`,
  );
  const insPl = db.prepare(
    `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
     VALUES (?, ?, ?, NULL, 1, ?, ?)`,
  );
  const tSeed = performance.now();
  db.transaction(() => {
    for (let i = 0; i < N; i += 1) {
      const r = insP.run(
        `PL${String(i).padStart(5, "0")}`,
        `Item ${i}`,
        `805${String(i).padStart(10, "0")}`,
        ts,
        ts,
      );
      insPl.run(Number(r.lastInsertRowid), loc, (i % 20) + 1, ts, ts);
    }
  })();
  console.info("seedMs", Math.round(performance.now() - tSeed), mem());

  const pl = new ProductLocationLabelService(db);
  const print = new LabelPrintService(db);

  const pageCases = [
    { page: 1, label: "first" },
    { page: 100, label: "mid" },
    { page: 200, label: "last" },
  ];
  for (const c of pageCases) {
    const t0 = performance.now();
    const page = pl.listItemsPage({ page: c.page, pageSize: 100 });
    console.info(`page_${c.label}`, {
      ms: Number((performance.now() - t0).toFixed(2)),
      rows: page.rows.length,
      total: page.totalRows,
    });
  }

  for (const q of ["PL00001", "8050000000001", "Item 9"]) {
    const t0 = performance.now();
    pl.listItemsPage({ filter: { query: q }, page: 1, pageSize: 100 });
    console.info("search", q, Number((performance.now() - t0).toFixed(2)));
  }

  for (const n of [50, 500, 5000]) {
    const page = pl.listItemsPage({ page: 1, pageSize: Math.min(500, n) });
    const keys = page.rows.slice(0, Math.min(page.rows.length, n)).map((r) => r.key);
    // for 5000 need resolve allFiltered
    const t0 = performance.now();
    if (n >= 5000) {
      const res = pl.resolveSelection({
        mode: "allFiltered",
        filterSnapshot: { activeOnly: true, includeZeroQty: false },
        excludedKeys: [],
      });
      console.info("resolve_allFiltered", {
        ms: Number((performance.now() - t0).toFixed(2)),
        count: res.selectionCount,
      });
    } else {
      const res = pl.resolveSelection({
        mode: "explicit",
        includedKeys: keys.slice(0, n),
      });
      console.info(`resolve_${n}`, {
        ms: Number((performance.now() - t0).toFixed(2)),
        count: res.selectionCount,
      });
    }
  }

  const small = pl.expandQueue({
    selection: {
      mode: "explicit",
      includedKeys: pl
        .listItemsPage({ page: 1, pageSize: 100 })
        .rows.slice(0, 10)
        .map((r) => r.key),
    },
    defaultQuantity: 10,
  });
  const config: LabelJobConfig = {
    labelKind: "product_location",
    templateId: LABEL_TEMPLATE_IDS.PRODUCT_LOCATION_STANDARD_V1,
    pageMode: "single_label",
    size: {
      widthMm: 50,
      heightMm: 30,
      orientation: "portrait",
      marginMm: 2,
    },
    a4: DEFAULT_SHEET_LAYOUT,
    selection: { productIds: [1] },
    layout: DEFAULT_LABEL_LAYOUT_OPTIONS,
  };

  for (const count of [100, 1000]) {
    const labels = small.labels.slice(0, Math.min(count, small.labels.length));
    // pad by repeating
    const padded = [];
    while (padded.length < count) padded.push(...labels);
    const use = padded.slice(0, count);
    const t0 = performance.now();
    const built = await print.buildPrintHtmlFromLabels(use, {
      ...config,
      size: { widthMm: 100, heightMm: 50, orientation: "portrait", marginMm: 2 },
    });
    const ms = performance.now() - t0;
    const expectedPtW = mmToPt(100);
    const expectedPtH = mmToPt(50);
    console.info(`pdf_${count}`, {
      ms: Number(ms.toFixed(2)),
      pages: built.estimate.pageCount,
      pageWidthMm: built.pageWidthMm,
      pageHeightMm: built.pageHeightMm,
      mediaBoxOk:
        Math.abs(built.pageWidthMm - 100) <= 0.5 &&
        Math.abs(built.pageHeightMm - 50) <= 0.5,
      expectedPtW: Number(expectedPtW.toFixed(3)),
      expectedPtH: Number(expectedPtH.toFixed(3)),
      mem: mem(),
    });
  }

  // Physical sizes 50x30, 70x40, 100x50
  for (const size of [
    { w: 50, h: 30 },
    { w: 70, h: 40 },
    { w: 100, h: 50 },
  ]) {
    const built = await print.buildPrintHtmlFromLabels(small.labels.slice(0, 1), {
      ...config,
      size: {
        widthMm: size.w,
        heightMm: size.h,
        orientation: "portrait",
        marginMm: 2,
      },
    });
    console.info("phys", size, {
      pageWidthMm: built.pageWidthMm,
      pageHeightMm: built.pageHeightMm,
      ok:
        Math.abs(built.pageWidthMm - size.w) <= 0.5 &&
        Math.abs(built.pageHeightMm - size.h) <= 0.5,
    });
  }

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
