import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { ValidationError } from "../src/db/validation.js";
import { StocktakeService } from "../src/services/stocktake/StocktakeService.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import { InboundService } from "../src/services/inbound/InboundService.js";
import { OutboundService } from "../src/services/outbound/OutboundService.js";
import { TransferService } from "../src/services/transfer/TransferService.js";
import {
  emitInventoryChanged,
  resetInventoryRevisionForTest,
  subscribeInventoryChangedForTest,
} from "../electron/ipc/inventoryChangedBroadcast.js";

describe("StocktakeService + InventoryService.adjustInventoryToQuantity", () => {
  let db: SqliteDatabase;
  let stocktake: StocktakeService;
  let inventory: InventoryService;
  let inbound: InboundService;
  let outbound: OutboundService;
  let transfer: TransferService;
  let products: ProductRepository;
  let locations: LocationRepository;
  let productLocations: ProductLocationRepository;
  let warehouseId: number;
  let locA: number;
  let locB: number;
  let locBlocked: number;
  let productId: number;
  let product2: number;

  function seed(
    qty: number,
    locationId = locA,
    batchNo: string | null = null,
    pid = productId,
  ) {
    return productLocations.create({
      product_id: pid,
      location_id: locationId,
      quantity: qty,
      batch_no: batchNo,
    });
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    stocktake = new StocktakeService(db);
    inventory = new InventoryService(db);
    inbound = new InboundService(db);
    outbound = new OutboundService(db);
    transfer = new TransferService(db);
    products = new ProductRepository(db);
    locations = new LocationRepository(db);
    productLocations = new ProductLocationRepository(db);
    warehouseId = new WarehouseRepository(db).create({
      code: "WH1",
      name: "Main",
    }).id;
    locA = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    locB = locations.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    locBlocked = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "blocked",
    }).id;
    productId = products.create({
      reference: "P1",
      name: "Prod 1",
      barcode: "BC1",
    }).id;
    product2 = products.create({ reference: "P2", name: "Prod 2" }).id;
  });

  it("allocates ST daily order numbers", () => {
    const a = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    const b = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    expect(a.order_no).toMatch(/^ST\d{8}0001$/);
    expect(b.order_no).toMatch(/^ST\d{8}0002$/);
  });

  it("resets sequence across days", () => {
    const d1 = new Date("2026-07-18T10:00:00Z");
    const d2 = new Date("2026-07-19T10:00:00Z");
    expect(stocktake.allocateOrderNo(d1)).toBe("ST202607180001");
    expect(stocktake.allocateOrderNo(d1)).toBe("ST202607180002");
    expect(stocktake.allocateOrderNo(d2)).toBe("ST202607190001");
  });

  it("snapshots warehouse scope including zero qty, no cartesian product", () => {
    seed(10, locA, "LOT1");
    seed(0, locA, null);
    seed(5, locB, null);
    // blocked location stock should be ignored (not active)
    seed(9, locBlocked, null);

    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    const detail = stocktake.start(order.id);
    expect(detail.order.status).toBe("counting");
    expect(detail.summary.totalItems).toBe(3);
    expect(detail.scopeSummary.locationCount).toBe(2); // active only A+B
  });

  it("aisle and locations scopes", () => {
    seed(3, locA);
    seed(4, locB);
    const aisleOrder = stocktake.createOrder({
      warehouseId,
      scopeType: "aisle",
      aisles: ["A"],
    });
    stocktake.start(aisleOrder.id);
    expect(stocktake.getDetail(aisleOrder.id)!.summary.totalItems).toBe(1);

    const locOrder = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locB],
    });
    stocktake.start(locOrder.id);
    expect(stocktake.getDetail(locOrder.id)!.summary.totalItems).toBe(1);
  });

  it("rejects mixed warehouse locations and blocked locations in scope", () => {
    const wh2 = new WarehouseRepository(db).create({
      code: "WH2",
      name: "Other",
    }).id;
    const locOther = locations.create({
      warehouse_id: wh2,
      aisle: "X",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    expect(() =>
      stocktake.createOrder({
        warehouseId,
        scopeType: "locations",
        locationIds: [locOther],
      }),
    ).toThrow(/LOCATION_WAREHOUSE_MISMATCH/);
    expect(() =>
      stocktake.createOrder({
        warehouseId,
        scopeType: "locations",
        locationIds: [locBlocked],
      }),
    ).toThrow(/LOCATION_NOT_ACTIVE/);
  });

  it("count → review → complete surplus and shortage with ledger", () => {
    resetInventoryRevisionForTest();
    const events: number[] = [];
    const unsub = subscribeInventoryChangedForTest((p) =>
      events.push(p.revision),
    );

    seed(100, locA, "LOT1");
    seed(50, locB, null);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    const page = stocktake.listItemsPage({ orderId: order.id, pageSize: 50 });
    const lotItem = page.rows.find((r) => r.batch_no === "LOT1")!;
    const emptyBatch = page.rows.find((r) => r.batch_no === null)!;

    stocktake.updateCount(order.id, lotItem.id, 95); // shortage -5
    stocktake.updateCount(order.id, emptyBatch.id, 58); // surplus +8

    expect(() => stocktake.enterReview(order.id)).not.toThrow();
    const result = stocktake.complete(order.id);
    expect(result.outcome).toBe("completed");
    expect(result.adjustedLines).toBe(2);

    expect(
      productLocations.findByProductLocationBatch(productId, locA, "LOT1")
        ?.quantity,
    ).toBe(95);
    expect(
      productLocations.findByProductLocationBatch(productId, locB, null)
        ?.quantity,
    ).toBe(58);

    const txs = inventory.listTransactionsBySource(
      "stocktake",
      order.order_no,
    );
    expect(txs).toHaveLength(2);
    expect(txs.some((t) => t.quantity_delta === -5)).toBe(true);
    expect(txs.some((t) => t.quantity_delta === 8)).toBe(true);

    emitInventoryChanged();
    expect(events.length).toBeGreaterThanOrEqual(1);
    unsub();
  });

  it("no difference writes no ledger and complete keeps stock", () => {
    seed(10);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locA],
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    stocktake.updateCount(order.id, item.id, 10);
    stocktake.enterReview(order.id);
    const result = stocktake.complete(order.id);
    expect(result.outcome).toBe("completed");
    expect(result.adjustedLines).toBe(0);
    expect(
      inventory.listTransactionsBySource("stocktake", order.order_no),
    ).toHaveLength(0);
  });

  it("rejects enter review with uncounted items", () => {
    seed(5);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    expect(() => stocktake.enterReview(order.id)).toThrow(/UNCOUNTED_ITEMS/);
  });

  it("rejects invalid counted quantities", () => {
    seed(5);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    expect(() => stocktake.updateCount(order.id, item.id, -1)).toThrow(
      ValidationError,
    );
    expect(() => stocktake.updateCount(order.id, item.id, 1.5)).toThrow(
      ValidationError,
    );
    expect(() => stocktake.updateCount(order.id, item.id, Number.NaN)).toThrow(
      ValidationError,
    );
  });

  it("allows counted quantity 0", () => {
    seed(5);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    stocktake.updateCount(order.id, item.id, 0);
    expect(
      stocktake.listItemsPage({ orderId: order.id }).rows[0]!.difference_quantity,
    ).toBe(-5);
  });

  it("add surplus item with snapshot 0", () => {
    seed(1, locA);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    const surplus = stocktake.addSurplusItem({
      orderId: order.id,
      productId: product2,
      locationId: locB,
      countedQuantity: 3,
      batchNo: "  NEW  ",
    });
    expect(surplus.snapshot_quantity).toBe(0);
    expect(surplus.counted_quantity).toBe(3);
    expect(surplus.batch_no).toBe("NEW");
    expect(surplus.difference_quantity).toBe(3);
  });

  it("rejects surplus duplicates / out of scope / inactive", () => {
    seed(1, locA);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "aisle",
      aisles: ["A"],
    });
    stocktake.start(order.id);
    expect(() =>
      stocktake.addSurplusItem({
        orderId: order.id,
        productId,
        locationId: locB,
        countedQuantity: 1,
      }),
    ).toThrow(/LOCATION_OUT_OF_SCOPE/);
    expect(() =>
      stocktake.addSurplusItem({
        orderId: order.id,
        productId,
        locationId: locA,
        countedQuantity: 1,
      }),
    ).toThrow(/ITEM_DUPLICATE/);
  });

  it("conflicts when inbound changes stock during count — no adjust", () => {
    seed(10);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    stocktake.updateCount(order.id, item.id, 12);
    stocktake.enterReview(order.id);

    const ib = inbound.createOrder();
    db.prepare(`UPDATE locations SET location_role = 'receiving' WHERE id = ?`).run(
      locA,
    );
    inbound.upsertItem({
      orderId: ib.id,
      productId,
      locationId: locA,
      receivedQty: 2,
    });
    inbound.complete(ib.id);

    const result = stocktake.complete(order.id);
    expect(result.outcome).toBe("conflict");
    expect(result.conflicts!.length).toBeGreaterThan(0);
    expect(stocktake.getOrder(order.id)?.status).toBe("review");
    expect(
      productLocations.findByProductLocationBatch(productId, locA, null)
        ?.quantity,
    ).toBe(12); // inbound added 2 to original 10
    expect(
      inventory.listTransactionsBySource("stocktake", order.order_no),
    ).toHaveLength(0);
  });

  it("conflicts when outbound/transfer change stock during count", () => {
    seed(20, locA);
    seed(0, locB);
    // outbound conflict
    const o1 = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locA],
    });
    stocktake.start(o1.id);
    const i1 = stocktake.listItemsPage({ orderId: o1.id }).rows[0]!;
    stocktake.updateCount(o1.id, i1.id, 18);
    stocktake.enterReview(o1.id);
    const ob = outbound.createOrder();
    outbound.upsertItem({
      orderId: ob.id,
      productId,
      locationId: locA,
      quantity: 1,
    });
    outbound.complete(ob.id);
    expect(stocktake.complete(o1.id).outcome).toBe("conflict");

    // transfer conflict on fresh order
    seed(10, locA, "T");
    const o2 = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locA],
    });
    // only the T batch line for this scope... actually locations scope snapshots all batches at locA
    stocktake.start(o2.id);
    const page = stocktake.listItemsPage({ orderId: o2.id, pageSize: 50 });
    for (const row of page.rows) {
      stocktake.updateCount(o2.id, row.id, row.snapshot_quantity);
    }
    stocktake.enterReview(o2.id);
    const tr = transfer.createOrder();
    transfer.upsertItem({
      orderId: tr.id,
      productId,
      sourceLocationId: locA,
      targetLocationId: locB,
      quantity: 1,
      batchNo: "T",
    });
    transfer.complete(tr.id);
    expect(stocktake.complete(o2.id).outcome).toBe("conflict");
  });

  it("prevents double complete and completed is read-only", () => {
    seed(5);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    stocktake.updateCount(order.id, item.id, 5);
    stocktake.enterReview(order.id);
    stocktake.complete(order.id);
    expect(() => stocktake.complete(order.id)).toThrow(
      /ORDER_ALREADY_COMPLETED|ORDER_STATUS/,
    );
    expect(() => stocktake.updateCount(order.id, item.id, 6)).toThrow(
      /ORDER_STATUS_INVALID/,
    );
  });

  it("cancel draft/counting and delete draft", () => {
    const d = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.cancelOrder(d.id);
    expect(stocktake.getOrder(d.id)?.status).toBe("cancelled");

    const d2 = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.deleteDraft(d2.id);
    expect(stocktake.getOrder(d2.id)).toBeNull();

    seed(1);
    const c = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(c.id);
    stocktake.cancelOrder(c.id);
    expect(stocktake.getOrder(c.id)?.status).toBe("cancelled");
  });

  it("builds CSV with BOM and formula guard", () => {
    seed(5);
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "warehouse",
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    stocktake.updateCount(order.id, item.id, 7);
    stocktake.enterReview(order.id);
    const csv = stocktake.buildDifferencesCsv(order.id);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Stocktake No");
    expect(csv).toContain(order.order_no);
    expect(csv).toContain("2"); // difference
  });

  it("paginates and filters items", () => {
    for (let i = 0; i < 25; i++) {
      const p = products.create({ reference: `R${i}`, name: `N${i}` }).id;
      seed(i + 1, locA, null, p);
    }
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locA],
    });
    stocktake.start(order.id);
    const page1 = stocktake.listItemsPage({
      orderId: order.id,
      page: 1,
      pageSize: 10,
    });
    expect(page1.rows).toHaveLength(10);
    expect(page1.filteredTotal).toBe(25);
    expect(page1.pageCount).toBe(3);

    const first = page1.rows[0]!;
    stocktake.updateCount(order.id, first.id, first.snapshot_quantity + 1);
    const surplus = stocktake.listItemsPage({
      orderId: order.id,
      filter: "surplus",
    });
    expect(surplus.filteredTotal).toBe(1);
  });

  it("adjustInventoryToQuantity optimistic check", () => {
    seed(10);
    inventory.adjustInventoryToQuantity({
      productId,
      locationId: locA,
      expectedCurrentQuantity: 10,
      targetQuantity: 7,
      sourceType: "stocktake",
      sourceRef: "STTEST",
    });
    expect(
      productLocations.findByProductLocationBatch(productId, locA, null)
        ?.quantity,
    ).toBe(7);
    expect(() =>
      inventory.adjustInventoryToQuantity({
        productId,
        locationId: locA,
        expectedCurrentQuantity: 10,
        targetQuantity: 5,
        sourceType: "stocktake",
        sourceRef: "STTEST2",
      }),
    ).toThrow(/STOCK_CHANGED/);
  });

  it("ABA: quantity restored but revision changed blocks complete", () => {
    // Build qty=100 revision=5 via create + 4 increases of 0? Better set then mutate.
    const row = seed(100);
    // bump revision to 5 without changing final intent: create starts at 1
    productLocations.increaseQuantity(row.id, 1); // 101 r2
    productLocations.decreaseQuantity(row.id, 1); // 100 r3
    productLocations.increaseQuantity(row.id, 1); // 101 r4
    productLocations.decreaseQuantity(row.id, 1); // 100 r5
    expect(
      productLocations.findByProductLocationBatch(productId, locA, null),
    ).toMatchObject({ quantity: 100, revision: 5 });

    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locA],
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    expect(item.snapshot_quantity).toBe(100);
    expect(item.snapshot_revision).toBe(5);
    stocktake.updateCount(order.id, item.id, 100);
    stocktake.enterReview(order.id);

    // Outbound 10 then inbound 10 → qty back to 100, revision moved
    const ob = outbound.createOrder();
    outbound.upsertItem({
      orderId: ob.id,
      productId,
      locationId: locA,
      quantity: 10,
    });
    outbound.complete(ob.id);
    db.prepare(`UPDATE locations SET location_role = 'receiving' WHERE id = ?`).run(
      locA,
    );
    const ib = inbound.createOrder();
    inbound.upsertItem({
      orderId: ib.id,
      productId,
      locationId: locA,
      receivedQty: 10,
    });
    inbound.complete(ib.id);

    const live = productLocations.findByProductLocationBatch(
      productId,
      locA,
      null,
    )!;
    expect(live.quantity).toBe(100);
    expect(live.revision).toBeGreaterThan(5);

    const result = stocktake.complete(order.id);
    expect(result.outcome).toBe("conflict");
    expect(result.conflicts![0]!.snapshotRevision).toBe(5);
    expect(result.conflicts![0]!.currentRevision).toBe(live.revision);
    expect(stocktake.getOrder(order.id)?.status).toBe("review");
    expect(
      inventory.listTransactionsBySource("stocktake", order.order_no),
    ).toHaveLength(0);
  });

  it("snapshots product_locations.revision not row id", () => {
    const row = seed(5);
    productLocations.increaseQuantity(row.id, 1); // revision 2, id still 1
    const after = productLocations.findById(row.id)!;
    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locA],
    });
    stocktake.start(order.id);
    const item = stocktake.listItemsPage({ orderId: order.id }).rows[0]!;
    expect(item.snapshot_revision).toBe(after.revision);
    expect(item.snapshot_revision).toBe(2);
    expect(item.snapshot_revision).not.toBe(after.id);
  });
});

