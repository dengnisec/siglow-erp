import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";

describe("AllocationService concurrency (Stage 19.2)", () => {
  let tmpPath: string;
  let db1: Database.Database;
  let db2: Database.Database;
  let warehouseId: number;
  let productId: number;
  let locationId: number;
  let relationId: number;

  afterEach(() => {
    db1.close();
    db2.close();
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  });

  beforeEach(() => {
    tmpPath = path.join(os.tmpdir(), `wms-alloc-concurrency-${Date.now()}-${Math.random()}.db`);
    db1 = new Database(tmpPath);
    db2 = new Database(tmpPath);
    for (const db of [db1, db2]) {
      db.pragma("foreign_keys = ON");
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 5000");
    }
    migrate(db1);

    const warehouses = new WarehouseRepository(db1);
    const products = new ProductRepository(db1);
    const locations = new LocationRepository(db1);
    const productLocations = new ProductLocationRepository(db1);
    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    productId = products.create({ reference: "P1", name: "Product 1" }).id;
    locationId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    db1.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(locationId);
    relationId = productLocations.create({
      product_id: productId,
      location_id: locationId,
      quantity: 10,
    }).id;
  });

  function createReadyOrder(db: Database.Database, qty: number): number {
    const core = new OutboundOrderCoreService(db);
    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: qty }],
      createdBy: "tester",
    });
    core.setReady(detail.order.id, "tester");
    return detail.order.id;
  }

  function activeReservedTotal(db: Database.Database): number {
    return (
      db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS q FROM inventory_reservations WHERE status = 'active'`).get() as {
        q: number;
      }
    ).q;
  }

  it("never oversells 10 on_hand when two orders each want 8", async () => {
    const orderA = createReadyOrder(db1, 8);
    const orderB = createReadyOrder(db1, 8);
    const alloc1 = new AllocationService(db1);
    const alloc2 = new AllocationService(db2);

    const results = await Promise.allSettled([
      Promise.resolve().then(() => alloc1.commit({ orderId: orderA, strategyCode: "FIFO", allowPartial: false })),
      Promise.resolve().then(() => alloc2.commit({ orderId: orderB, strategyCode: "FIFO", allowPartial: false })),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled") as Array<
      PromiseFulfilledResult<ReturnType<AllocationService["commit"]>>
    >;

    const reserved = activeReservedTotal(db1);
    expect(reserved).toBeLessThanOrEqual(10);

    const onHand = db1.prepare(`SELECT quantity, revision FROM product_locations WHERE id = ?`).get(relationId) as {
      quantity: number;
      revision: number;
    };
    expect(onHand.quantity).toBe(10);

    const txnCount = (db1.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c;
    expect(txnCount).toBe(0);

    const outcomes = fulfilled.map((r) => r.value.outcome);
    expect(outcomes.filter((o) => o === "allocated").length).toBe(1);
    expect(outcomes.filter((o) => o === "shortage").length).toBe(1);
  });
});

describe("AllocationService integration (Stage 19.2)", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let allocation: AllocationService;
  let warehouseId: number;
  let productId: number;
  let locationId: number;
  let relationId: number;
  let revisionBefore: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    core = new OutboundOrderCoreService(db);
    allocation = new AllocationService(db);
    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locations = new LocationRepository(db);
    const productLocations = new ProductLocationRepository(db);
    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    productId = products.create({ reference: "P1", name: "Product 1" }).id;
    locationId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(locationId);
    relationId = productLocations.create({
      product_id: productId,
      location_id: locationId,
      quantity: 10,
    }).id;
    revisionBefore = (db.prepare(`SELECT revision FROM product_locations WHERE id = ?`).get(relationId) as {
      revision: number;
    }).revision;
  });

  function inventoryTxnCount(): number {
    return (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c;
  }

  function readyOrder(qty: number): number {
    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: qty }],
    });
    core.setReady(detail.order.id, "tester");
    return detail.order.id;
  }

  it("preview is read-only; commit allocates without touching on_hand or ledger", () => {
    const orderId = readyOrder(4);
    const preview = allocation.preview(orderId, "FIFO", false);
    expect(preview.totals.plannedQuantity).toBe(4);
    expect(inventoryTxnCount()).toBe(0);
    expect(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c,
    ).toBe(0);

    const result = allocation.commit({ orderId, strategyCode: "FIFO", allowPartial: false, actor: "tester" });
    expect(result.outcome).toBe("allocated");
    expect(result.orderStatus).toBe("allocated");

    const line = db
      .prepare(`SELECT planned_quantity, allocated_quantity, short_quantity FROM outbound_order_items WHERE order_id = ?`)
      .get(orderId) as { planned_quantity: number; allocated_quantity: number; short_quantity: number };
    expect(line.allocated_quantity).toBe(4);
    expect(line.short_quantity).toBe(0);

    const pl = db.prepare(`SELECT quantity, revision FROM product_locations WHERE id = ?`).get(relationId) as {
      quantity: number;
      revision: number;
    };
    expect(pl.quantity).toBe(10);
    expect(pl.revision).toBe(revisionBefore);
    expect(inventoryTxnCount()).toBe(0);
  });

  it("release and recalculate cycle reservations", () => {
    const orderId = readyOrder(3);
    allocation.commit({ orderId, strategyCode: "FIFO", allowPartial: false });
    const released = allocation.release({ orderId, actor: "tester", reason: "test" });
    expect(released.releasedQuantity).toBe(3);
    expect(core.getDetail(orderId)!.order.status).toBe("ready");

    const again = allocation.recalculate(orderId, "tester", "recalc");
    expect(again.outcome).toBe("allocated");
    expect(
      (db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_reservations WHERE status='active'`).get() as {
        q: number;
      }).q,
    ).toBe(3);
  });

  it("manual override selects explicit relation quantities", () => {
    const loc2 = new LocationRepository(db).create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "active",
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc2);
    const rel2 = new ProductLocationRepository(db).create({
      product_id: productId,
      location_id: loc2,
      quantity: 5,
    }).id;
    const orderId = readyOrder(4);
    const preview = allocation.preview(orderId, "MANUAL", false, [
      { orderLineId: core.getDetail(orderId)!.items[0]!.id, inventoryRelationId: rel2, quantity: 4 },
    ]);
    expect(preview.totals.plannedQuantity).toBe(4);
    const committed = allocation.commit({
      orderId,
      strategyCode: "MANUAL",
      allowPartial: false,
      manualOverrides: [
        { orderLineId: core.getDetail(orderId)!.items[0]!.id, inventoryRelationId: rel2, quantity: 4 },
      ],
    });
    expect(committed.outcome).toBe("allocated");
    const allocLoc = db
      .prepare(`SELECT location_id FROM outbound_allocations WHERE order_id = ? AND status = 'active'`)
      .get(orderId) as { location_id: number };
    expect(allocLoc.location_id).toBe(loc2);
    expect(
      (db.prepare(`SELECT quantity FROM product_locations WHERE id = ?`).get(rel2) as { quantity: number }).quantity,
    ).toBe(5);
  });
});
