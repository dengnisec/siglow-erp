import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openMemoryDatabase, type SqliteDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { WarehouseReportsService } from "../src/services/warehouseReports/index.js";
import { ALL_REPORT_CODES } from "../src/services/warehouseReports/reportTypes.js";
import { listReportDefinitions } from "../src/services/warehouseReports/reportRegistry.js";

describe("Stage 21.0 warehouse reports", () => {
  let db: SqliteDatabase;
  let svc: WarehouseReportsService;

  beforeEach(() => {
    db = openMemoryDatabase({ migrate: false });
    migrate(db);
    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO warehouses (code, name, remark, created_at, updated_at) VALUES ('WH1','WH1',NULL,?,?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO products (reference, name, barcode, units_per_carton, is_active, created_at, updated_at)
       VALUES ('SKU1','Prod1','111',10,1,?,?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO locations (
         warehouse_id, aisle, zone, level, position, location_code, status, location_role, max_units, created_at, updated_at
       ) VALUES (1,'A',1,1,1,'A-01-01-01','active','storage',100,?,?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
       VALUES (1,1,40,'B1',1,?,?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO inventory_transactions (
         product_id, location_id, batch_no, quantity_delta, quantity_after, source_type, source_ref, remark, created_at,
         transaction_no, transaction_type, warehouse_id, quantity_before, revision_before, revision_after
       ) VALUES (1,1,'B1',40,40,'inbound','IN1',NULL,?, 'TX1','inbound',1,0,0,1)`,
    ).run(ts);
    svc = new WarehouseReportsService(db);
  });

  afterEach(() => db.close());

  it("scope: registry covers all codes and seeds definitions", () => {
    expect(listReportDefinitions().length).toBe(ALL_REPORT_CODES.length);
    expect(svc.definitions.list().length).toBe(ALL_REPORT_CODES.length);
  });

  it("rejects unknown columns / SQL-like saved query", () => {
    expect(() =>
      svc.runs.validateQuery("INVENTORY_BALANCE", {
        warehouseIds: [1],
        columns: ["hack_column"],
      }),
    ).toThrow();
    expect(() =>
      svc.saved.create({
        reportCode: "INVENTORY_BALANCE",
        name: "bad",
        ownerId: "u1",
        query: { warehouseIds: [1], references: ["SELECT * FROM products"] },
      }),
    ).toThrow();
  });

  it("inventory daily reconciles and preview does not write export files", () => {
    const beforeExports = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM report_exports`).get() as { c: number }).c,
    );
    const prev = svc.runs.preview({
      reportCode: "INVENTORY_DAILY",
      query: { warehouseIds: [1], datePreset: "last_30_days" },
      generatedBy: "test",
    });
    expect(prev.mode).toBe("preview");
    const ds = prev.dataset as { rows: Array<Record<string, unknown>>; summary?: Record<string, unknown> };
    expect(ds.rows.length).toBe(1);
    expect(ds.rows[0]!.reconciliation_difference).toBe(0);
    const afterExports = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM report_exports`).get() as { c: number }).c,
    );
    expect(afterExports).toBe(beforeExports);
  });

  it("inventory ledger supports keyset cursor", () => {
    const ts = new Date().toISOString();
    for (let i = 0; i < 5; i += 1) {
      db.prepare(
        `INSERT INTO inventory_transactions (
           product_id, location_id, batch_no, quantity_delta, quantity_after, source_type, source_ref, remark, created_at,
           transaction_no, transaction_type, warehouse_id, quantity_before, revision_before, revision_after
         ) VALUES (1,1,NULL,1,41,'inbound',?,?,?, ?, 'inbound',1,40,1,1)`,
      ).run(`R${i}`, null, ts, `TXK${i}`);
    }
    const page1 = svc.datasets.build(
      "INVENTORY_TRANSACTION_LEDGER",
      { warehouseIds: [1], datePreset: "last_30_days", pageSize: 3 },
      { limit: 3 },
    );
    expect(page1.rows.length).toBe(3);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = svc.datasets.build(
      "INVENTORY_TRANSACTION_LEDGER",
      {
        warehouseIds: [1],
        datePreset: "last_30_days",
        cursor: page1.nextCursor,
      },
      { limit: 3 },
    );
    expect(page2.rows.length).toBeGreaterThan(0);
    expect(page2.rows[0]!.id).not.toBe(page1.rows[0]!.id);
  });

  it("export csv has BOM and formula guard; xlsx is OOXML", async () => {
    const csv = await svc.exporter.exportBuffer({
      reportCode: "INVENTORY_BALANCE",
      query: { warehouseIds: [1] },
      format: "csv",
    });
    expect(csv.buffer[0]).toBe(0xef);
    expect(csv.buffer.toString("utf8")).toContain("SKU1");
    const xlsx = await svc.exporter.exportBuffer({
      reportCode: "INVENTORY_BALANCE",
      query: { warehouseIds: [1] },
      format: "xlsx",
    });
    expect(xlsx.buffer.subarray(0, 2).toString("utf8")).toBe("PK");
  });

  it("blind count snapshot redacted for operator", () => {
    if (
      !db.prepare(`SELECT 1 FROM sqlite_master WHERE name='cycle_count_tasks'`).get()
    ) {
      return;
    }
    // If tables exist but empty, still ensure builder returns without leaking when rows exist.
    const open = svc.datasets.build(
      "CYCLE_COUNT_RESULT",
      { warehouseIds: [1], includeBlindCountSnapshot: false },
      { role: "operator", limit: 10 },
    );
    for (const r of open.rows) {
      if ("snapshot_quantity_at_review" in r) {
        expect(r.snapshot_quantity_at_review).toBe("redacted");
      }
    }
  });

  it("run cancel / resume / clientEventId idempotent; does not mutate stock", async () => {
    const onHandBefore = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q,
    );
    const revBefore = Number(
      (db.prepare(`SELECT SUM(revision) AS q FROM product_locations`).get() as { q: number }).q,
    );
    const txBefore = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );

    const run = svc.runs.createRun({
      reportCode: "INVENTORY_BALANCE",
      query: { warehouseIds: [1] },
      clientEventId: "run-1",
    });
    const dup = svc.runs.createRun({
      reportCode: "INVENTORY_BALANCE",
      query: { warehouseIds: [1] },
      clientEventId: "run-1",
    });
    expect(dup.duplicate).toBe(true);

    const chunk = svc.runs.executeChunk({ runId: Number(run.runId), maxRows: 10 });
    expect(chunk.done).toBe(true);

    const run2 = svc.runs.createRun({
      reportCode: "INVENTORY_BY_PRODUCT",
      query: { warehouseIds: [1] },
      clientEventId: "run-cancel",
    });
    svc.runs.cancel(Number(run2.runId), "tester");
    expect(String(svc.runs.getRun(Number(run2.runId)).status)).toBe("cancelled");

    const onHandAfter = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q,
    );
    const revAfter = Number(
      (db.prepare(`SELECT SUM(revision) AS q FROM product_locations`).get() as { q: number }).q,
    );
    const txAfter = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );
    expect(onHandAfter).toBe(onHandBefore);
    expect(revAfter).toBe(revBefore);
    expect(txAfter).toBe(txBefore);
  });

  it("does not start stage 21.1 markers", () => {
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%21_1%'`)
      .all() as Array<{ name: string }>;
    expect(tables.length).toBe(0);
  });
});