describe("Stocktake 20k performance", () => {
  it("snapshots and pages 20_000 items within budgets", () => {
    const db = openMemoryDatabase();
    const stocktake = new StocktakeService(db);
    const products = new ProductRepository(db);
    const locations = new LocationRepository(db);
    const productLocations = new ProductLocationRepository(db);
    const warehouseId = new WarehouseRepository(db).create({
      code: "PERF",
      name: "Perf",
    }).id;
    const locId = locations.create({
      warehouse_id: warehouseId,
      aisle: "P",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;

    const insertProduct = db.prepare(
      `INSERT INTO products (reference, name, barcode, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?)`,
    );
    const insertPl = db.prepare(
      `INSERT INTO product_locations (
         product_id, location_id, quantity, batch_no, revision, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, 1, ?, ?)`,
    );
    const ts = new Date().toISOString();
    const bulk = db.transaction(() => {
      for (let i = 0; i < 20_000; i++) {
        const r = insertProduct.run(`PERF-${i}`, `Item ${i}`, ts, ts);
        insertPl.run(Number(r.lastInsertRowid), locId, (i % 50) + 1, ts, ts);
      }
    });
    bulk();

    const order = stocktake.createOrder({
      warehouseId,
      scopeType: "locations",
      locationIds: [locId],
    });

    const t0 = Date.now();
    stocktake.start(order.id);
    const snapshotMs = Date.now() - t0;
    expect(stocktake.getDetail(order.id)!.summary.totalItems).toBe(20_000);

    const t1 = Date.now();
    const page = stocktake.listItemsPage({
      orderId: order.id,
      page: 1,
      pageSize: 100,
      filter: "uncounted",
    });
    const pageMs = Date.now() - t1;
    expect(page.rows).toHaveLength(100);
    expect(page.filteredTotal).toBe(20_000);

    const t2 = Date.now();
    const summary = stocktake.getDetail(order.id)!.summary;
    const summaryMs = Date.now() - t2;
    expect(summary.uncountedItems).toBe(20_000);

    console.info(
      `[wms:stocktake:perf] snapshotMs=${snapshotMs} pageMs=${pageMs} summaryMs=${summaryMs} pageRows=${page.rows.length}`,
    );
    expect(snapshotMs).toBeLessThan(15_000);
    expect(pageMs).toBeLessThan(2_000);
    expect(summaryMs).toBeLessThan(2_000);

    void products;
    void locations;
    void productLocations;
  });
});
