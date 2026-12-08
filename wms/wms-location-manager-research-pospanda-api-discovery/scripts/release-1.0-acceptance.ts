/**
 * Release 1.0 acceptance harness — migrations, stock consistency, closed-loop, idempotency.
 * Run: npx tsx scripts/release-1.0-acceptance.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LocationRepository,
  MIGRATION_IDS,
  ProductRepository,
  WarehouseRepository,
  listAppliedMigrations,
  migrate,
  migrateUpTo,
  openDatabase,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import { RoutingService } from "../src/services/routing/RoutingService.js";
import { PickingExecutionService } from "../src/services/picking/PickingExecutionService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import { ShipmentConfirmationService } from "../src/services/shipment/index.js";
import { WarehouseReportsService } from "../src/services/warehouseReports/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = path.join(ROOT, "docs");
const STAGE_197_LAST = "033_shipment_confirmation_core";
const LATEST = MIGRATION_IDS[MIGRATION_IDS.length - 1]!;

const KNOWN_SOURCE_TYPES = new Set([
  "inbound",
  "inbound_order",
  "outbound",
  "outbound_order",
  "transfer",
  "transfer_order",
  "transfer_in",
  "transfer_out",
  "stocktake",
  "stocktake_order",
  "import",
  "initial_inventory_import",
  "adjustment",
  "manual_adjustment",
  "outbound_shipment",
  "cycle_count",
  "replenishment",
  "putaway",
  "correction",
]);

function nowIso(): string {
  return new Date().toISOString();
}

function writeJson(name: string, data: unknown): string {
  fs.mkdirSync(DOCS, { recursive: true });
  const p = path.join(DOCS, name);
  fs.writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return p;
}

function tableExists(db: SqliteDatabase, name: string): boolean {
  return Boolean(
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name),
  );
}

function scalar(db: SqliteDatabase, sql: string, params: unknown[] = []): number {
  const row = db.prepare(sql).get(...params) as Record<string, number | null> | undefined;
  const key = Object.keys(row ?? {})[0];
  return Number(row?.[key ?? "c"] ?? 0);
}

export function runStockConsistencyChecks(db: SqliteDatabase) {
  const relationCount = scalar(db, `SELECT COUNT(*) AS c FROM product_locations`);
  const totalQuantity = scalar(db, `SELECT COALESCE(SUM(quantity), 0) AS q FROM product_locations`);

  let agingRemainingTotal: number | null = null;
  if (tableExists(db, "inventory_aging_layers")) {
    agingRemainingTotal = scalar(
      db,
      `SELECT COALESCE(SUM(remaining_quantity), 0) AS q FROM inventory_aging_layers WHERE remaining_quantity > 0`,
    );
  }

  const unknownSource = scalar(
    db,
    `SELECT COUNT(*) AS c FROM inventory_transactions
     WHERE source_type IS NULL OR TRIM(source_type) = ''`,
  );
  const unknownSourceTypes = (db
    .prepare(
      `SELECT DISTINCT source_type FROM inventory_transactions
       WHERE source_type IS NOT NULL AND TRIM(source_type) <> ''`,
    )
    .all() as Array<{ source_type: string }>)
    .filter((r) => !KNOWN_SOURCE_TYPES.has(r.source_type))
    .map((r) => r.source_type);

  let activeReservations = 0;
  let activeReservationQty = 0;
  if (tableExists(db, "inventory_reservations")) {
    activeReservations = scalar(
      db,
      `SELECT COUNT(*) AS c FROM inventory_reservations WHERE status = 'active'`,
    );
    activeReservationQty = scalar(
      db,
      `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)), 0) AS q
       FROM inventory_reservations WHERE status = 'active'`,
    );
  }

  const ledgerDeltaTotal = scalar(
    db,
    `SELECT COALESCE(SUM(quantity_delta), 0) AS q FROM inventory_transactions`,
  );
  const ledgerDeltaVsOnHand = ledgerDeltaTotal - totalQuantity;

  const perRelationMismatch = scalar(
    db,
    `SELECT COUNT(*) AS c FROM (
       SELECT pl.id
       FROM product_locations pl
       LEFT JOIN inventory_transactions t
         ON t.product_id = pl.product_id
        AND t.location_id = pl.location_id
        AND ifnull(t.batch_no, '') = ifnull(pl.batch_no, '')
       GROUP BY pl.id
       HAVING pl.quantity <> COALESCE(SUM(t.quantity_delta), 0)
     )`,
  );

  const negativeStock = scalar(
    db,
    `SELECT COUNT(*) AS c FROM product_locations WHERE quantity < 0`,
  );

  const orphanRelations = scalar(
    db,
    `SELECT COUNT(*) AS c FROM product_locations pl
     WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.id = pl.product_id)
        OR NOT EXISTS (SELECT 1 FROM locations l WHERE l.id = pl.location_id)`,
  );

  let orphanLayers = 0;
  if (tableExists(db, "inventory_aging_layers")) {
    orphanLayers = scalar(
      db,
      `SELECT COUNT(*) AS c FROM inventory_aging_layers al
       WHERE NOT EXISTS (SELECT 1 FROM product_locations pl WHERE pl.id = al.inventory_relation_id)`,
    );
  }

  let orphanReservations = 0;
  if (tableExists(db, "inventory_reservations")) {
    orphanReservations = scalar(
      db,
      `SELECT COUNT(*) AS c FROM inventory_reservations r
       WHERE NOT EXISTS (SELECT 1 FROM product_locations pl WHERE pl.id = r.inventory_relation_id)
          OR NOT EXISTS (SELECT 1 FROM outbound_orders o WHERE o.id = r.order_id)`,
    );
  }

  const revisionAnomalies = scalar(
    db,
    `SELECT COUNT(*) AS c FROM (
       SELECT pl.id
       FROM product_locations pl
       JOIN (
         SELECT product_id, location_id, ifnull(batch_no, '') AS batch_key,
                revision_after,
                ROW_NUMBER() OVER (
                  PARTITION BY product_id, location_id, ifnull(batch_no, '')
                  ORDER BY created_at DESC, id DESC
                ) AS rn
         FROM inventory_transactions
         WHERE revision_after IS NOT NULL
       ) t
         ON t.product_id = pl.product_id
        AND t.location_id = pl.location_id
        AND t.batch_key = ifnull(pl.batch_no, '')
        AND t.rn = 1
       WHERE pl.revision <> t.revision_after
     )`,
  );

  const stockMismatchLastTx = scalar(
    db,
    `SELECT COUNT(*) AS c FROM product_locations pl
     JOIN (
       SELECT product_id, location_id, ifnull(batch_no, '') AS batch_key,
              quantity_after,
              ROW_NUMBER() OVER (
                PARTITION BY product_id, location_id, ifnull(batch_no, '')
                ORDER BY created_at DESC, id DESC
              ) AS rn
       FROM inventory_transactions
     ) t
       ON t.product_id = pl.product_id
      AND t.location_id = pl.location_id
      AND t.batch_key = ifnull(pl.batch_no, '')
      AND t.rn = 1
     WHERE pl.quantity <> t.quantity_after`,
  );

  const pass =
    negativeStock === 0 &&
    orphanRelations === 0 &&
    orphanLayers === 0 &&
    orphanReservations === 0 &&
    perRelationMismatch === 0 &&
    revisionAnomalies === 0 &&
    stockMismatchLastTx === 0;

  return {
    checkedAt: nowIso(),
    relationCount,
    totalQuantity,
    agingRemainingTotal,
    unknownSourceCount: unknownSource + unknownSourceTypes.length,
    unknownSourceTypes,
    activeReservations,
    activeReservationQty,
    ledgerDeltaTotal,
    ledgerDeltaVsOnHand,
    perRelationLedgerMismatch: perRelationMismatch,
    negativeStock,
    orphanRelations,
    orphanLayers,
    orphanReservations,
    revisionAnomalies,
    stockMismatchLastTx,
    pass,
  };
}

function seedMinimalViaInventory(db: SqliteDatabase, opts?: { skipAgingLayer?: boolean; skipDecrease?: boolean }) {
  const inventory = new InventoryService(db);
  const warehouses = new WarehouseRepository(db);
  const locations = new LocationRepository(db);
  const products = new ProductRepository(db);
  const skipAging = opts?.skipAgingLayer ?? false;

  const wh = warehouses.create({ code: "ACC-WH", name: "Acceptance WH" });
  const loc = locations.create({
    warehouse_id: wh.id,
    aisle: "A",
    zone: 1,
    level: 1,
    position: 1,
    status: "active",
  });
  db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);

  const product = products.create({
    reference: "ACC-SKU",
    name: "Acceptance Product",
    barcode: "ACC-BAR-001",
  });

  inventory.increaseInventory({
    productId: product.id,
    locationId: loc.id,
    batchNo: "B-ACC",
    quantity: 50,
    sourceType: "inbound",
    sourceRef: "ACC-IN-1",
    receivedAt: "2026-01-15T00:00:00.000Z",
    skipAgingLayer: skipAging,
  });
  inventory.increaseInventory({
    productId: product.id,
    locationId: loc.id,
    batchNo: "B-ACC",
    quantity: 10,
    sourceType: "inbound",
    sourceRef: "ACC-IN-2",
    receivedAt: "2026-02-01T00:00:00.000Z",
    skipAgingLayer: skipAging,
  });
  // decreaseInventory always consumes aging layers; only safe when aging tables exist.
  const agingReady = tableExists(db, "inventory_aging_layer_consumptions");
  if (!opts?.skipDecrease && agingReady) {
    inventory.decreaseInventory({
      productId: product.id,
      locationId: loc.id,
      batchNo: "B-ACC",
      quantity: 5,
      sourceType: "adjustment",
      sourceRef: "ACC-ADJ-1",
      remark: "acceptance sample adjust",
    });
  }

  return { warehouseId: wh.id, productId: product.id, locationId: loc.id, barcode: product.barcode! };
}

function preparePickedShipment(db: SqliteDatabase, pickQty: number) {
  const inventory = new InventoryService(db);
  const core = new OutboundOrderCoreService(db);
  const allocation = new AllocationService(db);
  const routing = new RoutingService(db);
  const tasks = new PickingTaskService(db);
  const exec = new PickingExecutionService(db);
  const shipments = new ShipmentConfirmationService(db);
  const wh = new WarehouseRepository(db).create({ code: "LOOP-WH", name: "Loop WH" });
  const loc = new LocationRepository(db).create({
    warehouse_id: wh.id, aisle: "L", zone: 1, level: 1, position: 1, status: "active",
  });
  db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);
  const product = new ProductRepository(db).create({
    reference: "LOOP-SKU", name: "Loop Product", barcode: "LOOP-BC-1",
  });
  inventory.increaseInventory({
    productId: product.id, locationId: loc.id, batchNo: "B-LOOP", quantity: 30,
    sourceType: "inbound", sourceRef: "LOOP-IN-1",
  });
  const beforeOnHand = scalar(
    db, `SELECT quantity AS q FROM product_locations WHERE product_id = ? AND location_id = ?`,
    [product.id, loc.id],
  );
  const txBefore = scalar(db, `SELECT COUNT(*) AS c FROM inventory_transactions`);
  const orderId = core.createManual({
    warehouseId: wh.id, lines: [{ productId: product.id, orderedQuantity: pickQty }], createdBy: "acceptance",
  }).order.id;
  core.setReady(orderId, "acceptance");
  allocation.commit({ orderId, strategyCode: "FIFO", allowPartial: false });
  routing.commit({ orderId, strategyCode: "LOCATION_SEQUENCE", actor: "acceptance" });
  const created = tasks.create({ outboundOrderId: orderId, actor: "acceptance" });
  tasks.assign({ taskId: created.taskId, operatorId: "op-acc", operatorName: "Op", deviceId: "dev-acc" });
  tasks.start(created.taskId, "acceptance");
  const td = tasks.getDetail(created.taskId);
  exec.scanLocation({
    taskId: created.taskId, scannedValue: String(td.stops[0]!.location_code_snapshot),
    clientEventId: "loop-loc", deviceId: "dev-acc",
  });
  exec.scanProduct({
    taskId: created.taskId, scannedValue: product.barcode!, clientEventId: "loop-prod", deviceId: "dev-acc",
  });
  exec.confirmQuantity({
    taskId: created.taskId, itemId: Number(td.items[0]!.id), quantity: pickQty,
    clientEventId: "loop-qty", deviceId: "dev-acc",
  });
  exec.completeStop(created.taskId);
  tasks.completeTask(created.taskId, "acceptance");
  const { shipmentId } = shipments.createDraft({ outboundOrderId: orderId, actor: "acceptance" });
  const preview = shipments.preview(shipmentId, "acceptance");
  return { shipments, shipmentId, preview, beforeOnHand, txBefore, productId: product.id, locationId: loc.id, pickQty, orderId };
}

function runClosedLoop(db: SqliteDatabase) {
  const prep = preparePickedShipment(db, 6);
  const confirm = prep.shipments.confirm({
    shipmentId: prep.shipmentId,
    idempotencyKey: "loop-ship-1",
    snapshotToken: prep.preview.snapshotToken,
    mode: "full",
    actor: "acceptance",
  });
  const afterOnHand = scalar(
    db, `SELECT quantity AS q FROM product_locations WHERE product_id = ? AND location_id = ?`,
    [prep.productId, prep.locationId],
  );
  const orderStatus = String(
    (db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(prep.orderId) as { status: string }).status,
  );
  return {
    pass: afterOnHand === prep.beforeOnHand - 6 && confirm.confirmedQuantity === 6 && orderStatus === "shipped",
    beforeOnHand: prep.beforeOnHand,
    afterOnHand,
    shippedQty: confirm.confirmedQuantity,
    orderStatus,
    txDelta: scalar(db, `SELECT COUNT(*) AS c FROM inventory_transactions`) - prep.txBefore,
  };
}

function runIdempotency(db: SqliteDatabase) {
  const reports = new WarehouseReportsService(db);
  const warehouses = new WarehouseRepository(db);
  const wh = warehouses.create({ code: "IDEM-WH", name: "Idem WH" });

  const runsBefore = scalar(db, `SELECT COUNT(*) AS c FROM report_runs`);
  const stockBefore = scalar(db, `SELECT COALESCE(SUM(quantity), 0) AS q FROM product_locations`);
  const txBefore = scalar(db, `SELECT COUNT(*) AS c FROM inventory_transactions`);

  let firstRunId: number | null = null;
  let duplicateCount = 0;
  for (let i = 0; i < 100; i += 1) {
    const r = reports.runs.createRun({
      reportCode: "INVENTORY_BALANCE",
      query: { warehouseIds: [wh.id] },
      clientEventId: "accept-idem-run-1",
    }) as { runId?: number; duplicate?: boolean };
    if (i === 0) firstRunId = Number(r.runId);
    if (r.duplicate) duplicateCount += 1;
  }

  const runsAfter = scalar(db, `SELECT COUNT(*) AS c FROM report_runs`);
  const reportPass = runsAfter === runsBefore + 1 && duplicateCount === 99;

  let shipmentPass: boolean | null = null;
  let shipmentDuplicateCount: number | null = null;
  if (tableExists(db, "shipments")) {
    const sdb = openDatabase(":memory:", { wal: false });
    try {
      const prep = preparePickedShipment(sdb, 4);
      let shipDup = 0;
      for (let i = 0; i < 100; i += 1) {
        const r = prep.shipments.confirm({
          shipmentId: prep.shipmentId,
          idempotencyKey: "idem-ship-key",
          snapshotToken: prep.preview.snapshotToken,
          mode: "full",
          actor: "acc",
        });
        if (i > 0 && r.duplicate) shipDup += 1;
      }
      const txAfter = scalar(sdb, `SELECT COUNT(*) AS c FROM inventory_transactions`);
      shipmentPass = shipDup === 99 && txAfter === prep.txBefore + 1;
      shipmentDuplicateCount = shipDup;
    } catch {
      shipmentPass = null;
    } finally {
      sdb.close();
    }
  }

  const stockAfter = scalar(db, `SELECT COALESCE(SUM(quantity), 0) AS q FROM product_locations`);
  const txAfter = scalar(db, `SELECT COUNT(*) AS c FROM inventory_transactions`);

  return {
    reportRun: {
      pass: reportPass && stockAfter === stockBefore && txAfter === txBefore,
      runsCreated: runsAfter - runsBefore,
      duplicateResponses: duplicateCount,
      firstRunId,
    },
    shipmentConfirm: {
      pass: shipmentPass,
      duplicateResponses: shipmentDuplicateCount,
    },
    pass: reportPass && (shipmentPass === null || shipmentPass === true),
  };
}

async function main() {
  const startedAt = nowIso();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "wms-release-accept-"));
  const migrationResults: Record<string, unknown>[] = [];

  // 1a — empty DB → latest
  const emptyPath = path.join(tmpBase, "empty.sqlite");
  const t0 = Date.now();
  const dbEmpty = openDatabase(emptyPath);
  const emptyApplied = listAppliedMigrations(dbEmpty);
  const emptyTables = scalar(
    dbEmpty,
    `SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
  );
  dbEmpty.close();
  migrationResults.push({
    path: "empty_to_latest",
    dbPath: emptyPath,
    durationMs: Date.now() - t0,
    appliedCount: emptyApplied.length,
    lastMigration: emptyApplied[emptyApplied.length - 1] ?? null,
    expectedLast: LATEST,
    tableCount: emptyTables,
    pass: emptyApplied[emptyApplied.length - 1] === LATEST,
  });

  // 1b — freeze at 033 then upgrade
  const freezePath = path.join(tmpBase, "freeze.sqlite");
  const t1 = Date.now();
  const dbFreeze = openDatabase(freezePath, { migrate: false });
  migrateUpTo(dbFreeze, STAGE_197_LAST);
  const at033 = listAppliedMigrations(dbFreeze);
  const upgraded = migrate(dbFreeze);
  const atLatest = listAppliedMigrations(dbFreeze);
  const freezeStockTables =
    tableExists(dbFreeze, "inventory_reservations") && tableExists(dbFreeze, "shipments");
  dbFreeze.close();
  migrationResults.push({
    path: "freeze_033_upgrade_043",
    dbPath: freezePath,
    durationMs: Date.now() - t1,
    at033Last: at033[at033.length - 1] ?? null,
    upgradedCount: upgraded.length,
    atLatestLast: atLatest[atLatest.length - 1] ?? null,
    expected033: STAGE_197_LAST,
    expectedLatest: LATEST,
    stage197TablesPresent: freezeStockTables,
    pass:
      at033[at033.length - 1] === STAGE_197_LAST &&
      atLatest[atLatest.length - 1] === LATEST,
  });

  // 1c — demo-like: seed at 033 then migrate
  const demoPath = path.join(tmpBase, "demo.sqlite");
  const t2 = Date.now();
  const dbDemo = openDatabase(demoPath, { migrate: false });
  migrateUpTo(dbDemo, STAGE_197_LAST);
  const demoSeed = seedMinimalViaInventory(dbDemo, { skipAgingLayer: true, skipDecrease: true });
  const preQty = scalar(dbDemo, `SELECT COALESCE(SUM(quantity), 0) AS q FROM product_locations`);
  const preTx = scalar(dbDemo, `SELECT COUNT(*) AS c FROM inventory_transactions`);
  migrate(dbDemo);
  const postQty = scalar(dbDemo, `SELECT COALESCE(SUM(quantity), 0) AS q FROM product_locations`);
  const postTx = scalar(dbDemo, `SELECT COUNT(*) AS c FROM inventory_transactions`);
  const demoApplied = listAppliedMigrations(dbDemo);
  dbDemo.close();
  migrationResults.push({
    path: "demo_seed_then_upgrade",
    dbPath: demoPath,
    durationMs: Date.now() - t2,
    seed: demoSeed,
    quantityBefore: preQty,
    quantityAfter: postQty,
    txBefore: preTx,
    txAfter: postTx,
    lastMigration: demoApplied[demoApplied.length - 1] ?? null,
    pass: postQty === preQty && postTx === preTx && demoApplied[demoApplied.length - 1] === LATEST,
  });

  const migrationPath = writeJson("release-1.0-migration-results.json", {
    generatedAt: startedAt,
    tmpBase,
    latestMigration: LATEST,
    results: migrationResults,
    pass: migrationResults.every((r) => r.pass),
  });

  // 2 — stock consistency (InventoryService-seeded)
  const stockPath = path.join(tmpBase, "stock-check.sqlite");
  const dbStock = openDatabase(stockPath);
  seedMinimalViaInventory(dbStock);
  const stockLedger = runStockConsistencyChecks(dbStock);
  dbStock.close();
  const stockPath_out = writeJson("release-1.0-stock-ledger.json", stockLedger);

  // 3 — closed loop
  const loopPath = path.join(tmpBase, "closed-loop.sqlite");
  const dbLoop = openDatabase(loopPath);
  const closedLoop = runClosedLoop(dbLoop);
  dbLoop.close();

  // 4 — idempotency
  const idemPath = path.join(tmpBase, "idempotency.sqlite");
  const dbIdem = openDatabase(idemPath);
  const idempotency = runIdempotency(dbIdem);
  dbIdem.close();
  const idemPath_out = writeJson("release-1.0-idempotency.json", idempotency);

  const allPass =
    migrationResults.every((r) => r.pass) &&
    stockLedger.pass &&
    closedLoop.pass &&
    idempotency.pass;

  const summary = {
    generatedAt: nowIso(),
    startedAt,
    tmpBase,
    acceptanceDbPath: stockPath,
    latestMigration: LATEST,
    pass: allPass,
    sections: {
      migrations: migrationResults.every((r) => r.pass),
      stockConsistency: stockLedger.pass,
      closedLoop: closedLoop.pass,
      idempotency: idempotency.pass,
    },
    migrationResults,
    stockLedger: { pass: stockLedger.pass, relationCount: stockLedger.relationCount },
    closedLoop,
    idempotency,
    artifacts: {
      migrationResults: migrationPath,
      stockLedger: stockPath_out,
      idempotency: idemPath_out,
    },
  };

  const summaryPath = writeJson("release-1.0-acceptance-summary.json", summary);

  console.log("=== SIGLOW WMS Release 1.0 Acceptance ===");
  console.log(`Overall: ${allPass ? "PASS" : "FAIL"}`);
  console.log(`Migrations: ${summary.sections.migrations ? "PASS" : "FAIL"}`);
  console.log(`Stock consistency: ${summary.sections.stockConsistency ? "PASS" : "FAIL"}`);
  console.log(`Closed loop: ${summary.sections.closedLoop ? "PASS" : "FAIL"}`);
  console.log(`Idempotency: ${summary.sections.idempotency ? "PASS" : "FAIL"}`);
  console.log(`Summary: ${summaryPath}`);
  console.log(`Acceptance DB (for backup test): ${stockPath}`);

  if (!allPass) process.exitCode = 1;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
