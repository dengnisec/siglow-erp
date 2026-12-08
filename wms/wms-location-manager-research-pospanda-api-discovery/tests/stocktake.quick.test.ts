import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  buildProductRevisionToken,
  StocktakeQuickService,
  StocktakeService,
} from "../src/services/stocktake/index.js";

describe("Stage 16.2 quick count", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let stocktake: StocktakeService;
  let quick: StocktakeQuickService;
  let inventory: InventoryService;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);
    stocktake = new StocktakeService(db);
    quick = new StocktakeQuickService(db);
    inventory = new InventoryService(db);
  });

  function seed() {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const locA = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const locB = locations.create({
      warehouse_id: wh.id,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "905001",
      name: "Lamp",
      barcode: "8053630050015",
    });
    const p2 = products.create({
      reference: "905002",
      name: "Bulb",
      barcode: "8053630050022",
    });
    productLocations.create({
      product_id: p1.id,
      location_id: locA.id,
      quantity: 10,
      batch_no: "L1",
    });
    productLocations.create({
      product_id: p1.id,
      location_id: locB.id,
      quantity: 5,
      batch_no: null,
    });
    productLocations.create({
      product_id: p2.id,
      location_id: locA.id,
      quantity: 3,
    });
    return { wh, locA, locB, p1, p2 };
  }

  it("defaults old-style creates to detailed and keeps detailed flow", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
    });
    expect(order.count_mode).toBe("detailed");
    const started = stocktake.start(order.id);
    expect(started.summary.totalItems).toBeGreaterThan(0);
  });

  it("creates quick orders and rejects detailed APIs", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    expect(order.count_mode).toBe("quick");
    expect(() => stocktake.start(order.id)).toThrow(/QUICK_MODE_USE_QUICK_START/);
  });

  it("accumulates same barcode across scans and supports void", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    const a = quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 10,
    });
    expect(a.accumulatedQuantity).toBe(10);
    const b = quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 15,
      scannedAt: "2026-07-19T15:00:00.000Z",
    });
    expect(b.accumulatedQuantity).toBe(25);

    quick.voidEntry(order.id, a.entryId, { voidReason: "typo" });
    const after = quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 1,
    });
    // 15 remaining + 1
    expect(after.accumulatedQuantity).toBe(16);

    const entries = quick.listEntriesPage({ orderId: order.id, pageSize: 50 });
    expect(entries.rows.some((r) => r.voided_at != null)).toBe(true);
  });

  it("rejects unknown barcode and invalid qty", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    expect(() =>
      quick.scan({ orderId: order.id, barcode: "NOPE", quantity: 1 }),
    ).toThrow(/BARCODE_NOT_FOUND/);
    expect(() =>
      quick.scan({
        orderId: order.id,
        barcode: "8053630050015",
        quantity: 0,
      }),
    ).toThrow(/INVALID_QUANTITY/);
  });

  it("snapshots product totals and classifies match surplus shortage unscanned", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    // system p1 = 15 → match
    quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 15,
    });
    // system p2 = 3 → surplus
    quick.scan({
      orderId: order.id,
      barcode: "8053630050022",
      quantity: 10,
    });
    const page = quick.listSummaryPage({ orderId: order.id, filter: "all" });
    const byRef = Object.fromEntries(page.rows.map((r) => [r.reference, r]));
    expect(byRef["905001"]?.status).toBe("match");
    expect(byRef["905002"]?.status).toBe("surplus");

    // New order where p2 is unscanned
    const order2 = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order2.id);
    quick.scan({
      orderId: order2.id,
      barcode: "8053630050015",
      quantity: 1,
    });
    const unscanned = quick.listSummaryPage({
      orderId: order2.id,
      filter: "unscanned",
    });
    expect(unscanned.rows.some((r) => r.reference === "905002")).toBe(true);
  });

  it("detects location move with same total via revision token", () => {
    const { wh, locB, p1 } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 15,
    });

    const rows = db
      .prepare(
        `SELECT id, location_id, quantity, batch_no FROM product_locations WHERE product_id = ?`,
      )
      .all(p1.id) as Array<{
      id: number;
      location_id: number;
      quantity: number;
      batch_no: string | null;
    }>;
    for (const row of rows) {
      inventory.adjustInventoryToQuantity({
        productId: p1.id,
        locationId: row.location_id,
        batchNo: row.batch_no,
        expectedCurrentQuantity: row.quantity,
        targetQuantity: 0,
        sourceType: "adjustment",
        sourceRef: "test-move-out",
      });
    }
    inventory.adjustInventoryToQuantity({
      productId: p1.id,
      locationId: locB.id,
      batchNo: "MOVED",
      expectedCurrentQuantity: 0,
      targetQuantity: 15,
      sourceType: "adjustment",
      sourceRef: "test-move-in",
    });

    const summary = quick.listSummaryPage({
      orderId: order.id,
      filter: "changed_during_count",
    });
    expect(
      summary.rows.some(
        (r) => r.productId === p1.id && r.inventoryChangedDuringCount,
      ),
    ).toBe(true);
  });

  it("enters review, blocks scan, completes without inventory txn", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 15,
    });
    quick.enterReview(order.id);
    expect(() =>
      quick.scan({
        orderId: order.id,
        barcode: "8053630050015",
        quantity: 1,
      }),
    ).toThrow(/ORDER_STATUS_INVALID/);

    const beforeTxn = (
      db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as {
        c: number;
      }
    ).c;
    quick.complete(order.id);
    const afterTxn = (
      db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as {
        c: number;
      }
    ).c;
    expect(afterTxn).toBe(beforeTxn);
    expect(stocktake.getOrder(order.id)!.status).toBe("completed");
  });

  it("creates detailed review from quick differences", () => {
    const { wh, p1 } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 99,
    });
    quick.enterReview(order.id);
    const created = quick.createDetailedReview({
      quickOrderId: order.id,
      productIds: [p1.id],
    });
    expect(created.detailedOrder.count_mode).toBe("detailed");
    expect(created.detailedOrder.source_type).toBe("quick_stocktake");
    expect(created.detailedOrder.source_ref).toBe(order.order_no);
    expect(created.detailedOrder.status).toBe("counting");
    expect(created.itemCount).toBeGreaterThan(0);
  });

  it("revision token is order-stable", () => {
    const a = buildProductRevisionToken([
      { locationId: 2, batchNo: "B", quantity: 1, revision: 1 },
      { locationId: 1, batchNo: null, quantity: 2, revision: 3 },
    ]);
    const b = buildProductRevisionToken([
      { locationId: 1, batchNo: null, quantity: 2, revision: 3 },
      { locationId: 2, batchNo: "B", quantity: 1, revision: 1 },
    ]);
    expect(a).toBe(b);
    expect(a).toHaveLength(64);
  });

  it("CSV exports include BOM and voided rows", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    const scan = quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 2,
    });
    quick.voidEntry(order.id, scan.entryId, { voidReason: "err" });
    const csv = quick.buildEntriesCsv(order.id);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Y");
    const summaryCsv = quick.buildSummaryCsv(order.id);
    expect(summaryCsv.startsWith("\uFEFF")).toBe(true);
    expect(summaryCsv).toContain("905001");
  });

  it("entries page filters barcode/voided and batches accumulate", () => {
    const { wh } = seed();
    const order = stocktake.createOrder({
      warehouseId: wh.id,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    quick.scan({ orderId: order.id, barcode: "8053630050015", quantity: 3 });
    const second = quick.scan({
      orderId: order.id,
      barcode: "8053630050015",
      quantity: 4,
    });
    quick.voidEntry(order.id, second.entryId, { voidReason: "oops" });
    const active = quick.listEntriesPage({
      orderId: order.id,
      page: 1,
      pageSize: 100,
      barcode: "8053630050015",
      voided: "active",
    });
    expect(active.totalRows).toBe(1);
    expect(active.rows[0]!.accumulated_quantity).toBe(3);
    const voided = quick.listEntriesPage({
      orderId: order.id,
      voided: "voided",
    });
    expect(voided.totalRows).toBe(1);
  });
});
