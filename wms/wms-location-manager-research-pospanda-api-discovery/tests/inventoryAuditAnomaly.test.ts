import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryAuditAnomalyService } from "../src/services/inventoryAudit/InventoryAuditAnomalyService.js";
import { IntegrationService } from "../src/services/integration/IntegrationService.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";

describe("InventoryAuditAnomalyService", () => {
  let db: SqliteDatabase;
  let anomaly: InventoryAuditAnomalyService;
  let inventory: InventoryService;
  let productId: number;
  let locationId: number;
  let locationId2: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    anomaly = new InventoryAuditAnomalyService(db);
    inventory = new InventoryService(db);
    const warehouse = new WarehouseRepository(db).create({ code: "WH-A", name: "Anomaly WH" });
    const locations = new LocationRepository(db);
    locationId = locations.create({
      warehouse_id: warehouse.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    locationId2 = locations.create({
      warehouse_id: warehouse.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "active",
    }).id;
    productId = new ProductRepository(db).create({
      reference: "ANOM-1",
      name: "Anomaly product",
    }).id;
  });

  function inbound(quantity: number, sourceRef = "INB-1") {
    return inventory.increaseInventory({
      productId,
      locationId,
      quantity,
      audit: {
        transactionType: "inbound",
        sourceType: "inbound_order",
        sourceRef,
        sourceId: 1,
      },
    });
  }

  it("allocates sequential ASCAN-YYYYMMDD-###### scan numbers and starts running", () => {
    const scan1 = anomaly.startScan({ scanType: "full" });
    const scan2 = anomaly.startScan({ scanType: "full" });
    expect(scan1.scan_no).toMatch(/^ASCAN-\d{8}-\d{6}$/);
    expect(scan2.scan_no).not.toBe(scan1.scan_no);
    expect(scan1.status).toBe("running");
  });

  it("runs a clean ledger to completion with zero anomalies", () => {
    inbound(10);
    inventory.decreaseInventory({
      productId,
      locationId,
      quantity: 4,
      audit: { transactionType: "outbound", sourceType: "outbound_order", sourceRef: "OUT-1", sourceId: 2 },
    });
    const scan = anomaly.startScan({ scanType: "full" });
    const completed = anomaly.runScanToCompletion(scan.id, 500);
    expect(completed.status).toBe("completed");
    expect(completed.anomaly_count).toBe(0);
    expect(completed.scanned_count).toBe(2);
  });

  it("detects quantity_equation_broken when a ledger row's arithmetic is corrupted", () => {
    const { transactionId } = inbound(10);
    db.prepare("UPDATE inventory_transactions SET quantity_after = 999 WHERE id = ?").run(
      transactionId,
    );
    const scan = anomaly.startScan({ scanType: "full" });
    const completed = anomaly.runScanToCompletion(scan.id);
    expect(completed.anomaly_count).toBeGreaterThanOrEqual(1);
    const page = anomaly.listAnomalies({ anomalyType: "quantity_equation_broken" });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.transaction_id).toBe(transactionId);
    expect(page.rows[0]?.severity).toBe("critical");
  });

  it("detects timeline_gap when a later transaction's quantity_before does not chain from the prior quantity_after", () => {
    const first = inbound(10);
    const second = inbound(5, "INB-2");
    db.prepare("UPDATE inventory_transactions SET quantity_before = 999 WHERE id = ?").run(
      second.transactionId,
    );
    const scan = anomaly.startScan({ scanType: "full" });
    anomaly.runScanToCompletion(scan.id);
    const page = anomaly.listAnomalies({ anomalyType: "timeline_gap" });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.transaction_id).toBe(second.transactionId);
    void first;
  });

  it("detects revision_not_advanced when revision_after skips ahead of revision_before + 1", () => {
    const { transactionId } = inbound(10);
    db.prepare("UPDATE inventory_transactions SET revision_after = 9 WHERE id = ?").run(
      transactionId,
    );
    const scan = anomaly.startScan({ scanType: "full" });
    anomaly.runScanToCompletion(scan.id);
    const page = anomaly.listAnomalies({ anomalyType: "revision_not_advanced" });
    expect(page.rows).toHaveLength(1);
  });

  it("detects transfer_unbalanced when a transfer pair's legs do not net to zero", () => {
    inbound(10);
    inventory.transferInventory({
      productId,
      sourceLocationId: locationId,
      targetLocationId: locationId2,
      quantity: 4,
      sourceRef: "XFER-1",
    });
    // Corrupt one leg so the pair no longer nets to zero.
    db.prepare(
      `UPDATE inventory_transactions SET quantity_delta = -5, quantity_after = quantity_before - 5
       WHERE transaction_type = 'transfer_out'`,
    ).run();
    const scan = anomaly.startScan({ scanType: "full" });
    anomaly.runScanToCompletion(scan.id);
    const page = anomaly.listAnomalies({ anomalyType: "transfer_unbalanced" });
    expect(page.rows).toHaveLength(1);
  });

  it("detects source_ref_missing when a business source_type has no source_id", () => {
    inventory.increaseInventory({
      productId,
      locationId,
      quantity: 5,
      audit: {
        transactionType: "inbound",
        sourceType: "inbound_order",
        sourceRef: "INB-NOID",
      },
    });
    const scan = anomaly.startScan({ scanType: "full" });
    anomaly.runScanToCompletion(scan.id);
    const page = anomaly.listAnomalies({ anomalyType: "source_ref_missing" });
    expect(page.rows).toHaveLength(1);
  });

  it("detects operator_missing_for_correction on a correction without an operatorId", () => {
    const { transactionId } = inbound(10);
    inventory.createCorrection({
      originalTransactionId: transactionId,
      mode: "correction",
      requestedDelta: 2,
      reasonCode: "RECOUNT",
    });
    const scan = anomaly.startScan({ scanType: "full" });
    anomaly.runScanToCompletion(scan.id);
    const page = anomaly.listAnomalies({ anomalyType: "operator_missing_for_correction" });
    expect(page.rows).toHaveLength(1);
  });

  it("detects inventory_without_transaction for stock created outside the ledger", () => {
    db.prepare(
      `INSERT INTO product_locations (product_id, location_id, quantity, created_at, updated_at)
       VALUES (?, ?, 7, ?, ?)`,
    ).run(productId, locationId, new Date().toISOString(), new Date().toISOString());
    const scan = anomaly.startScan({ scanType: "full" });
    anomaly.runScanToCompletion(scan.id);
    const page = anomaly.listAnomalies({ anomalyType: "inventory_without_transaction" });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.product_id).toBe(productId);
  });

  it("detects integration_link_conflict / integration_link_failed from external_entity_links", () => {
    const integration = new IntegrationService(db);
    const source = integration.ensureMockSource();
    integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-1",
      payload: { a: 1 },
      forcedSyncStatus: "conflict",
    });
    integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-2",
      payload: { a: 1 },
      forcedSyncStatus: "failed",
    });
    const scan = anomaly.startScan({ scanType: "integration" });
    anomaly.runScanToCompletion(scan.id);
    expect(anomaly.listAnomalies({ anomalyType: "integration_link_conflict" }).rows).toHaveLength(1);
    expect(anomaly.listAnomalies({ anomalyType: "integration_link_failed" }).rows).toHaveLength(1);
  });

  it("re-scanning does not duplicate an already-open anomaly", () => {
    const { transactionId } = inbound(10);
    db.prepare("UPDATE inventory_transactions SET quantity_after = 999 WHERE id = ?").run(
      transactionId,
    );
    anomaly.runScanToCompletion(anomaly.startScan({ scanType: "full" }).id);
    anomaly.runScanToCompletion(anomaly.startScan({ scanType: "full" }).id);
    const page = anomaly.listAnomalies({ anomalyType: "quantity_equation_broken" });
    expect(page.rows).toHaveLength(1);
  });

  it("updateAnomalyStatus transitions to resolved and stamps resolved_at", () => {
    const { transactionId } = inbound(10);
    db.prepare("UPDATE inventory_transactions SET quantity_after = 999 WHERE id = ?").run(
      transactionId,
    );
    anomaly.runScanToCompletion(anomaly.startScan({ scanType: "full" }).id);
    const [found] = anomaly.listAnomalies({ anomalyType: "quantity_equation_broken" }).rows;
    const updated = anomaly.updateAnomalyStatus(found!.id, "resolved", "fixed manually");
    expect(updated.status).toBe("resolved");
    expect(updated.resolved_at).not.toBeNull();
    expect(updated.resolution_note).toBe("fixed manually");
  });

  it("cancelScan stops the next batch and marks the run cancelled", () => {
    for (let i = 0; i < 5; i += 1) inbound(1, `INB-${i}`);
    const scan = anomaly.startScan({ scanType: "full" });
    anomaly.cancelScan(scan.id);
    const result = anomaly.runScanBatch(scan.id, 2);
    expect(result.done).toBe(true);
    expect(result.scanRun.status).toBe("cancelled");
  });

  it("processes large transaction sets across multiple small batches (resumable by id)", () => {
    for (let i = 0; i < 12; i += 1) inbound(1, `INB-${i}`);
    const scan = anomaly.startScan({ scanType: "full" });
    let batches = 0;
    let result = anomaly.runScanBatch(scan.id, 5);
    batches += 1;
    while (!result.done) {
      result = anomaly.runScanBatch(scan.id, 5);
      batches += 1;
    }
    expect(batches).toBeGreaterThanOrEqual(3);
    expect(result.scanRun.status).toBe("completed");
    expect(result.scanRun.scanned_count).toBe(12);
  });

  it("listAnomalies paginates with a keyset cursor", () => {
    for (let i = 0; i < 3; i += 1) {
      const { transactionId } = inbound(1, `INB-${i}`);
      db.prepare("UPDATE inventory_transactions SET quantity_after = quantity_after + 100 WHERE id = ?").run(
        transactionId,
      );
    }
    anomaly.runScanToCompletion(anomaly.startScan({ scanType: "full" }).id);
    const filter = { anomalyType: "quantity_equation_broken" as const };
    const firstPage = anomaly.listAnomalies(filter, { pageSize: 2 });
    expect(firstPage.rows).toHaveLength(2);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = anomaly.listAnomalies(filter, {
      pageSize: 2,
      cursor: firstPage.nextCursor ?? null,
    });
    expect(secondPage.rows).toHaveLength(1);
    expect(secondPage.hasMore).toBe(false);
  });
});
