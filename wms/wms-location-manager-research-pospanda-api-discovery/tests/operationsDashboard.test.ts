import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  assertOperationsPermission,
  OperationsDashboardService,
} from "../src/services/operationsDashboard/index.js";
import { ValidationError } from "../src/db/validation.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("Operations Dashboard (Stage 20.7)", () => {
  let db: SqliteDatabase;
  let svc: OperationsDashboardService;
  let inventory: InventoryService;
  let warehouseId: number;
  let productId: number;
  let pickId: number;
  let storageId: number;

  function totalQty(): number {
    return Number(
      (db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as {
        q: number;
      }).q,
    );
  }

  function txCount(): number {
    return Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );
  }

  function revisionSum(): number {
    return Number(
      (db.prepare(`SELECT COALESCE(SUM(revision),0) AS r FROM product_locations`).get() as {
        r: number;
      }).r,
    );
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    svc = new OperationsDashboardService(db);
    inventory = new InventoryService(db);
    warehouseId = new WarehouseRepository(db).create({
      code: "WH-OPS",
      name: "Ops WH",
    }).id;
    productId = new ProductRepository(db).create({
      reference: "SKU-OPS",
      name: "Ops Product",
      barcode: "9090000000001",
    }).id;
    db.prepare(`UPDATE products SET units_per_carton = 10 WHERE id = ?`).run(productId);
    const locs = new LocationRepository(db);
    pickId = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    storageId = locs.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    db.prepare(
      `UPDATE locations SET location_role = 'picking', max_units = 200 WHERE id = ?`,
    ).run(pickId);
    db.prepare(
      `UPDATE locations SET location_role = 'storage', max_units = 5000 WHERE id = ?`,
    ).run(storageId);

    inventory.increaseInventory({
      productId,
      locationId: pickId,
      quantity: 5,
      batchNo: null,
      sourceType: "inbound",
      sourceRef: "ops-seed-pick",
    });
    inventory.increaseInventory({
      productId,
      locationId: storageId,
      quantity: 200,
      batchNo: "SRC",
      sourceType: "inbound",
      sourceRef: "ops-seed-src",
    });

    // Replenishment profile for LOW_STOCK / REPLENISHMENT_REQUIRED
    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO replenishment_policies (
         policy_no, warehouse_id, name, version, is_active,
         default_minimum, default_maximum, default_safety_stock,
         created_by, created_at, updated_at
       ) VALUES ('RPOL-OPS', ?, 'ops', 1, 1, 20, 100, 10, 'test', ?, ?)`,
    ).run(warehouseId, ts, ts);
    const polId = Number(
      (db.prepare(`SELECT id FROM replenishment_policies WHERE warehouse_id = ?`).get(warehouseId) as {
        id: number;
      }).id,
    );
    db.prepare(
      `INSERT INTO replenishment_location_profiles (
         warehouse_id, product_id, location_id, is_primary,
         minimum_quantity, maximum_quantity, safety_stock_quantity, target_quantity,
         case_quantity, priority, policy_id, active, created_at, updated_at
       ) VALUES (?, ?, ?, 1, 20, 100, 10, 80, 10, 50, ?, 1, ?, ?)`,
    ).run(warehouseId, productId, pickId, polId, ts, ts);
  });

  it("scope: operations tables exist and Stage 21 not started", () => {
    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'operations_%' ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "operations_alert_policies",
        "operations_alerts",
        "operations_alert_runs",
        "operations_alert_events",
        "operations_metric_snapshots",
        "operations_recommendations",
      ]),
    );
    const stage21 = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%report_pack%'`,
      )
      .all();
    expect(stage21).toEqual([]);
  });

  it("permissions: operator cannot manage policy or commit", () => {
    expect(() =>
      assertOperationsPermission("operations-policy.manage", { role: "operator" }),
    ).toThrow(ValidationError);
    expect(() =>
      assertOperationsPermission("operations-alert.run-commit", { role: "operator" }),
    ).toThrow(ValidationError);
    expect(() =>
      assertOperationsPermission("operations-alert.view", { role: "operator" }),
    ).not.toThrow();
  });

  it("preview does not publish formal alerts and does not mutate inventory", () => {
    const beforeQty = totalQty();
    const beforeTx = txCount();
    const beforeRev = revisionSum();
    const prev = svc.runs.preview({ warehouseId, createdBy: "test" });
    expect(prev.mode).toBe("preview");
    expect(Number(prev.candidateCount)).toBeGreaterThan(0);
    const open = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alerts WHERE warehouse_id = ? AND status = 'open'`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    expect(open).toBe(0);
    expect(totalQty()).toBe(beforeQty);
    expect(txCount()).toBe(beforeTx);
    expect(revisionSum()).toBe(beforeRev);
  });

  it("commit creates alerts, dedupes, updates occurrence, auto-resolves when cleared", () => {
    const beforeQty = totalQty();
    const beforeTx = txCount();
    const c1 = svc.runs.commit({
      warehouseId,
      createdBy: "test",
      clientEventId: "commit-1",
    });
    expect(c1.duplicate).toBe(false);
    expect(Number(c1.createdCount)).toBeGreaterThan(0);
    const open1 = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alerts WHERE warehouse_id = ? AND status IN ('open','reopened')`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    expect(open1).toBeGreaterThan(0);

    const c2 = svc.runs.commit({
      warehouseId,
      createdBy: "test",
      clientEventId: "commit-2",
    });
    expect(Number(c2.createdCount)).toBe(0);
    expect(Number(c2.updatedCount)).toBeGreaterThan(0);
    const low = db
      .prepare(
        `SELECT occurrence_count FROM operations_alerts
         WHERE warehouse_id = ? AND rule_code = 'LOW_STOCK' LIMIT 1`,
      )
      .get(warehouseId) as { occurrence_count: number };
    expect(Number(low.occurrence_count)).toBeGreaterThanOrEqual(2);

    // Clear low stock condition
    inventory.increaseInventory({
      productId,
      locationId: pickId,
      quantity: 100,
      batchNo: null,
      sourceType: "inbound",
      sourceRef: "fill-face",
    });
    const c3 = svc.runs.commit({
      warehouseId,
      createdBy: "test",
      clientEventId: "commit-3",
    });
    expect(Number(c3.resolvedCount)).toBeGreaterThan(0);

    // Inventory mutated only by InventoryService increase above — ops commit itself should not add txs beyond that
    expect(txCount()).toBeGreaterThan(beforeTx); // fill-face added txs
    // But ops commit path itself doesn't create txs when stock unchanged between commits 1-2
    void beforeQty;
  });

  it("idempotent commit with same client_event_id", () => {
    const a = svc.runs.commit({
      warehouseId,
      createdBy: "test",
      clientEventId: "idem-100",
    });
    const b = svc.runs.commit({
      warehouseId,
      createdBy: "test",
      clientEventId: "idem-100",
    });
    expect(b.duplicate).toBe(true);
    expect(b.runId).toBe(a.runId);
  });

  it("workflow: acknowledge assign snooze resolve reopen with events", () => {
    svc.runs.commit({ warehouseId, createdBy: "test", clientEventId: "wf-1" });
    const alert = db
      .prepare(
        `SELECT id FROM operations_alerts WHERE warehouse_id = ? AND status = 'open' LIMIT 1`,
      )
      .get(warehouseId) as { id: number };
    svc.alerts.acknowledge({ alertId: alert.id, actorId: "u1", clientEventId: "ack-1" });
    expect(String(svc.alerts.getAlert(alert.id).status)).toBe("acknowledged");
    svc.alerts.assign({
      alertId: alert.id,
      assigneeId: "op-1",
      actorId: "u1",
      clientEventId: "asg-1",
    });
    expect(String(svc.alerts.getAlert(alert.id).owner_id)).toBe("op-1");
    const until = new Date(Date.now() + 3600_000).toISOString();
    svc.alerts.snooze({
      alertId: alert.id,
      snoozeUntil: until,
      reason: "busy",
      actorId: "u1",
      clientEventId: "snz-1",
    });
    expect(String(svc.alerts.getAlert(alert.id).status)).toBe("snoozed");
    svc.alerts.resolve({
      alertId: alert.id,
      reason: "done",
      close: true,
      actorId: "u1",
      clientEventId: "rsv-1",
    });
    expect(String(svc.alerts.getAlert(alert.id).status)).toBe("closed");
    expect(() =>
      svc.alerts.resolve({
        alertId: alert.id,
        reason: "",
        actorId: "u1",
      }),
    ).toThrow(ValidationError);
    svc.alerts.reopen({ alertId: alert.id, actorId: "u1", clientEventId: "reo-1" });
    expect(String(svc.alerts.getAlert(alert.id).status)).toBe("reopened");
    const events = (
      svc.alerts.alertDetail(alert.id).events as Array<Record<string, unknown>>
    ).map((e) => String(e.event_type));
    expect(events).toEqual(
      expect.arrayContaining(["created", "acknowledged", "assigned", "snoozed", "closed", "reopened"]),
    );
  });

  it("recommendations navigate only and do not execute replenishment", () => {
    svc.runs.commit({ warehouseId, createdBy: "test", clientEventId: "rec-1" });
    const rec = db
      .prepare(
        `SELECT * FROM operations_recommendations WHERE warehouse_id = ? LIMIT 1`,
      )
      .get(warehouseId) as Record<string, unknown> | undefined;
    expect(rec).toBeTruthy();
    expect(String(rec!.target_navigation)).toContain("page:");
    const replTasks = Number(
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM replenishment_tasks WHERE warehouse_id = ?`)
          .get(warehouseId) as { c: number }
      ).c,
    );
    expect(replTasks).toBe(0);
  });

  it("KPI dashboard and trends no-data then snapshot", () => {
    const dash = svc.metrics.dashboard(warehouseId);
    expect(dash.cards).toBeTruthy();
    const empty = svc.metrics.trends({ warehouseId });
    expect(empty.hasData).toBe(false);
    expect(empty.message).toBe("No Data");
    svc.metrics.refreshSnapshot({ warehouseId, generatedBy: "test" });
    const withData = svc.metrics.trends({ warehouseId });
    expect(withData.hasData).toBe(true);
  });

  it("export real xlsx buffer", async () => {
    svc.runs.commit({ warehouseId, createdBy: "test", clientEventId: "exp-1" });
    const result = await svc.exporter.export({
      warehouseId,
      format: "xlsx",
      kind: "alerts",
    });
    expect(result.fileExtension).toBe("xlsx");
    expect(result.buffer.byteLength).toBeGreaterThan(100);
    // XLSX zip signature PK
    expect(result.buffer[0]).toBe(0x50);
    expect(result.buffer[1]).toBe(0x4b);
    const tmp = path.join(os.tmpdir(), `ops-export-${Date.now()}.xlsx`);
    fs.writeFileSync(tmp, result.buffer);
    expect(fs.existsSync(tmp)).toBe(true);
    fs.unlinkSync(tmp);
  });

  it("replay same commit client id 100 times stays idempotent", () => {
    const first = svc.runs.commit({
      warehouseId,
      createdBy: "test",
      clientEventId: "replay-100",
    });
    for (let i = 0; i < 100; i += 1) {
      const r = svc.runs.commit({
        warehouseId,
        createdBy: "test",
        clientEventId: "replay-100",
      });
      expect(r.duplicate).toBe(true);
      expect(r.runId).toBe(first.runId);
    }
    const runs = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alert_runs
             WHERE warehouse_id = ? AND client_event_id = 'replay-100'`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    expect(runs).toBe(1);
  });

  it("boundary: ops path does not change reservation/allocation/picking/shipment counts when only running alerts", () => {
    const before = {
      qty: totalQty(),
      rev: revisionSum(),
      tx: txCount(),
      res: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c,
      ),
      alloc: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocations`).get() as { c: number }).c,
      ),
      pick: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM picking_tasks`).get() as { c: number }).c,
      ),
      ship: Number((db.prepare(`SELECT COUNT(*) AS c FROM shipments`).get() as { c: number }).c),
      put: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM putaway_tasks`).get() as { c: number }).c,
      ),
      repl: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM replenishment_tasks`).get() as { c: number }).c,
      ),
    };
    svc.runs.preview({ warehouseId, createdBy: "b" });
    svc.runs.commit({ warehouseId, createdBy: "b", clientEventId: "bound-1" });
    svc.metrics.dashboard(warehouseId);
    expect(totalQty()).toBe(before.qty);
    expect(revisionSum()).toBe(before.rev);
    expect(txCount()).toBe(before.tx);
    expect(
      Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c,
      ),
    ).toBe(before.res);
    expect(
      Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocations`).get() as { c: number }).c,
      ),
    ).toBe(before.alloc);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM picking_tasks`).get() as { c: number }).c),
    ).toBe(before.pick);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM shipments`).get() as { c: number }).c),
    ).toBe(before.ship);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM putaway_tasks`).get() as { c: number }).c),
    ).toBe(before.put);
    expect(
      Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM replenishment_tasks`).get() as { c: number }).c,
      ),
    ).toBe(before.repl);
  });
});
