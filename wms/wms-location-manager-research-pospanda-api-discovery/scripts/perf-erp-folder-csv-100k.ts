/**
 * Stage 19.1 — ERP folder-CSV ingest performance harness at 100,000-line scale.
 * Extends the Stage 19.0 harness (perf-erp-folder-csv.ts, 1k/10k, ~7.5s at 10k) with a
 * 100k-line case, to characterize how the staging sync path (never touches inventory, never
 * creates formal outbound_orders) scales an order of magnitude further.
 * Run: npm run test:perf:erp-folder-csv-100k
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openDatabase, type SqliteDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { ProductRepository } from "../src/db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../src/db/repositories/WarehouseRepository.js";
import { FolderScanOrchestrator } from "../src/services/integration/FolderScanOrchestrator.js";
import { IntegrationService } from "../src/services/integration/IntegrationService.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-19.1-100k-csv-perf.json");

const REQUIRED_HEADER =
  "order_id,order_no,revision,status,warehouse_code,line_id,line_no,product_reference,barcode,description,quantity,uom";

function mem() {
  const m = process.memoryUsage();
  return {
    heapUsedMb: Number((m.heapUsed / 1024 / 1024).toFixed(2)),
    rssMb: Number((m.rss / 1024 / 1024).toFixed(2)),
  };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
}

function tableCount(db: SqliteDatabase, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
}

function buildCsv(lineCount: number, orderPrefix: string): string {
  const rows: string[] = [REQUIRED_HEADER];
  for (let i = 0; i < lineCount; i += 1) {
    const orderId = `${orderPrefix}-${i}`;
    rows.push(`${orderId},${orderId},1,open,WH1,L1,1,REF-${i},,Item ${i},1,PCS`);
  }
  return `${rows.join("\n")}\n`;
}

async function runCase(
  db: SqliteDatabase,
  orchestrator: FolderScanOrchestrator,
  sourceCode: string,
  lineCount: number,
) {
  const dirs = orchestrator.getStatus(sourceCode).dirs;
  const fileName = `perf-${lineCount}.csv`;
  const csv = buildCsv(lineCount, `SO${lineCount}`);
  const memBefore = mem();

  const tWrite = performance.now();
  fs.writeFileSync(path.join(dirs.inbound.ready, fileName), csv, "utf8");
  const writeMs = performance.now() - tWrite;

  // First scan only registers the file for the stability window (no processing yet).
  const tDiscover = performance.now();
  const discoverScan = await orchestrator.scanOnce(sourceCode, "manual");
  const discoverMs = performance.now() - tDiscover;
  assert(discoverScan.filesSkippedUnstable === 1, "file should be skipped as unstable on first sighting");

  // Second scan performs discover -> read -> validate -> normalize -> per-order upsert -> acknowledge.
  const tProcess = performance.now();
  const processScan = await orchestrator.scanOnce(sourceCode, "manual");
  const processMs = performance.now() - tProcess;
  const fileResult = processScan.files.find((f) => f.fileName === fileName);
  assert(fileResult, `expected a file result for ${fileName}`);
  assert(fileResult.outcome === "processed", `expected file to be processed, got ${fileResult.outcome}`);
  assert(
    fileResult.ordersCreated === lineCount,
    `expected ${lineCount} orders created, got ${fileResult.ordersCreated}`,
  );

  const orderRow = db
    .prepare(`SELECT status FROM staging_outbound_orders WHERE external_order_id = ?`)
    .get(`${orderPrefixFirstOrder(lineCount)}`) as { status: string } | undefined;

  return {
    lineCount,
    fileSizeBytes: Buffer.byteLength(csv, "utf8"),
    writeMs: Number(writeMs.toFixed(2)),
    discoverAndTrackMs: Number(discoverMs.toFixed(2)),
    readValidateUpsertAckMs: Number(processMs.toFixed(2)),
    msPerLine: Number((processMs / lineCount).toFixed(4)),
    ordersCreated: fileResult.ordersCreated,
    sampleOrderStatus: orderRow?.status ?? null,
    memBefore,
    memAfter: mem(),
  };
}

function orderPrefixFirstOrder(lineCount: number): string {
  return `SO${lineCount}-0`;
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-erp-perf-100k-"));
  const dbPath = path.join(dir, "perf.sqlite");
  const db = openDatabase(dbPath);
  migrate(db);

  const integration = new IntegrationService(db);
  const products = new ProductRepository(db);
  const warehouses = new WarehouseRepository(db);
  const orchestrator = new FolderScanOrchestrator(db, dir);

  const warehouse = warehouses.create({ code: "WH1", name: "Perf Warehouse" });
  const sourceCode = "PERF-ERP-100K";
  integration.createSource({
    sourceCode,
    sourceName: "Perf Folder ERP 100k",
    sourceType: "erp",
    connectionMode: "folder",
    adapterCode: "folder_csv_sales_order",
    configJson: JSON.stringify({ fileStabilitySeconds: 0, defaultWarehouseId: warehouse.id, maxRows: 200_000 }),
  });

  // Seed one product per line of the largest case so every line matches (status="ready"),
  // exercising the same product-lookup path a real 100k-line import would hit.
  const PRODUCT_COUNT = 100_000;
  const tSeedProducts = performance.now();
  db.transaction(() => {
    for (let i = 0; i < PRODUCT_COUNT; i += 1) {
      products.create({ reference: `REF-${i}`, name: `Perf Item ${i}` });
    }
  })();
  const seedProductsMs = Math.round(performance.now() - tSeedProducts);

  const inventoryBefore = tableCount(db, "inventory_transactions");
  const outboundBefore = tableCount(db, "outbound_orders");

  const case10k = await runCase(db, orchestrator, sourceCode, 10_000);
  const case100k = await runCase(db, orchestrator, sourceCode, 100_000);

  const inventoryAfter = tableCount(db, "inventory_transactions");
  const outboundAfter = tableCount(db, "outbound_orders");
  assert(inventoryAfter === inventoryBefore, "sync must never write inventory_transactions");
  assert(outboundAfter === outboundBefore, "sync must never create formal outbound_orders");

  const report = {
    stage: "19.1",
    generatedAt: new Date().toISOString(),
    machine: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: os.cpus().length,
    },
    seedProductsMs,
    productCount: PRODUCT_COUNT,
    cases: [case10k, case100k],
    noStockWrites: {
      inventoryTransactionsBefore: inventoryBefore,
      inventoryTransactionsAfter: inventoryAfter,
      outboundOrdersBefore: outboundBefore,
      outboundOrdersAfter: outboundAfter,
      ok: inventoryAfter === inventoryBefore && outboundAfter === outboundBefore,
    },
    bottleneckNotes: [
      "Baseline (Stage 19.0, docs/stage-19.0-erp-folder-perf.json): 10k lines ~= 7.46s (~0.746ms/line).",
      "Each CSV line in this synthetic fixture is its own single-line sales order, so FolderScanOrchestrator.processFile calls StagingOutboundService.upsertFromNormalizedOrder once per line; each call opens/commits its own SQLite transaction (per-order atomicity is required for crash-safety and per-order idempotency, so this is intentional and not something to collapse away).",
      "Inside every per-order transaction the dominant work is: payloadHash() (JSON.stringify + hash of the full raw payload), one product-match SELECT (findByReference/findByBarcode), one warehouse-match SELECT (first order only, cached in-process afterwards is NOT currently done), the staging order + staging line INSERT, upsertExternalLink (SELECT + INSERT/UPDATE against external_entity_links), and appendEvent (INSERT into integration_events) plus integration job counter bumps.",
      "None of these per-line statements are prepared once and reused across the loop -- every ProductRepository/WarehouseRepository/IntegrationService call does db.prepare(sql) again on each invocation, so SQLite recompiles the same statement text up to ~10 times per line. At 100k lines that is roughly 1,000,000 avoidable prepare() calls.",
      "A safe follow-on optimization (not applied here, to avoid touching StagingOutboundService's per-order transaction/idempotency semantics under time pressure): batch-load all distinct product_reference/barcode values referenced by a file into an in-memory Map with a single `WHERE reference IN (...)` query before the per-order loop runs, and pass that cache into matchProduct() so it only falls back to a per-line SQL SELECT for references NOT present in the initial batch fetch (e.g. concurrently created products). This removes the single largest repeated-query cost without changing the one-transaction-per-order boundary that idempotency and crash recovery rely on.",
      "A second safe follow-on optimization is caching prepared statements as instance fields on ProductRepository/WarehouseRepository/IntegrationService (constructed once, reused on every call) instead of calling db.prepare() inline per method call; this is a pure performance change with no behavioral difference.",
      "Scaling from 10k to 100k lines (10x) is expected to be close to linear (~10x wall time) since every step above is O(1) per line with indexed lookups (products.reference, warehouses.code both have UNIQUE indexes) -- see msPerLine in the two cases above for the actual ratio observed on this machine.",
    ],
  };

  fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");
  console.info(
    "[perf:erp-folder-csv-100k] OK",
    JSON.stringify(
      {
        cases: report.cases.map((c) => ({
          lineCount: c.lineCount,
          readValidateUpsertAckMs: c.readValidateUpsertAckMs,
          msPerLine: c.msPerLine,
        })),
        outJson: OUT_JSON,
      },
      null,
      2,
    ),
  );

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
