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
import { OutboundService } from "../src/services/outbound/OutboundService.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  emitInventoryChanged,
  resetInventoryRevisionForTest,
  subscribeInventoryChangedForTest,
} from "../electron/ipc/inventoryChangedBroadcast.js";

describe("OutboundService + InventoryService.decreaseInventory", () => {
  let db: SqliteDatabase;
  let outbound: OutboundService;
  let inventory: InventoryService;
  let products: ProductRepository;
  let locations: LocationRepository;
  let productLocations: ProductLocationRepository;
  let warehouseId: number;
  let locationId: number;
  let locationBlocked: number;
  let locationInactive: number;
  let productId: number;

  function seedStock(
    qty: number,
    locId = locationId,
    batchNo: string | null = null,
  ) {
    productLocations.create({
      product_id: productId,
      location_id: locId,
      quantity: qty,
      batch_no: batchNo,
    });
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    outbound = new OutboundService(db);
    inventory = new InventoryService(db);
    products = new ProductRepository(db);
    locations = new LocationRepository(db);
    productLocations = new ProductLocationRepository(db);
    const wh = new WarehouseRepository(db).create({
      code: "WH1",
      name: "Main",
    });
    warehouseId = wh.id;
    locationId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    locationBlocked = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "blocked",
    }).id;
    locationInactive = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 3,
      status: "inactive",
    }).id;
    productId = products.create({ reference: "P1", name: "Prod 1" }).id;
  });

  it("allocates unique daily order numbers OB…", () => {
    const a = outbound.createOrder();
    const b = outbound.createOrder();
    expect(a.order_no).toMatch(/^OB\d{8}0001$/);
    expect(b.order_no).toMatch(/^OB\d{8}0002$/);
    expect(a.order_no.slice(0, 10)).toBe(b.order_no.slice(0, 10));
  });

  it("draft → picking → completed decreases stock and writes OUT ledger", () => {
    resetInventoryRevisionForTest();
    const events: number[] = [];
    const unsub = subscribeInventoryChangedForTest((p) =>
      events.push(p.revision),
    );

    seedStock(10, locationId, "LOT1");
    const order = outbound.createOrder();
    expect(order.status).toBe("draft");

    outbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 4,
      batchNo: "  LOT1  ",
    });
    expect(outbound.getOrder(order.id)?.status).toBe("picking");

    outbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 2,
      batchNo: "LOT1",
    });
    const detail = outbound.getDetail(order.id)!;
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]!.quantity).toBe(6);
    expect(detail.items[0]!.batch_no).toBe("LOT1");

    const completed = outbound.complete(order.id);
    expect(completed.order.status).toBe("completed");
    expect(completed.order.completed_at).toBeTruthy();

    expect(
      productLocations.findByProductLocationBatch(productId, locationId, "LOT1")
        ?.quantity,
    ).toBe(4);

    const txs = inventory.listTransactionsBySource(
      "outbound",
      order.order_no,
    );
    expect(txs).toHaveLength(1);
    expect(txs[0]!.quantity_delta).toBe(-6);
    expect(txs[0]!.location_id).toBe(locationId);
    expect(txs[0]!.source_type).toBe("outbound_order");
    expect(txs[0]!.transaction_type).toBe("outbound");

    emitInventoryChanged();
    expect(events.length).toBeGreaterThanOrEqual(1);
    unsub();
  });

  it("empty batch normalizes to null", () => {
    seedStock(5);
    const order = outbound.createOrder();
    outbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 2,
      batchNo: "   ",
    });
    outbound.complete(order.id);
    expect(
      productLocations.findByProductLocationBatch(productId, locationId, null)
        ?.quantity,
    ).toBe(3);
    expect(
      outbound.getDetail(order.id)!.items[0]!.batch_no,
    ).toBeNull();
  });

  it("rejects insufficient stock on upsert", () => {
    seedStock(1);
    const order = outbound.createOrder();
    expect(() =>
      outbound.upsertItem({
        orderId: order.id,
        productId,
        locationId,
        quantity: 5,
      }),
    ).toThrow(/INSUFFICIENT_STOCK/);
  });

  it("rejects inactive and blocked locations", () => {
    seedStock(5, locationId);
    seedStock(5, locationInactive);
    const order = outbound.createOrder();
    expect(() =>
      outbound.upsertItem({
        orderId: order.id,
        productId,
        locationId: locationInactive,
        quantity: 1,
      }),
    ).toThrow(/LOCATION_NOT_ACTIVE/);
    expect(() =>
      outbound.upsertItem({
        orderId: order.id,
        productId,
        locationId: locationBlocked,
        quantity: 1,
      }),
    ).toThrow(/LOCATION_NOT_ACTIVE/);
  });

  it("rolls back complete when location becomes blocked", () => {
    seedStock(5);
    const order = outbound.createOrder();
    outbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 3,
    });
    locations.update(locationId, { status: "blocked" });
    expect(() => outbound.complete(order.id)).toThrow(/LOCATION_NOT_ACTIVE/);
    expect(
      productLocations.findByProductLocationBatch(productId, locationId, null)
        ?.quantity,
    ).toBe(5);
    expect(outbound.getOrder(order.id)?.status).toBe("picking");
    expect(
      inventory.listTransactionsBySource("outbound", order.order_no),
    ).toHaveLength(0);
  });

  it("returns STOCK_CHANGED when stock drops before complete", () => {
    seedStock(5);
    const order = outbound.createOrder();
    outbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 4,
    });
    const row = productLocations.findByProductLocationBatch(
      productId,
      locationId,
      null,
    )!;
    productLocations.decreaseQuantity(row.id, 3);
    expect(() => outbound.complete(order.id)).toThrow(/STOCK_CHANGED/);
    expect(
      productLocations.findByProductLocationBatch(productId, locationId, null)
        ?.quantity,
    ).toBe(2);
  });

  it("prevents double complete", () => {
    seedStock(3);
    const order = outbound.createOrder();
    outbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 2,
    });
    outbound.complete(order.id);
    expect(() => outbound.complete(order.id)).toThrow(
      /ORDER_ALREADY_COMPLETED|ORDER_STATUS/,
    );
    expect(
      productLocations.findByProductLocationBatch(productId, locationId, null)
        ?.quantity,
    ).toBe(1);
  });

  it("cancel and delete draft only", () => {
    const order = outbound.createOrder();
    outbound.cancelOrder(order.id);
    expect(outbound.getOrder(order.id)?.status).toBe("cancelled");

    const d = outbound.createOrder();
    outbound.deleteDraft(d.id);
    expect(outbound.getOrder(d.id)).toBeNull();

    seedStock(2);
    const r = outbound.createOrder();
    outbound.upsertItem({
      orderId: r.id,
      productId,
      locationId,
      quantity: 1,
    });
    expect(() => outbound.cancelOrder(r.id)).toThrow(/ORDER_STATUS_INVALID/);
  });

  it("InventoryService.decreaseInventory writes outbound ledger", () => {
    seedStock(8);
    inventory.decreaseInventory({
      productId,
      locationId,
      quantity: 3,
      sourceType: "outbound",
      sourceRef: "OBTEST",
    });
    expect(
      productLocations.findByProductLocationBatch(productId, locationId, null)
        ?.quantity,
    ).toBe(5);
    const txs = inventory.listTransactionsBySource("outbound", "OBTEST");
    expect(txs).toHaveLength(1);
    expect(txs[0]!.quantity_delta).toBe(-3);
  });

  it("rejects invalid quantity", () => {
    seedStock(5);
    const order = outbound.createOrder();
    expect(() =>
      outbound.upsertItem({
        orderId: order.id,
        productId,
        locationId,
        quantity: 0,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      outbound.upsertItem({
        orderId: order.id,
        productId,
        locationId,
        quantity: 1.5,
      }),
    ).toThrow(ValidationError);
  });

  it("completed orders are read-only", () => {
    seedStock(2);
    const order = outbound.createOrder();
    outbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 1,
    });
    outbound.complete(order.id);
    expect(() =>
      outbound.upsertItem({
        orderId: order.id,
        productId,
        locationId,
        quantity: 1,
      }),
    ).toThrow(/ORDER_STATUS_INVALID/);
  });
});
