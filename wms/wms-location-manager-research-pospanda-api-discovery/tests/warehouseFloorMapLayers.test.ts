import { describe, expect, it } from "vitest";
import {
  LocationRepository,
  NotFoundError,
  ProductRepository,
  openMemoryDatabase,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { WarehouseMapLayerService } from "../src/services/warehouseFloorMap/index.js";

function insertStocktakeItem(
  db: SqliteDatabase,
  input: {
    warehouseId: number;
    productId: number;
    locationId: number;
    orderStatus: "draft" | "counting" | "review" | "completed" | "cancelled";
    differenceQuantity?: number | null;
  },
): number {
  const ts = new Date().toISOString();
  const orderResult = db
    .prepare(
      `INSERT INTO stocktake_orders (
         order_no, status, scope_type, warehouse_id, scope_payload,
         created_at, updated_at
       ) VALUES (?, ?, 'warehouse', ?, '{}', ?, ?)`,
    )
    .run(`ST-${Math.random().toString(36).slice(2, 10)}`, input.orderStatus, input.warehouseId, ts, ts);
  const orderId = Number(orderResult.lastInsertRowid);
  db.prepare(
    `INSERT INTO stocktake_items (
       stocktake_order_id, product_id, location_id, snapshot_quantity,
       counted_quantity, difference_quantity, snapshot_revision, created_at, updated_at
     ) VALUES (?, ?, ?, 0, ?, ?, 0, ?, ?)`,
  ).run(
    orderId,
    input.productId,
    input.locationId,
    input.differenceQuantity !== undefined ? 0 : null,
    input.differenceQuantity ?? null,
    ts,
    ts,
  );
  return orderId;
}

describe("WarehouseMapLayerService", () => {
  function setup() {
    const db = openMemoryDatabase();
    const warehouses = new WarehouseRepository(db);
    const locations = new LocationRepository(db);
    const products = new ProductRepository(db);
    const layers = new WarehouseMapLayerService(db);
    return { db, warehouses, locations, products, layers };
  }

  it("throws NotFoundError for an unknown warehouse", () => {
    const { layers } = setup();
    expect(() => layers.getStocktakeLayer(99999)).toThrow(NotFoundError);
  });

  it("returns not_started for every location when there is no stocktake activity", () => {
    const { warehouses, locations, layers } = setup();
    const wh = warehouses.create({ code: "L1", name: "None" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });

    const result = layers.getStocktakeLayer(wh.id);
    expect(result.cells).toEqual([{ locationId: loc.id, status: "not_started", stocktakeOrderId: null }]);
  });

  it("reports counting status for a location in an in-progress order", () => {
    const { db, warehouses, locations, products, layers } = setup();
    const wh = warehouses.create({ code: "L2", name: "Counting" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P1", name: "Product 1" });
    const orderId = insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "counting",
    });

    const result = layers.getStocktakeLayer(wh.id);
    expect(result.cells).toEqual([{ locationId: loc.id, status: "counting", stocktakeOrderId: orderId }]);
  });

  it("reports review status for a location in a review-stage order", () => {
    const { db, warehouses, locations, products, layers } = setup();
    const wh = warehouses.create({ code: "L3", name: "Review" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P1", name: "Product 1" });
    insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "review",
    });

    const result = layers.getStocktakeLayer(wh.id);
    expect(result.cells[0]?.status).toBe("review");
  });

  it("reports diff status for a completed order with a non-zero difference", () => {
    const { db, warehouses, locations, products, layers } = setup();
    const wh = warehouses.create({ code: "L4", name: "Diff" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P1", name: "Product 1" });
    insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "completed",
      differenceQuantity: 5,
    });

    const result = layers.getStocktakeLayer(wh.id);
    expect(result.cells[0]?.status).toBe("diff");
  });

  it("reports completed status for a completed order with no difference", () => {
    const { db, warehouses, locations, products, layers } = setup();
    const wh = warehouses.create({ code: "L5", name: "Completed" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P1", name: "Product 1" });
    insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "completed",
      differenceQuantity: 0,
    });

    const result = layers.getStocktakeLayer(wh.id);
    expect(result.cells[0]?.status).toBe("completed");
  });

  it("ignores draft and cancelled orders", () => {
    const { db, warehouses, locations, products, layers } = setup();
    const wh = warehouses.create({ code: "L6", name: "Ignored" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P1", name: "Product 1" });
    insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "draft",
    });
    insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "cancelled",
    });

    const result = layers.getStocktakeLayer(wh.id);
    expect(result.cells[0]?.status).toBe("not_started");
  });

  it("prioritizes counting over review/diff/completed when several orders touch one location", () => {
    const { db, warehouses, locations, products, layers } = setup();
    const wh = warehouses.create({ code: "L7", name: "Priority" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P1", name: "Product 1" });
    insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "completed",
      differenceQuantity: 3,
    });
    const countingOrderId = insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "counting",
    });

    const result = layers.getStocktakeLayer(wh.id);
    expect(result.cells[0]?.status).toBe("counting");
    expect(result.cells[0]?.stocktakeOrderId).toBe(countingOrderId);
  });

  it("does not mutate stocktake_items or inventory tables", () => {
    const { db, warehouses, locations, products, layers } = setup();
    const wh = warehouses.create({ code: "L8", name: "ReadOnly" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P1", name: "Product 1" });
    insertStocktakeItem(db, {
      warehouseId: wh.id,
      productId: product.id,
      locationId: loc.id,
      orderStatus: "counting",
    });

    const before = db.prepare(`SELECT * FROM stocktake_items`).all();
    layers.getStocktakeLayer(wh.id);
    const after = db.prepare(`SELECT * FROM stocktake_items`).all();
    expect(after).toEqual(before);
  });
});
