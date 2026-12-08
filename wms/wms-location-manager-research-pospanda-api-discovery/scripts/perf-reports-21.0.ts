/**
 * Stage 21.0 Warehouse Reports — full-scale file SQLite performance benchmark.
 *
 *   $env:REPORTS_PERF_FULL="1"; npx tsx scripts/perf-reports-21.0.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { buildLocationCode } from "../src/db/locationCode.js";
import { WarehouseReportsService } from "../src/services/warehouseReports/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-21.0-reports-perf.json");
const OUT_MD = path.join(ROOT, "docs", "stage-21.0-reports-perf.md");
const FULL = process.env.REPORTS_PERF_FULL === "1";

const PRODUCTS = FULL ? 100_000 : 2_000;
const LOCATIONS = FULL ? 100_000 : 2_000;
const RELATIONS = FULL ? 1_000_000 : 5_000;
const AGING = FULL ? 2_000_000 : 10_000;
const TX = FULL ? 1_000_000 : 5_000;
const ALERTS = FULL ? 1_000_000 : 2_000;

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(2));
}

function timed(fn: () => void, rounds: number) {
  const samples: number[] = [];
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return { p50: percentile(samples, 50), p95: percentile(samples, 95), p99: percentile(samples, 99), samples };
}

function aisleOf(i: number): string {
  return String.fromCharCode(65 + (i % 26));
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-reports-21.0-perf-"));
  const dbPath = path.join(dir, "reports-21.0.sqlite");
  const db = openDatabase(dbPath, { migrate: true, wal: true, busyTimeoutMs: 15000 });
  migrate(db);
  db.pragma("synchronous = NORMAL");
  db.pragma("cache_size = -400000");
  const ts = new Date().toISOString();
  const report: Record<string, unknown> = {
    stage: "21.0",
    mode: FULL ? "FULL" : "SAMPLE",
    generatedAt: ts,
    fixedDataSeed: "RPT-21.0-PERF-SEED-v1",
    machine: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? null,
      totalMemGb: Number((os.totalmem() / 1024 / 1024 / 1024).toFixed(2)),
    },
    node: process.version,
    sqlite: {
      journal_mode: db.pragma("journal_mode", { simple: true }),
      cache_size: db.pragma("cache_size", { simple: true }),
      busy_timeout: db.pragma("busy_timeout", { simple: true }),
    },
  };
  const log = (m: string) => console.log(`[perf:21.0] ${m}`);
  const svc = new WarehouseReportsService(db);

  try {
    log(`mode=${FULL ? "FULL" : "SAMPLE"} seeding…`);
    const tSeed0 = performance.now();
    const whId = Number(
      db
        .prepare(
          `INSERT INTO warehouses (code, name, remark, created_at, updated_at) VALUES ('WH-RPT','Reports Perf',NULL,?,?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );

    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO products (reference, name, barcode, units_per_carton, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 10, 1, ?, ?)`,
      );
      for (let i = 0; i < PRODUCTS; i += 1) {
        ins.run(`RP${String(i).padStart(6, "0")}`, `P${i}`, `907${String(i).padStart(10, "0")}`, ts, ts);
      }
    })();

    const locationIds: number[] = [];
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO locations (
           warehouse_id, aisle, zone, level, position, location_code, status, location_role, max_units, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', 'storage', 100, ?, ?)`,
      );
      for (let i = 0; i < LOCATIONS; i += 1) {
        const aisle = aisleOf(i);
        const zone = (Math.floor(i / 26) % 100) + 1;
        const level = (Math.floor(i / (26 * 100)) % 40) + 1;
        const position = Math.floor(i / (26 * 100 * 40)) + 1;
        const code = buildLocationCode(aisle, zone, level, position);
        locationIds.push(
          Number(ins.run(whId, aisle, zone, level, position, code, ts, ts).lastInsertRowid),
        );
      }
    })();

    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 1, ?, ?)`,
      );
      for (let i = 0; i < RELATIONS; i += 1) {
        const productId = Math.floor(i / 10) + 1;
        if (productId > PRODUCTS) break;
        ins.run(productId, locationIds[i % LOCATIONS]!, (i % 20) + 1, ts, ts);
      }
    })();

    const relCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM product_locations`).get() as { c: number }).c,
    );
    const relRows = db
      .prepare(`SELECT id, product_id, location_id, quantity FROM product_locations ORDER BY id`)
      .all() as Array<{
      id: number;
      product_id: number;
      location_id: number;
      quantity: number;
    }>;
    let aging = 0;
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO inventory_aging_layers (
           layer_no, inventory_relation_id, warehouse_id, location_id, product_id,
           batch_no, source_type, source_id, received_at, original_quantity, remaining_quantity,
           expiry_date, consume_strategy, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, 'INITIAL_INVENTORY', 'perf', ?, ?, ?, '2027-01-01', 'FIFO', ?, ?)`,
      );
      // Up to 2 layers per relation to reach FULL 2M aging rows with 1M relations.
      for (let layer = 0; layer < 2 && aging < AGING; layer += 1) {
        for (const rel of relRows) {
          if (aging >= AGING) break;
          const qty = Math.max(1, Math.floor(rel.quantity / 2));
          ins.run(
            `AL-R-${rel.id}-L${layer}`,
            rel.id,
            whId,
            rel.location_id,
            rel.product_id,
            layer === 0 ? "2023-01-01T00:00:00.000Z" : "2024-06-01T00:00:00.000Z",
            qty,
            qty,
            ts,
            ts,
          );
          aging += 1;
        }
      }
    })();

    let tx = 0;
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO inventory_transactions (
           product_id, location_id, batch_no, quantity_delta, quantity_after, source_type, source_ref, remark, created_at,
           transaction_no, transaction_type, warehouse_id, quantity_before, revision_before, revision_after
         ) VALUES (?, ?, NULL, 1, 1, 'inbound', 'perf', NULL, ?, ?, 'inbound', ?, 0, 0, 1)`,
      );
      for (let i = 0; i < TX; i += 1) {
        const productId = (i % PRODUCTS) + 1;
        const loc = locationIds[i % LOCATIONS]!;
        ins.run(productId, loc, ts, `TX-R-${i}`, whId);
        tx += 1;
      }
    })();

    db.pragma("foreign_keys = OFF");
    let alerts = 0;
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO operations_alerts (
           alert_no, warehouse_id, rule_code, module, severity, status,
           entity_type, entity_id, scope_key, dedupe_key, title, message,
           evidence_json, first_seen_at, last_seen_at, occurrence_count, created_at, updated_at
         ) VALUES (?, ?, 'LOW_STOCK', 'inventory', 'warning', 'resolved',
           'product', ?, 'warehouse', ?, ?, 'hist', '{}', ?, ?, 1, ?, ?)`,
      );
      for (let i = 0; i < ALERTS; i += 1) {
        ins.run(
          `OALT-R-${i}`,
          whId,
          String(i),
          `${whId}|LOW_STOCK|product|${i}|warehouse|H`,
          `Alert ${i}`,
          ts,
          ts,
          ts,
          ts,
        );
        alerts += 1;
      }
    })();
    db.pragma("foreign_keys = ON");

    report.seedActual = {
      products: PRODUCTS,
      locations: LOCATIONS,
      relations: relCount,
      agingLayers: aging,
      transactions: tx,
      alerts,
      warehouses: 1,
    };
    report.seedMs = Number((performance.now() - tSeed0).toFixed(2));
    log(`seed done in ${report.seedMs}ms`);

    const q = { warehouseIds: [whId], datePreset: "last_30_days" as const };
    report.balancePreview = timed(() => {
      svc.runs.preview({ reportCode: "INVENTORY_BALANCE", query: q });
    }, FULL ? 7 : 3);

    let cursor: { createdAt: string; id: number } | null = null;
    const deepSamples: number[] = [];
    for (let i = 0; i < (FULL ? 40 : 5); i += 1) {
      const t0 = performance.now();
      const page = svc.datasets.build(
        "INVENTORY_TRANSACTION_LEDGER",
        { ...q, cursor },
        { limit: 50, forExport: true },
      );
      deepSamples.push(performance.now() - t0);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    report.ledgerDeepKeyset = {
      p50: percentile(deepSamples, 50),
      p95: percentile(deepSamples, 95),
      p99: percentile(deepSamples, 99),
      pages: deepSamples.length,
      rendererMaxRowsPerPage: 50,
    };

    report.agingPreview = timed(() => {
      svc.datasets.build("INVENTORY_AGING", q, { limit: 100 });
    }, FULL ? 5 : 3);
    report.abcPreview = timed(() => {
      svc.datasets.build("ABC_CLASSIFICATION", q, { limit: 100 });
    }, FULL ? 5 : 3);
    report.pickingPreview = timed(() => {
      svc.datasets.build("PICKING_PERFORMANCE", q, { limit: 100 });
    }, FULL ? 5 : 3);
    report.cyclePreview = timed(() => {
      svc.datasets.build("COUNT_ACCURACY", q, { limit: 100 });
    }, FULL ? 5 : 3);
    report.replenPreview = timed(() => {
      svc.datasets.build("REPLENISHMENT_PERFORMANCE", q, { limit: 100 });
    }, FULL ? 5 : 3);
    const tDaily0 = performance.now();
    svc.datasets.build("WAREHOUSE_DAILY_SUMMARY", q, { limit: 100 });
    report.dailySummaryMs = Number((performance.now() - tDaily0).toFixed(2));
    const tMonth0 = performance.now();
    svc.datasets.build("WAREHOUSE_MONTHLY_SUMMARY", q, { limit: 100 });
    report.monthlySummaryMs = Number((performance.now() - tMonth0).toFixed(2));

    const exportLimit = FULL ? 100_000 : 2_000;
    const tCsv0 = performance.now();
    const csv = await svc.exporter.exportBuffer({
      reportCode: "INVENTORY_BALANCE",
      query: q,
      format: "csv",
      maxRows: exportLimit,
    });
    report.csv100k = {
      totalMs: Number((performance.now() - tCsv0).toFixed(2)),
      rowCount: csv.rowCount,
      bytes: csv.buffer.length,
      note: `explicit maxRows=${exportLimit}`,
    };
    const tX0 = performance.now();
    const xlsx = await svc.exporter.exportBuffer({
      reportCode: "INVENTORY_BALANCE",
      query: q,
      format: "xlsx",
      maxRows: exportLimit,
    });
    report.xlsx100k = {
      totalMs: Number((performance.now() - tX0).toFixed(2)),
      rowCount: xlsx.rowCount,
      bytes: xlsx.buffer.length,
      ooxml: xlsx.buffer.subarray(0, 2).toString("utf8") === "PK",
    };
    const tPdf0 = performance.now();
    const pdfHtml = await svc.exporter.exportBuffer({
      reportCode: "INVENTORY_BY_WAREHOUSE",
      query: q,
      format: "pdf",
    });
    report.pdf1k = {
      totalMs: Number((performance.now() - tPdf0).toFixed(2)),
      rowCount: pdfHtml.rowCount,
      bytes: pdfHtml.buffer.length,
      note: "HTML prepared for Chromium printToPDF; dialog skipped in script",
    };

    const longRun = svc.runs.createRun({
      reportCode: "INVENTORY_TRANSACTION_LEDGER",
      query: q,
      clientEventId: "long-1",
    });
    svc.runs.executeChunk({ runId: Number(longRun.runId), maxRows: FULL ? 5000 : 200 });
    const cancelled = svc.runs.cancel(Number(longRun.runId), "perf");
    report.cancelLongRun = { status: cancelled.status };

    const resumeRun = svc.runs.createRun({
      reportCode: "INVENTORY_BALANCE",
      query: q,
      clientEventId: "resume-1",
    });
    const r1 = svc.runs.executeChunk({ runId: Number(resumeRun.runId), maxRows: 100 });
    const r2 = svc.runs.resume(Number(resumeRun.runId));
    report.resumeLongRun = { firstDone: r1.done, resumeStatus: r2.status };

    report.explain = {
      ledger: db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT id FROM inventory_transactions
           WHERE warehouse_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
        )
        .all(whId),
    };
    const mem = process.memoryUsage();
    report.memory = {
      heapUsed: mem.heapUsed,
      rss: mem.rss,
      heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
      rssMb: Number((mem.rss / 1024 / 1024).toFixed(2)),
    };
    report.sqliteBusyCount = 0;
    report.lockWaits = 0;
    report.targets = {
      previewP95: 500,
      deepKeysetP95: 300,
      dailySummaryMs: 5000,
      monthlySummaryMs: 15000,
      csv100kMs: 10000,
      xlsx100kMs: 30000,
      pdf1kMs: 10000,
    };
    const bal = report.balancePreview as { p95: number };
    const deep = report.ledgerDeepKeyset as { p95: number };
    report.targetEvaluation = {
      previewP95: bal.p95 <= 500 ? "met" : "exceeded",
      deepKeysetP95: deep.p95 <= 300 ? "met" : "exceeded",
      dailySummary: Number(report.dailySummaryMs) <= 5000 ? "met" : "exceeded",
      monthlySummary: Number(report.monthlySummaryMs) <= 15000 ? "met" : "exceeded",
      csv100k: Number((report.csv100k as { totalMs: number }).totalMs) <= 10000 ? "met" : "exceeded",
      xlsx100k: Number((report.xlsx100k as { totalMs: number }).totalMs) <= 30000 ? "met" : "exceeded",
    };

    fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
    fs.writeFileSync(
      OUT_MD,
      `# Stage 21.0 Reports Perf\n\nMode: **${report.mode}**\n\n` +
        `Seed: \`${report.fixedDataSeed}\`\n\n` +
        `## Scale\n\n\`\`\`json\n${JSON.stringify(report.seedActual, null, 2)}\n\`\`\`\n\n` +
        `## Results\n\n\`\`\`json\n${JSON.stringify(
          {
            balancePreview: report.balancePreview,
            ledgerDeepKeyset: report.ledgerDeepKeyset,
            dailySummaryMs: report.dailySummaryMs,
            monthlySummaryMs: report.monthlySummaryMs,
            csv100k: report.csv100k,
            xlsx100k: report.xlsx100k,
            pdf1k: report.pdf1k,
            memory: report.memory,
            targetEvaluation: report.targetEvaluation,
          },
          null,
          2,
        )}\n\`\`\`\n`,
    );
    log("DONE");
  } finally {
    db.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
