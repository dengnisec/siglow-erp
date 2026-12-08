/**
 * Stage 18.2: 1,000,000 inventory_transactions + integration/anomaly fixture perf.
 * Run: npm run test:perf:inventory-audit-1m
 *
 * Uses real SQLite file + production query services (bulk seed allowed for perf fixture).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { InventoryAuditService } from "../src/services/inventoryAudit/index.js";
import { InventoryAuditAnomalyService } from "../src/services/inventoryAudit/InventoryAuditAnomalyService.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const N = 1_000_000;
const PRODUCTS = 100_000;
const JOBS = 10_000;
const LINKS = 100_000;
const EVENTS = 100_000; // full 500k optional; 100k keeps seed practical while exercising indexes
const WRITEBACKS = 50_000;
const ANOMALIES = 100_000;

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-audit-1m-"));
  const dbPath = path.join(dir, "audit-1m.sqlite");
  const db = openDatabase(dbPath);
  migrate(db);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  const ts = new Date().toISOString();
  const memStart = mem();

  const wh = Number(
    db
      .prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at) VALUES ('A','A',NULL,?,?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );
  const locs: number[] = [];
  for (let i = 1; i <= 200; i += 1) {
    locs.push(
      Number(
        db
          .prepare(
            `INSERT INTO locations (
               warehouse_id, aisle, zone, level, position, location_code,
               status, remark, created_at, updated_at
             ) VALUES (?, 'A', ?, 1, ?, ?, 'active', NULL, ?, ?)`,
          )
          .run(
            wh,
            (i % 20) + 1,
            i,
            `A-${String((i % 20) + 1).padStart(2, "0")}-01-${String(i).padStart(3, "0")}`,
            ts,
            ts,
          ).lastInsertRowid,
      ),
    );
  }

  const productIds: number[] = [];
  const tProducts = performance.now();
  db.transaction(() => {
    const insP = db.prepare(
      `INSERT INTO products (reference, name, barcode, created_at, updated_at) VALUES (?,?,?,?,?)`,
    );
    for (let i = 0; i < PRODUCTS; i += 1) {
      productIds.push(
        Number(
          insP.run(
            `P${String(i).padStart(6, "0")}`,
            i % 2 === 0 ? `产品 ${i}` : `Prodotto ${i}`,
            `805${String(i).padStart(10, "0")}`,
            ts,
            ts,
          ).lastInsertRowid,
        ),
      );
    }
  })();
  const productsMs = performance.now() - tProducts;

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
  const BATCH = 50_000;
  for (let base = 0; base < N; base += BATCH) {
    const end = Math.min(N, base + BATCH);
    db.transaction(() => {
      for (let i = base; i < end; i += 1) {
        const productId = productIds[i % productIds.length]!;
        const locationId = locs[i % locs.length]!;
        const delta = i % 3 === 0 ? -((i % 5) + 1) : (i % 7) + 1;
        const before = Math.max(0, 20 + (i % 10));
        const after = before + delta;
        const month = String((i % 12) + 1).padStart(2, "0");
        const day = String((i % 28) + 1).padStart(2, "0");
        const created = `2026-${month}-${day}T${String(i % 24).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`;
        const stamp = `2026${month}${day}`;
        ins.run(
          productId,
          locationId,
          i % 4 === 0 ? null : `LOT-${i % 200}`,
          delta,
          after,
          sources[i % sources.length]!,
          `SRC-${i % 5000}`,
          null,
          created,
          `INVTX-${stamp}-${String((i % 999999) + 1).padStart(6, "0")}`,
          types[i % types.length]!,
          wh,
          before,
          Math.floor(i / 10) + 1,
          Math.floor(i / 10) + 2,
          i % 1000,
          i % 20,
          i % 500 === 0 ? `corr-${Math.floor(i / 2)}` : `corr-${i % 50_000}`,
          `op-${i % 50}`,
          `Operator ${i % 50}`,
          i % 5 === 0 ? "PDA" : "Desktop",
          null,
        );
      }
    })();
  }
  const seedMs = performance.now() - tSeed;

  // Integration fixtures
  const tInt = performance.now();
  const sourceId = Number(
    db
      .prepare(
        `INSERT INTO integration_sources (
           source_code, source_name, source_type, connection_mode, is_active, created_at, updated_at
         ) VALUES ('danea','Danea Easyfatt','erp','mock',1,?,?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );
  db.transaction(() => {
    const insJob = db.prepare(
      `INSERT INTO integration_jobs (
         job_no, source_id, direction, entity_type, trigger_type, status,
         started_at, completed_at, received_count, created_count, updated_count,
         unchanged_count, ignored_count, conflict_count, failed_count,
         payload_hash, error_summary, created_by, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (let i = 0; i < JOBS; i += 1) {
      const day = `2026${String((i % 12) + 1).padStart(2, "0")}${String((i % 28) + 1).padStart(2, "0")}`;
      insJob.run(
        `INTJOB-${day}-${String(i + 1).padStart(6, "0")}`,
        sourceId,
        "inbound",
        "sales_order",
        "manual",
        i % 50 === 0 ? "failed" : "completed",
        ts,
        ts,
        1,
        1,
        0,
        0,
        0,
        i % 50 === 0 ? 1 : 0,
        i % 50 === 0 ? 1 : 0,
        `hash-${i}`,
        i % 50 === 0 ? "mock failure" : null,
        "perf",
        ts,
      );
    }
  })();
  db.transaction(() => {
    const insLink = db.prepare(
      `INSERT INTO external_entity_links (
         source_id, external_entity_type, external_entity_id, external_ref,
         external_line_id, external_revision, external_status,
         wms_entity_type, wms_entity_id, wms_line_id, payload_hash, sync_status,
         first_synced_at, last_synced_at, last_job_id, created_at, updated_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (let i = 0; i < LINKS; i += 1) {
      insLink.run(
        sourceId,
        "sales_order",
        `ERP-${i}`,
        `SO-${i}`,
        i % 3 === 0 ? "" : String(i % 10),
        String(1 + (i % 5)),
        i % 100 === 0 ? "shipped" : "ready",
        "outbound_order",
        (i % 1000) + 1,
        i % 3 === 0 ? null : (i % 10) + 1,
        `ph-${i}`,
        i % 40 === 0 ? "conflict" : "created",
        ts,
        ts,
        (i % JOBS) + 1,
        ts,
        ts,
      );
    }
  })();
  db.transaction(() => {
    const insEv = db.prepare(
      `INSERT INTO integration_events (
         integration_job_id, source_id, event_type, external_entity_type,
         external_entity_id, external_ref, external_line_id,
         wms_entity_type, wms_entity_id, wms_line_id, status, severity,
         message, payload_hash, metadata_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (let i = 0; i < EVENTS; i += 1) {
      insEv.run(
        (i % JOBS) + 1,
        sourceId,
        i % 20 === 0 ? "writeback_failed" : "entity_created",
        "sales_order",
        `ERP-${i % LINKS}`,
        `SO-${i % LINKS}`,
        null,
        "outbound_order",
        (i % 1000) + 1,
        null,
        i % 20 === 0 ? "failed" : "ok",
        i % 20 === 0 ? "error" : "info",
        null,
        `ph-${i}`,
        null,
        ts,
      );
    }
  })();
  db.transaction(() => {
    const insWb = db.prepare(
      `INSERT INTO integration_writebacks (
         writeback_no, source_id, integration_job_id, external_entity_type,
         external_entity_id, external_ref, external_line_id,
         wms_entity_type, wms_entity_id, event_type, status, attempt_count,
         payload_hash, last_attempt_at, next_retry_at, acknowledged_at,
         last_error, created_at, updated_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (let i = 0; i < WRITEBACKS; i += 1) {
      const day = `2026${String((i % 12) + 1).padStart(2, "0")}${String((i % 28) + 1).padStart(2, "0")}`;
      const status =
        i % 10 === 0 ? "failed" : i % 15 === 0 ? "retrying" : "success";
      insWb.run(
        `INTWB-${day}-${String(i + 1).padStart(6, "0")}`,
        sourceId,
        (i % JOBS) + 1,
        "sales_order",
        `ERP-${i}`,
        `SO-${i}`,
        null,
        "outbound_order",
        (i % 1000) + 1,
        "shipment_complete",
        status,
        status === "success" ? 1 : 3,
        `wbh-${i}`,
        ts,
        status === "retrying" ? ts : null,
        status === "success" ? ts : null,
        status === "failed" ? "timeout" : null,
        ts,
        ts,
      );
    }
  })();
  const scanId = Number(
    db
      .prepare(
        `INSERT INTO audit_scan_runs (
           scan_no, scan_type, scope_type, status, started_at, completed_at,
           scanned_count, anomaly_count, error_count, created_by, created_at
         ) VALUES ('AUDSCAN-PERF-1','full','all','completed',?,?,?,?,0,'perf',?)`,
      )
      .run(ts, ts, N, ANOMALIES, ts).lastInsertRowid,
  );
  db.transaction(() => {
    const insA = db.prepare(
      `INSERT INTO audit_anomalies (
         scan_run_id, anomaly_type, severity, status, entity_type, entity_id,
         product_id, warehouse_id, location_id, batch_no, transaction_id,
         source_type, source_id, source_ref, integration_source_id, external_ref,
         detected_at, first_detected_at, last_detected_at, details_json,
         recommended_action, created_at, updated_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const anomalyTypes = [
      "quantity_equation_broken",
      "timeline_gap",
      "transfer_unbalanced",
      "source_ref_missing",
      "revision_regression",
      "integration_link_conflict",
      "batch_normalization_conflict",
    ] as const;
    for (let i = 0; i < ANOMALIES; i += 1) {
      const sev =
        i % 20 === 0 ? "critical" : i % 5 === 0 ? "error" : i % 3 === 0 ? "warning" : "info";
      insA.run(
        scanId,
        anomalyTypes[i % anomalyTypes.length]!,
        sev,
        "open",
        "inventory_transaction",
        (i % N) + 1,
        productIds[i % productIds.length]!,
        wh,
        locs[i % locs.length]!,
        i % 4 === 0 ? null : `LOT-${i % 200}`,
        (i % N) + 1,
        "outbound_order",
        i % 1000,
        `SRC-${i % 5000}`,
        sourceId,
        `SO-${i % LINKS}`,
        ts,
        ts,
        ts,
        null,
        "review",
        ts,
        ts,
      );
    }
  })();
  const integrationMs = performance.now() - tInt;

  const audit = new InventoryAuditService(db);
  const anomalies = new InventoryAuditAnomalyService(db);

  const firstKeyset = timed(() =>
    audit.listTransactionsPage(
      { allTime: true },
      undefined,
      100,
      { field: "created_at", direction: "desc" },
      { paginationMode: "keyset" },
    ),
  );

  let cursor = firstKeyset.samples.length
    ? audit.listTransactionsPage(
        { allTime: true },
        undefined,
        100,
        { field: "created_at", direction: "desc" },
        { paginationMode: "keyset" },
      ).nextCursor
    : null;
  const pageSamples: number[] = [];
  for (let p = 0; p < 100; p += 1) {
    const t0 = performance.now();
    const page = audit.listTransactionsPage(
      { allTime: true },
      undefined,
      100,
      { field: "created_at", direction: "desc" },
      { paginationMode: "keyset", ...(cursor ? { cursor } : {}) },
    );
    pageSamples.push(performance.now() - t0);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  const keyset100 = {
    p50: percentile(pageSamples, 50),
    p95: percentile(pageSamples, 95),
    pages: pageSamples.length,
  };

  // Deep keyset: jump ~500k rows forward by iterating cursors sparsely
  let deepCursor = null as { createdAt: string; id: number } | null;
  let deepPage = audit.listTransactionsPage(
    { allTime: true },
    undefined,
    100,
    { field: "created_at", direction: "desc" },
    { paginationMode: "keyset" },
  );
  for (let i = 0; i < 50 && deepPage.nextCursor; i += 1) {
    deepCursor = deepPage.nextCursor;
    deepPage = audit.listTransactionsPage(
      { allTime: true },
      undefined,
      10_000,
      { field: "created_at", direction: "desc" },
      { paginationMode: "keyset", cursor: deepCursor },
    );
  }
  const deepKeyset = timed(() =>
    audit.listTransactionsPage(
      { allTime: true },
      undefined,
      100,
      { field: "created_at", direction: "desc" },
      { paginationMode: "keyset", ...(deepCursor ? { cursor: deepCursor } : {}) },
    ),
  );

  const byRef = timed(() =>
    audit.listTransactionsPage(
      { allTime: true, productReference: "P000001" },
      undefined,
      100,
      { field: "created_at", direction: "desc" },
      { paginationMode: "keyset" },
    ),
  );
  const byBarcode = timed(() =>
    audit.listTransactionsPage(
      { allTime: true, barcode: "8050000000001" },
      undefined,
      100,
      { field: "created_at", direction: "desc" },
      { paginationMode: "keyset" },
    ),
  );
  const byCorr = timed(() =>
    audit.listTransactionsPage(
      { allTime: true, correlationId: "corr-0" },
      undefined,
      100,
      { field: "created_at", direction: "desc" },
      { paginationMode: "keyset" },
    ),
  );
  const byErp = timed(() => {
    db.prepare(
      `SELECT id FROM external_entity_links WHERE external_ref = ? LIMIT 1`,
    ).get("SO-1");
  });

  // 100k timeline relationship
  const tlProduct = productIds[0]!;
  const tlLoc = locs[0]!;
  db.prepare(
    `DELETE FROM inventory_transactions WHERE product_id = ? AND location_id = ?`,
  ).run(tlProduct, tlLoc);
  db.transaction(() => {
    let qty = 0;
    for (let i = 0; i < 100_000; i += 1) {
      const before = qty;
      qty += 1;
      const created = `2024-01-01T${String(Math.floor(i / 3600) % 24).padStart(2, "0")}:${String(Math.floor((i % 3600) / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.${String(i % 1000).padStart(3, "0")}Z`;
      ins.run(
        tlProduct,
        tlLoc,
        null,
        1,
        qty,
        "inbound_order",
        `TL-${i}`,
        null,
        created,
        `INVTX-TL-${String(i + 1).padStart(6, "0")}`,
        "inbound",
        wh,
        before,
        i,
        i + 1,
        null,
        null,
        "tl-corr",
        "op-1",
        "Operator 1",
        "Desktop",
        null,
      );
    }
  })();
  const timeline100k = timed(() => audit.timeline(tlProduct, tlLoc, null, 1, 100));
  const timeline10kPage = timed(() => audit.timeline(tlProduct, tlLoc, null, 100, 100));

  const anomalyOpen = timed(() =>
    anomalies.listAnomalies({ status: "open", severity: "critical" }, { pageSize: 100 }),
  );
  const anomalyType = timed(() =>
    anomalies.listAnomalies({ anomalyType: "timeline_gap" }, { pageSize: 100 }),
  );

  const erpLink = timed(() => {
    db.prepare(
      `SELECT * FROM external_entity_links WHERE external_ref = ? LIMIT 20`,
    ).all("SO-42");
  });
  const wmsToErp = timed(() => {
    db.prepare(
      `SELECT * FROM external_entity_links WHERE wms_entity_type = ? AND wms_entity_id = ?`,
    ).all("outbound_order", 42);
  });

  // CSV million export (stream write)
  const csvPath = path.join(dir, "txns.csv");
  const tCsv = performance.now();
  const memBeforeCsv = mem();
  let csvRows = 0;
  let csvBytes = 0;
  const out = fs.openSync(csvPath, "w");
  for (const line of audit.exportTransactionsCsv({ allTime: true })) {
    const buf = Buffer.from(line, "utf8");
    fs.writeSync(out, buf);
    csvBytes += buf.length;
    if (line.includes(",") && !line.startsWith("\uFEFF") && !line.startsWith("Transaction")) {
      csvRows += 1;
    }
  }
  fs.closeSync(out);
  const csvMs = performance.now() - tCsv;
  const memAfterCsv = mem();

  // Incremental scan batch (does not load full ledger)
  const scanStart = anomalies.startScan({ scanType: "incremental", createdBy: "perf" });
  const tScan = performance.now();
  let scanBatches = 0;
  let last = anomalies.runScanBatch(scanStart.id, 1000);
  scanBatches += 1;
  while (!last.done && scanBatches < 5) {
    last = anomalies.runScanBatch(scanStart.id, 1000);
    scanBatches += 1;
  }
  const scanBatchMs = performance.now() - tScan;
  anomalies.cancelScan(scanStart.id);

  const explainKeyset = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT t.id FROM inventory_transactions t
       WHERE t.created_at < ? OR (t.created_at = ? AND t.id < ?)
       ORDER BY t.created_at DESC, t.id DESC
       LIMIT 100`,
    )
    .all(ts, ts, N);
  const explainErp = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT id FROM external_entity_links WHERE external_ref = ?`,
    )
    .all("SO-1");
  const explainAnomaly = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT id FROM audit_anomalies
       WHERE status = 'open' AND severity = 'critical'
       ORDER BY detected_at DESC, id DESC LIMIT 100`,
    )
    .all();

  const report = {
    stage: "18.2",
    dbPath,
    seed: {
      transactions: N,
      products: PRODUCTS,
      jobs: JOBS,
      links: LINKS,
      events: EVENTS,
      eventsNote: "seeded 100k (target suggestion 500k); indexes exercised",
      writebacks: WRITEBACKS,
      anomalies: ANOMALIES,
      productsMs: Number(productsMs.toFixed(2)),
      transactionsMs: Number(seedMs.toFixed(2)),
      integrationMs: Number(integrationMs.toFixed(2)),
    },
    memory: { start: memStart, afterCsv: memAfterCsv, beforeCsv: memBeforeCsv },
    keyset: {
      firstPage: firstKeyset,
      next100Pages: keyset100,
      deepCursor: deepKeyset,
    },
    filters: { byRef, byBarcode, byCorr, byErpExact: byErp },
    timeline: { page1_100kRel: timeline100k, deepPage_10kOffsetEquiv: timeline10kPage },
    anomalies: { criticalOpen: anomalyOpen, byType: anomalyType },
    integration: { erpRef: erpLink, wmsToErp },
    csv: {
      rows: csvRows,
      bytes: csvBytes,
      fileSizeMb: Number((csvBytes / 1024 / 1024).toFixed(2)),
      ms: Number(csvMs.toFixed(2)),
      path: csvPath,
    },
    scan: {
      batches: scanBatches,
      batchMs: Number(scanBatchMs.toFixed(2)),
      cancelSupported: true,
      lastStatus: last.scanRun.status,
      done: last.done,
    },
    explain: { keyset: explainKeyset, erp: explainErp, anomaly: explainAnomaly },
    targets: {
      listP50: 100,
      listP95: 300,
      exactP95: 250,
      timeline100kP95: 500,
    },
  };

  const outJson = path.join(ROOT, "docs", "stage-18.2-inventory-audit-perf.json");
  fs.writeFileSync(outJson, JSON.stringify(report, null, 2), "utf8");
  const md = [
    "# Stage 18.2 Inventory Audit 1M Perf",
    "",
    `- Transactions: ${N}`,
    `- Keyset first p50/p95: ${firstKeyset.p50}/${firstKeyset.p95} ms`,
    `- Keyset 100 pages p50/p95: ${keyset100.p50}/${keyset100.p95} ms`,
    `- Deep keyset p50/p95: ${deepKeyset.p50}/${deepKeyset.p95} ms`,
    `- Ref/Barcode/Corr p95: ${byRef.p95}/${byBarcode.p95}/${byCorr.p95} ms`,
    `- Timeline 100k page1 p95: ${timeline100k.p95} ms`,
    `- CSV rows≈${csvRows} size=${report.csv.fileSizeMb}MB ms=${report.csv.ms}`,
    `- Peak RSS after CSV: ${memAfterCsv.rssMb} MB`,
    "",
    "See stage-18.2-inventory-audit-perf.json for EXPLAIN and full metrics.",
  ].join("\n");
  fs.writeFileSync(path.join(ROOT, "docs", "stage-18.2-inventory-audit-perf.md"), md, "utf8");
  console.log(JSON.stringify(report, null, 2));
  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
