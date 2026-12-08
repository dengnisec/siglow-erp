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
import { InboundService } from "../src/services/inbound/InboundService.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import { PutawayTaskService } from "../src/services/putaway/PutawayTaskService.js";
import {
  emitInventoryChanged,
  resetInventoryRevisionForTest,
  subscribeInventoryChangedForTest,
} from "../electron/ipc/inventoryChangedBroadcast.js";

describe("InboundService + InventoryService", () => {
  let db: SqliteDatabase;
  let inbound: InboundService;
  let inventory: InventoryService;
  let products: ProductRepository;
  let locations: LocationRepository;
  let productLocations: ProductLocationRepository;
  let warehouseId: number;
  let locationId: number;
  let locationBlocked: number;
  let productId: number;
  let product2: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    inbound = new InboundService(db);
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
    db.prepare(`UPDATE locations SET location_role = 'receiving' WHERE id = ?`).run(
      locationId,
    );
    locationBlocked = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "blocked",
    }).id;
    productId = products.create({ reference: "P1", name: "Prod 1" }).id;
    product2 = products.create({
      reference: "P2",
      name: "Prod 2",
      barcode: "BC2",
    }).id;
  });

  it("allocates unique daily order numbers", () => {
    const a = inbound.createOrder();
    const b = inbound.createOrder();
    expect(a.order_no).toMatch(/^IB\d{8}0001$/);
    expect(b.order_no).toMatch(/^IB\d{8}0002$/);
    expect(a.order_no.slice(0, 10)).toBe(b.order_no.slice(0, 10));
  });

  it("draft → receiving → completed increases stock and writes ledger", () => {
    resetInventoryRevisionForTest();
    const events: number[] = [];
    const unsub = subscribeInventoryChangedForTest((p) =>
      events.push(p.revision),
    );

    const order = inbound.createOrder();
    expect(order.status).toBe("draft");
    inbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      receivedQty: 5,
      batchNo: "  LOT1  ",
    });
    const mid = inbound.getOrder(order.id)!;
    expect(mid.status).toBe("receiving");

    inbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      receivedQty: 3,
      batchNo: "LOT1",
    });
    const detail = inbound.getDetail(order.id)!;
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]?.received_qty).toBe(8);
    expect(detail.items[0]?.batch_no).toBe("LOT1");

    // Service complete does not emit — IPC does. Simulate IPC emit after.
    const completed = inbound.complete(order.id);
    expect(completed.order.status).toBe("completed");
    emitInventoryChanged();
    expect(events).toEqual([1]);
    unsub();

    const stock = productLocations.findByProductLocationBatch(
      productId,
      locationId,
      "LOT1",
    );
    expect(stock?.quantity).toBe(8);
    const txs = inventory.listTransactionsBySource(
      "inbound",
      completed.order.order_no,
    );
    expect(txs).toHaveLength(1);
    expect(txs[0]?.quantity_delta).toBe(8);
    expect(txs[0]?.quantity_after).toBe(8);
    expect(completed.putawayTasks).toHaveLength(1);
    expect(completed.putawayTasks[0]?.status).toBe("ready");
    const putaway = new PutawayTaskService(db);
    const tasks = putaway.listTasks({ warehouseId });
    expect(tasks.items).toHaveLength(1);
    expect(tasks.items[0]?.sourceType).toBe("receiving");
    expect(tasks.items[0]?.sourceId).toBe(completed.order.order_no);
    expect(tasks.items[0]?.currentLocationId).toBe(locationId);
    expect(tasks.items[0]?.quantityToPutaway).toBe(8);
  });

  it("rejects storage location on inbound line", () => {
    const storageId = locations.create({
      warehouse_id: warehouseId,
      aisle: "S",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    const order = inbound.createOrder();
    expect(() =>
      inbound.upsertItem({
        orderId: order.id,
        productId,
        locationId: storageId,
        receivedQty: 1,
      }),
    ).toThrow(/LOCATION_NOT_STAGING/);
  });

  it("listActiveLocations creates a receiving location when none exist", () => {
    const listed = inbound.listActiveLocations(warehouseId);
    expect(listed.some((l) => l.id === locationId)).toBe(true);
    const emptyWh = new WarehouseRepository(db).create({
      code: "WH2",
      name: "Empty",
    }).id;
    const created = inbound.listActiveLocations(emptyWh);
    expect(created).toHaveLength(1);
    expect(created[0]?.location_code).toBe("RCV-01-01-01");
  });

  it("allows empty batch as null and merges lines", () => {
    const order = inbound.createOrder();
    inbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      receivedQty: 2,
      batchNo: "   ",
    });
    inbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      receivedQty: 4,
      batchNo: null,
    });
    const detail = inbound.getDetail(order.id)!;
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]?.batch_no).toBeNull();
    expect(detail.items[0]?.received_qty).toBe(6);
  });

  it("rejects blocked location and rolls back complete", () => {
    const order = inbound.createOrder();
    expect(() =>
      inbound.upsertItem({
        orderId: order.id,
        productId,
        locationId: locationBlocked,
        receivedQty: 1,
      }),
    ).toThrow(/LOCATION_NOT_ACTIVE/);

    inbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      receivedQty: 1,
    });
    // Force location blocked after line added
    locations.update(locationId, { status: "blocked" });
    expect(() => inbound.complete(order.id)).toThrow(/LOCATION_NOT_ACTIVE/);
    expect(productLocations.listByProduct(productId)).toHaveLength(0);
    expect(inbound.getOrder(order.id)?.status).toBe("receiving");
    expect(
      inventory.listTransactionsBySource("inbound", order.order_no),
    ).toHaveLength(0);
  });

  it("prevents double complete (concurrency)", () => {
    const order = inbound.createOrder();
    inbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      receivedQty: 2,
    });
    inbound.complete(order.id);
    expect(() => inbound.complete(order.id)).toThrow(
      /ORDER_ALREADY_COMPLETED|ORDER_STATUS/,
    );
    expect(
      productLocations.findByProductLocationBatch(productId, locationId, null)
        ?.quantity,
    ).toBe(2);
  });

  it("cancel and delete draft only", () => {
    const order = inbound.createOrder();
    inbound.cancelOrder(order.id);
    expect(inbound.getOrder(order.id)?.status).toBe("cancelled");

    const d = inbound.createOrder();
    inbound.deleteDraft(d.id);
    expect(inbound.getOrder(d.id)).toBeNull();

    const r = inbound.createOrder();
    inbound.upsertItem({
      orderId: r.id,
      productId: product2,
      locationId,
      receivedQty: 1,
    });
    expect(() => inbound.cancelOrder(r.id)).toThrow(/ORDER_STATUS_INVALID/);
  });

  it("InventoryService increase creates then increments", () => {
    inventory.increaseInventory({
      productId,
      locationId,
      quantity: 1,
      sourceType: "inbound",
      sourceRef: "IBTEST",
    });
    inventory.increaseInventory({
      productId,
      locationId,
      quantity: 4,
      sourceType: "inbound",
      sourceRef: "IBTEST",
    });
    expect(
      productLocations.findByProductLocationBatch(productId, locationId, null)
        ?.quantity,
    ).toBe(5);
    expect(inventory.listTransactionsBySource("inbound", "IBTEST")).toHaveLength(
      2,
    );
  });

  it("rejects invalid quantity", () => {
    const order = inbound.createOrder();
    expect(() =>
      inbound.upsertItem({
        orderId: order.id,
        productId,
        locationId,
        receivedQty: 0,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      inbound.upsertItem({
        orderId: order.id,
        productId,
        locationId,
        receivedQty: 1.5,
      }),
    ).toThrow(ValidationError);
  });

  it("completed orders are read-only for edits", () => {
    const order = inbound.createOrder();
    inbound.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      receivedQty: 1,
    });
    inbound.complete(order.id);
    expect(() =>
      inbound.upsertItem({
        orderId: order.id,
        productId,
        locationId,
        receivedQty: 1,
      }),
    ).toThrow(/ORDER_STATUS_INVALID/);
  });
});
