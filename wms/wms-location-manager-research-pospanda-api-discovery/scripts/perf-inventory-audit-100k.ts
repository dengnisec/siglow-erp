/**
 * Stage 18.1: ~100k inventory_transactions query performance.
 * Run: npx tsx scripts/perf-inventory-audit-100k.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { InventoryAuditService } from "../src/services/inventoryAudit/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const N = 100_000;

function mem() {
  if (typeof global.gc === "function") global.gc();
  const m = process.memoryUsage();
  return {
    heapUsedMb: Number((m.heapUsed / 1024 / 1024).toFixed(2)),
    rssMb: Number((m.rss / 1024 / 1024).toFixed(2)),
  };
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Number(sorted[idx]!.toFixed(2));
}

function timed(fn: () => void, rounds = 5): { p50: number; p95: number; samples: number[] } {
  const samples: number[] = [];
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return { p50: percentile(samples, 50), p95: percentile(samples, 95), samples };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-audit-100k-"));
  const dbPath = path.join(dir, "audit.sqlite");
  const db = openDatabase(dbPath);
  migrate(db);
  const ts = new Date().toISOString();

  const wh = Number(
    db
      .prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at) VALUES ('A','A',NULL,?,?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );
  const locs: number[] = [];
  for (let i = 1; i <= 50; i += 1) {
    locs.push(
      Number(
        db
          .prepare(
            `INSERT INTO locations (
               warehouse_id, aisle, zone, level, position, location_code,
               status, remark, created_at, updated_at
             ) VALUES (?, 'A', 1, 1, ?, ?, 'active', NULL, ?, ?)`,
          )
          .run(wh, i, `A-01-01-${String(i).padStart(2, "0")}`, ts, ts)
          .lastInsertRowid,
      ),
    );
  }

  const productIds: number[] = [];
  db.transaction(() => {
    const insP = db.prepare(
      `INSERT INTO products (reference, name, barcode, created_at, updated_at) VALUES (?,?,?,?,?)`,
    );
    for (let i = 0; i < 10_000; i += 1) {
      productIds.push(
        Number(
          insP.run(
            `P${String(i).padStart(5, "0")}`,
            i % 2 === 0 ? `产品 ${i}` : `Prodotto ${i}`,
            `805${String(i).padStart(10, "0")}`,
            ts,
            ts,
          ).lastInsertRowid,
        ),
      );
    }
  })();

  const types = [
    "inbound",
    "outbound",
    "transfer_out",
    "transfer_in",
    "stocktake_adjustment",
    "initial_import",
    "manual_adjustment",
  ];
  const sources = [
    "inbound_order",
    "outbound_order",
    "transfer_order",
    "stocktake_order",
    "initial_inventory_import",
    "manual_adjustment",
  ];

  const tSeed = performance.now();
  const ins = db.prepare(
    `INSERT INTO inventory_transactions (
       product_id, location_id, batch_no, quantity_delta, quantity_after,
       source_type, source_ref, remark, created_at,
       transaction_no, transaction_type, warehouse_id,
       quantity_before, revision_before, revision_after,
       source_id, source_line_id, correlation_id,
       operator_id, operator_name_snapshot, device_ref, reason
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  db.transaction(() => {
    for (let i = 0; i < N; i += 1) {
      const productId = productIds[i % productIds.length]!;
      const locationId = locs[i % locs.length]!;
      const delta = i % 3 === 0 ? -((i % 5) + 1) : (i % 7) + 1;
      const before = Math.max(0, 20 + (i % 10));
      const after = before + delta;
      const day = `2026${String((i % 12) + 1).padStart(2, "0")}${String((i % 28) + 1).padStart(2, "0")}`;
      const created = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T10:00:00.000Z`;
      ins.run(
        productId,
        locationId,
        i % 4 === 0 ? null : `LOT-${i % 50}`,
        delta,
        after,
        sources[i % sources.length]!,
        `SRC-${i % 1000}`,
        null,
        created,
        `INVTX-${day}-${String(i + 1).padStart(6, "0")}`,
        types[i % types.length]!,
        wh,
        before,
        1,
        2,
        i % 100,
        i % 10,
        i % 200 === 0 ? `corr-${Math.floor(i / 2)}` : `corr-${i}`,
        `op-${i % 20}`,
        `Operator ${i % 20}`,
        i % 5 === 0 ? "PDA" : "Desktop",
        null,
      );
    }
  })();
  const seedMs = performance.now() - tSeed;

  const audit = new InventoryAuditService(db);
  const byRef = timed(() =>
    audit.listTransactionsPage(
      { allTime: true, productReference: "P00001" },
      1,
      100,
    ),
  );
  const byBarcode = timed(() =>
    audit.listTransactionsPage(
      { allTime: true, barcode: "8050000000001" },
      1,
      100,
    ),
  );
  const byCorr = timed(() =>
    audit.listTransactionsPage(
      { allTime: true, correlationId: "corr-0" },
      1,
      100,
    ),
  );
  const increases = timed(() =>
    audit.listTransactionsPage(
      { allTime: true, deltaSign: "increase" },
      1,
      100,
    ),
  );
  const firstPage = timed(() =>
    audit.listTransactionsPage({ allTime: true }, 1, 100),
  );
  const midPage = timed(() =>
    audit.listTransactionsPage({ allTime: true }, 500, 100),
  );
  const deepPage = timed(() =>
    audit.listTransactionsPage({ allTime: true }, 900, 100),
  );
  const lastPage = timed(() =>
    audit.listTransactionsPage({ allTime: true }, Math.ceil(N / 100), 100),
  );
  const events = timed(() =>
    audit.listEventsPage({ allTime: true }, 1, 100),
  );

  // Timeline with up to 10k rows for one relationship: seed dedicated
  const tlProduct = productIds[0]!;
  const tlLoc = locs[0]!;
  db.prepare(`DELETE FROM inventory_transactions WHERE product_id = ? AND location_id = ?`).run(
    tlProduct,
    tlLoc,
  );
  db.transaction(() => {
    let qty = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const delta = 1;
      const before = qty;
      qty += delta;
      ins.run(
        tlProduct,
        tlLoc,
        null,
        delta,
        qty,
        "inbound_order",
        `TL-${i}`,
        null,
        `2025-01-01T${String(Math.floor(i / 3600)).padStart(2, "0")}:${String(Math.floor((i % 3600) / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
        `INVTX-TL-${String(i + 1).padStart(6, "0")}`,
        "inbound",
        wh,
        before,
        i,
        i + 1,
        null,
        null,
        `tl-corr`,
        "op-1",
        "Operator 1",
        "Desktop",
        null,
      );
    }
  })();
  const timeline10 = timed(() => audit.timeline(tlProduct, tlLoc, null, 1, 100));
  const timelineDeep = timed(() =>
    audit.timeline(tlProduct, tlLoc, null, 50, 100),
  );

  const explainPage = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT t.id FROM inventory_transactions t
       ORDER BY t.created_at DESC, t.id DESC
       LIMIT 100 OFFSET 0`,
    )
    .all();
  const explainRel = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT t.id FROM inventory_transactions t
       WHERE t.product_id = ? AND t.location_id = ? AND ifnull(t.batch_no,'') = ''
       ORDER BY t.created_at ASC, t.id ASC
       LIMIT 100`,
    )
    .all(tlProduct, tlLoc);

  const report = {
    stage: "18.1",
    seedMs: Number(seedMs.toFixed(2)),
    rows: N,
    pages: {
      first: firstPage,
      mid: midPage,
      deep: deepPage,
      last: lastPage,
    },
    filters: { byRef, byBarcode, byCorr, increases },
    events,
    timeline: { page1: timeline10, page50: timelineDeep },
    explain: { page: explainPage, relationship: explainRel },
    memory: mem(),
    workDir: dir,
  };

  const outDir = path.join(ROOT, "docs");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "stage-18.1-inventory-audit-perf.json"),
    JSON.stringify(report, null, 2),
    "utf8",
  );
  fs.writeFileSync(
    path.join(outDir, "stage-18.1-inventory-audit-perf.md"),
    `# Stage 18.1 — 100k inventory audit query perf

- Seed ${N} txs: ${report.seedMs} ms
- First page p50/p95: ${firstPage.p50} / ${firstPage.p95} ms
- Mid page p50/p95: ${midPage.p50} / ${midPage.p95} ms
- Deep page p50/p95: ${deepPage.p50} / ${deepPage.p95} ms
- Last page p50/p95: ${lastPage.p50} / ${lastPage.p95} ms
- Timeline 10k page1 p50/p95: ${timeline10.p50} / ${timeline10.p95} ms
- Memory after GC: heap ${report.memory.heapUsedMb} MB · rss ${report.memory.rssMb} MB
`,
    "utf8",
  );
  console.info(JSON.stringify(report, null, 2));
  db.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
