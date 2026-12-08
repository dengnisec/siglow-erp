import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openMemoryDatabase, type SqliteDatabase } from "../src/db/index.js";
import { WarehouseRepository } from "../src/db/repositories/WarehouseRepository.js";
import { ValidationError } from "../src/db/validation.js";
import { FolderScanOrchestrator } from "../src/services/integration/FolderScanOrchestrator.js";
import { IntegrationService } from "../src/services/integration/IntegrationService.js";
import { StagingOutboundService } from "../src/services/integration/StagingOutboundService.js";

const REQUIRED_HEADER =
  "order_id,order_no,revision,status,warehouse_code,line_id,line_no,product_reference,barcode,description,quantity,uom";

function tableCount(db: SqliteDatabase, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
}

describe("FolderScanOrchestrator", () => {
  let db: SqliteDatabase;
  let integration: IntegrationService;
  let staging: StagingOutboundService;
  let warehouses: WarehouseRepository;
  let orchestrator: FolderScanOrchestrator;
  let tmpDir: string;
  let sourceCode: string;
  let warehouseId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    integration = new IntegrationService(db);
    staging = new StagingOutboundService(db);
    warehouses = new WarehouseRepository(db);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-erp-orchestrator-"));
    orchestrator = new FolderScanOrchestrator(db, tmpDir);

    sourceCode = "FOLDER-ERP-1";
    const warehouse = warehouses.create({ code: "WH1", name: "Main" });
    warehouseId = warehouse.id;
    integration.createSource({
      sourceCode,
      sourceName: "Folder ERP",
      sourceType: "erp",
      connectionMode: "folder",
      adapterCode: "folder_csv_sales_order",
      configJson: JSON.stringify({ fileStabilitySeconds: 0, defaultWarehouseId: warehouseId }),
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeReadyFile(fileName: string, content: string): void {
    const status = orchestrator.getStatus(sourceCode);
    fs.writeFileSync(path.join(status.dirs.inbound.ready, fileName), content, "utf8");
  }

  it("getStatus() throws for an unknown source", () => {
    expect(() => orchestrator.getStatus("DOES-NOT-EXIST")).toThrow();
  });

  it("start()/stop() toggle the timer flag without waiting for the interval", () => {
    expect(orchestrator.getStatus(sourceCode).isTimerRunning).toBe(false);
    orchestrator.start(sourceCode);
    expect(orchestrator.getStatus(sourceCode).isTimerRunning).toBe(true);
    orchestrator.stop(sourceCode);
    expect(orchestrator.getStatus(sourceCode).isTimerRunning).toBe(false);
  });

  it("skips a freshly discovered file until it has been stable across two scans, then processes it", async () => {
    writeReadyFile("orders.csv", `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,2,PCS\n`);

    const firstScan = await orchestrator.scanOnce(sourceCode, "manual");
    expect(firstScan.filesDiscovered).toBe(1);
    expect(firstScan.filesProcessed).toBe(0);
    expect(firstScan.filesSkippedUnstable).toBe(1);

    const secondScan = await orchestrator.scanOnce(sourceCode, "manual");
    expect(secondScan.filesProcessed).toBe(1);
    expect(secondScan.files[0]!.outcome).toBe("processed");
    expect(secondScan.files[0]!.ordersCreated).toBe(1);

    const dirs = orchestrator.getStatus(sourceCode).dirs;
    expect(fs.existsSync(path.join(dirs.inbound.processed, "orders.csv"))).toBe(true);
    expect(fs.existsSync(path.join(dirs.outbound.sent, "orders.result.csv"))).toBe(true);

    const ingestFile = db
      .prepare(`SELECT status FROM integration_ingest_files WHERE original_filename = 'orders.csv'`)
      .get() as { status: string };
    expect(ingestFile.status).toBe("processed");

    const orders = staging.listOrders({ filter: { sourceId: integration.getSourceByCode(sourceCode)!.id }, pageSize: 10 });
    expect(orders.rows).toHaveLength(1);
    // No REF-1 product exists yet, so the line is unmatched -> needs_review (never auto-created).
    expect(orders.rows[0]!.status).toBe("needs_review");
    expect(orders.rows[0]!.warehouse_id).toBe(warehouseId);
  });

  it("detects a duplicate file by source_id+file_hash and routes it to duplicate/ without creating a second order", async () => {
    const csv = `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,2,PCS\n`;
    writeReadyFile("orders-a.csv", csv);
    await orchestrator.scanOnce(sourceCode, "manual");
    await orchestrator.scanOnce(sourceCode, "manual");

    writeReadyFile("orders-b.csv", csv);
    await orchestrator.scanOnce(sourceCode, "manual");
    const secondScan = await orchestrator.scanOnce(sourceCode, "manual");

    expect(secondScan.filesProcessed).toBe(1);
    expect(secondScan.files[0]!.outcome).toBe("duplicate");

    const dirs = orchestrator.getStatus(sourceCode).dirs;
    expect(fs.existsSync(path.join(dirs.inbound.duplicate, "orders-b.csv"))).toBe(true);

    const orders = staging.listOrders({ filter: { sourceId: integration.getSourceByCode(sourceCode)!.id }, pageSize: 10 });
    expect(orders.rows).toHaveLength(1);

    const dupRow = db
      .prepare(`SELECT id, status FROM integration_ingest_files WHERE original_filename = ? AND status = 'duplicate'`)
      .get("orders-b.csv") as { id: number; status: string };
    expect(dupRow).toBeTruthy();

    const forced = await orchestrator.forceImportDuplicate(dupRow.id, {
      actor: "tester",
      reason: "branch copy",
    });
    expect(forced.outcome).toBe("processed");
    expect(forced.ordersCreated + forced.ordersUpdated + forced.ordersUnchanged).toBeGreaterThanOrEqual(1);

    const afterForce = staging.listOrders({
      filter: { sourceId: integration.getSourceByCode(sourceCode)!.id },
      pageSize: 10,
    });
    // Same external order_id SO-1 → upsert updates existing; still one staging order, but force path ran.
    expect(afterForce.rows.length).toBeGreaterThanOrEqual(1);

    const abandoned = db
      .prepare(`SELECT status FROM integration_ingest_files WHERE id = ?`)
      .get(dupRow.id) as { status: string };
    expect(abandoned.status).toBe("abandoned");
  });

  it("dismisses a duplicate review without creating orders", async () => {
    const csv = `${REQUIRED_HEADER}\nSO-DISMISS,SO-DISMISS,1,open,WH1,L1,1,REF-1,,d,1,PCS\n`;
    writeReadyFile("keep.csv", csv);
    await orchestrator.scanOnce(sourceCode, "manual");
    await orchestrator.scanOnce(sourceCode, "manual");

    writeReadyFile("skip-me.csv", csv);
    await orchestrator.scanOnce(sourceCode, "manual");
    await orchestrator.scanOnce(sourceCode, "manual");

    const dupRow = db
      .prepare(`SELECT id FROM integration_ingest_files WHERE original_filename = ? AND status = 'duplicate'`)
      .get("skip-me.csv") as { id: number };
    const result = orchestrator.dismissDuplicate(dupRow.id, { actor: "tester" });
    expect(result.status).toBe("abandoned");
  });

  it("recovers files left in processing/ on startup (crash recovery) and reprocesses them", async () => {
    const dirs = orchestrator.getStatus(sourceCode).dirs;
    const csv = `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,2,PCS\n`;
    fs.writeFileSync(path.join(dirs.inbound.processing, "crashed.csv"), csv, "utf8");

    const scan = await orchestrator.scanOnce(sourceCode, "manual");
    expect(scan.recoveredFromProcessing).toEqual(["crashed.csv"]);
    expect(fs.existsSync(path.join(dirs.inbound.processing, "crashed.csv"))).toBe(false);
    expect(fs.existsSync(path.join(dirs.inbound.ready, "crashed.csv"))).toBe(true);

    const recoveryEvent = db
      .prepare(`SELECT event_type FROM integration_events WHERE event_type = 'crash_recovery_requeued'`)
      .get();
    expect(recoveryEvent).toBeTruthy();

    // Requeued file still has to pass through the stability window before being processed.
    const nextScan = await orchestrator.scanOnce(sourceCode, "manual");
    expect(nextScan.filesProcessed).toBe(1);
    expect(nextScan.files[0]!.outcome).toBe("processed");
  });

  it("a structurally invalid file fails as a whole while leaving other files unaffected", async () => {
    writeReadyFile("bad.csv", "not,the,right,header\n1,2,3,4\n");
    writeReadyFile("good.csv", `${REQUIRED_HEADER}\nSO-2,SO-2,1,open,WH1,L1,1,REF-1,,d,1,PCS\n`);
    await orchestrator.scanOnce(sourceCode, "manual");
    const scan = await orchestrator.scanOnce(sourceCode, "manual");

    const badResult = scan.files.find((f) => f.fileName === "bad.csv")!;
    const goodResult = scan.files.find((f) => f.fileName === "good.csv")!;
    expect(badResult.outcome).toBe("failed");
    expect(goodResult.outcome).toBe("processed");
    expect(goodResult.ordersCreated).toBe(1);
  });

  it("refuses a concurrent scanOnce call for the same source", async () => {
    writeReadyFile("orders.csv", `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,1,PCS\n`);
    const first = orchestrator.scanOnce(sourceCode, "manual");
    await expect(orchestrator.scanOnce(sourceCode, "manual")).rejects.toThrow(ValidationError);
    await first;
  });

  it("never writes inventory_transactions or outbound_orders rows while syncing", async () => {
    const before = {
      inventory: tableCount(db, "inventory_transactions"),
      outbound: tableCount(db, "outbound_orders"),
    };

    writeReadyFile("orders.csv", `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,2,PCS\n`);
    await orchestrator.scanOnce(sourceCode, "manual");
    await orchestrator.scanOnce(sourceCode, "manual");

    // Cancel it too, to exercise the "cancel" outcome path as well.
    writeReadyFile(
      "orders-cancel.csv",
      `${REQUIRED_HEADER}\nSO-1,SO-1,2,cancelled,WH1,L1,1,REF-1,,d,2,PCS\n`,
    );
    await orchestrator.scanOnce(sourceCode, "manual");
    await orchestrator.scanOnce(sourceCode, "manual");

    const after = {
      inventory: tableCount(db, "inventory_transactions"),
      outbound: tableCount(db, "outbound_orders"),
    };
    expect(after).toEqual(before);
  });
});
