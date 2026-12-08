/**
 * Stage 19.0 — ERP folder-CSV ingest performance harness.
 * Measures discover/read/validate/upsert throughput for 1k-line and 10k-line
 * sales-order CSV files, and asserts the sync path never touches inventory.
 * Run: npm run test:perf:erp-folder-csv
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
const OUT_JSON = path.join(ROOT, "docs", "stage-19.0-erp-folder-perf.json");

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
    rows.push(
      `${orderId},${orderId},1,open,WH1,L1,1,REF-${i},,Item ${i},1,PCS`,
    );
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
  assert(fileResult.ordersCreated === lineCount, `expected ${lineCount} orders created, got ${fileResult.ordersCreated}`);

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-erp-perf-"));
  const dbPath = path.join(dir, "perf.sqlite");
  const db = openDatabase(dbPath);
  migrate(db);

  const integration = new IntegrationService(db);
  const products = new ProductRepository(db);
  const warehouses = new WarehouseRepository(db);
  const orchestrator = new FolderScanOrchestrator(db, dir);

  const warehouse = warehouses.create({ code: "WH1", name: "Perf Warehouse" });
  const sourceCode = "PERF-ERP-1";
  integration.createSource({
    sourceCode,
    sourceName: "Perf Folder ERP",
    sourceType: "erp",
    connectionMode: "folder",
    adapterCode: "folder_csv_sales_order",
    configJson: JSON.stringify({ fileStabilitySeconds: 0, defaultWarehouseId: warehouse.id, maxRows: 20_000 }),
  });

  const tSeedProducts = performance.now();
  db.transaction(() => {
    for (let i = 0; i < 10_000; i += 1) {
      products.create({ reference: `REF-${i}`, name: `Perf Item ${i}` });
    }
  })();
  const seedProductsMs = Math.round(performance.now() - tSeedProducts);

  const inventoryBefore = tableCount(db, "inventory_transactions");
  const outboundBefore = tableCount(db, "outbound_orders");

  const case1k = await runCase(db, orchestrator, sourceCode, 1_000);
  const case10k = await runCase(db, orchestrator, sourceCode, 10_000);

  const inventoryAfter = tableCount(db, "inventory_transactions");
  const outboundAfter = tableCount(db, "outbound_orders");
  assert(inventoryAfter === inventoryBefore, "sync must never write inventory_transactions");
  assert(outboundAfter === outboundBefore, "sync must never create formal outbound_orders");

  const report = {
    stage: "19.0",
    generatedAt: new Date().toISOString(),
    machine: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: os.cpus().length,
    },
    seedProductsMs,
    cases: [case1k, case10k],
    noStockWrites: {
      inventoryTransactionsBefore: inventoryBefore,
      inventoryTransactionsAfter: inventoryAfter,
      outboundOrdersBefore: outboundBefore,
      outboundOrdersAfter: outboundAfter,
      ok: inventoryAfter === inventoryBefore && outboundAfter === outboundBefore,
    },
  };

  fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");
  console.info("[perf:erp-folder-csv] OK", JSON.stringify({ cases: report.cases.map((c) => ({
    lineCount: c.lineCount,
    readValidateUpsertAckMs: c.readValidateUpsertAckMs,
    msPerLine: c.msPerLine,
  })), outJson: OUT_JSON }, null, 2));

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
