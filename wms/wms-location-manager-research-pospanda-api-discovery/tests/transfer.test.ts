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
import { TransferService } from "../src/services/transfer/TransferService.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  emitInventoryChanged,
  resetInventoryRevisionForTest,
  subscribeInventoryChangedForTest,
} from "../electron/ipc/inventoryChangedBroadcast.js";

describe("TransferService + InventoryService.transferInventory", () => {
  let db: SqliteDatabase;
  let transfer: TransferService;
  let inventory: InventoryService;
  let products: ProductRepository;
  let locations: LocationRepository;
  let productLocations: ProductLocationRepository;
  let warehouseId: number;
  let sourceId: number;
  let targetId: number;
  let locationBlocked: number;
  let locationInactive: number;
  let productId: number;

  function seedStock(
    qty: number,
    locationId = sourceId,
    batchNo: string | null = null,
  ) {
    productLocations.create({
      product_id: productId,
      location_id: locationId,
      quantity: qty,
      batch_no: batchNo,
    });
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    transfer = new TransferService(db);
    inventory = new InventoryService(db);
    products = new ProductRepository(db);
    locations = new LocationRepository(db);
    productLocations = new ProductLocationRepository(db);
    const wh = new WarehouseRepository(db).create({
      code: "WH1",
      name: "Main",
    });
    warehouseId = wh.id;
    sourceId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    targetId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "active",
    }).id;
    locationBlocked = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 3,
      status: "blocked",
    }).id;
    locationInactive = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 4,
      status: "inactive",
    }).id;
    productId = products.create({ reference: "P1", name: "Prod 1" }).id;
  });

  it("allocates unique daily order numbers TR…", () => {
    const a = transfer.createOrder();
    const b = transfer.createOrder();
    expect(a.order_no).toMatch(/^TR\d{8}0001$/);
    expect(b.order_no).toMatch(/^TR\d{8}0002$/);
    expect(a.order_no.slice(0, 10)).toBe(b.order_no.slice(0, 10));
  });

  it("draft → transferring → completed moves stock and writes OUT+IN ledger", () => {
    resetInventoryRevisionForTest();
    const events: number[] = [];
    const unsub = subscribeInventoryChangedForTest((p) =>
      events.push(p.revision),
    );

    seedStock(10, sourceId, "LOT1");
    const order = transfer.createOrder();
    expect(order.status).toBe("draft");

    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 4,
      batchNo: "  LOT1  ",
    });
    expect(transfer.getOrder(order.id)?.status).toBe("transferring");

    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 2,
      batchNo: "LOT1",
    });
    const detail = transfer.getDetail(order.id)!;
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]!.quantity).toBe(6);
    expect(detail.items[0]!.batch_no).toBe("LOT1");

    const completed = transfer.complete(order.id);
    expect(completed.order.status).toBe("completed");
    expect(completed.order.completed_at).toBeTruthy();

    expect(
      productLocations.findByProductLocationBatch(productId, sourceId, "LOT1")
        ?.quantity,
    ).toBe(4);
    expect(
      productLocations.findByProductLocationBatch(productId, targetId, "LOT1")
        ?.quantity,
    ).toBe(6);

    const txs = inventory.listTransactionsBySource(
      "transfer",
      order.order_no,
    );
    expect(txs).toHaveLength(2);
    expect(txs[0]!.quantity_delta).toBe(-6);
    expect(txs[0]!.location_id).toBe(sourceId);
    expect(txs[1]!.quantity_delta).toBe(6);
    expect(txs[1]!.location_id).toBe(targetId);

    emitInventoryChanged();
    expect(events.length).toBeGreaterThanOrEqual(1);
    unsub();
  });

  it("empty batch normalizes to one stock row", () => {
    seedStock(5, sourceId, null);
    const order = transfer.createOrder();
    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 2,
      batchNo: "   ",
    });
    transfer.complete(order.id);
    expect(
      productLocations.findByProductLocationBatch(productId, sourceId, null)
        ?.quantity,
    ).toBe(3);
    expect(
      productLocations.findByProductLocationBatch(productId, targetId, null)
        ?.quantity,
    ).toBe(2);
    const rows = db
      .prepare(
        `SELECT batch_no FROM product_locations WHERE product_id = ?`,
      )
      .all(productId) as Array<{ batch_no: string | null }>;
    expect(rows.every((r) => r.batch_no === null)).toBe(true);
  });

  it("rejects insufficient stock on upsert", () => {
    seedStock(1);
    const order = transfer.createOrder();
    expect(() =>
      transfer.upsertItem({
        orderId: order.id,
        productId,
        sourceLocationId: sourceId,
        targetLocationId: targetId,
        quantity: 5,
      }),
    ).toThrow(/INSUFFICIENT_STOCK/);
  });

  it("rejects same source and target", () => {
    seedStock(5);
    const order = transfer.createOrder();
    expect(() =>
      transfer.upsertItem({
        orderId: order.id,
        productId,
        sourceLocationId: sourceId,
        targetLocationId: sourceId,
        quantity: 1,
      }),
    ).toThrow(/SAME_LOCATION/);
  });

  it("rejects inactive source and blocked target", () => {
    seedStock(5, sourceId);
    seedStock(5, locationInactive);
    const order = transfer.createOrder();
    expect(() =>
      transfer.upsertItem({
        orderId: order.id,
        productId,
        sourceLocationId: locationInactive,
        targetLocationId: targetId,
        quantity: 1,
      }),
    ).toThrow(/SOURCE_LOCATION_NOT_ACTIVE/);

    expect(() =>
      transfer.upsertItem({
        orderId: order.id,
        productId,
        sourceLocationId: sourceId,
        targetLocationId: locationBlocked,
        quantity: 1,
      }),
    ).toThrow(/TARGET_LOCATION_NOT_ACTIVE/);
  });

  it("rolls back complete when target becomes blocked", () => {
    seedStock(5);
    const order = transfer.createOrder();
    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 3,
    });
    locations.update(targetId, { status: "blocked" });
    expect(() => transfer.complete(order.id)).toThrow(
      /TARGET_LOCATION_NOT_ACTIVE/,
    );
    expect(
      productLocations.findByProductLocationBatch(productId, sourceId, null)
        ?.quantity,
    ).toBe(5);
    expect(
      productLocations.findByProductLocationBatch(productId, targetId, null),
    ).toBeNull();
    expect(transfer.getOrder(order.id)?.status).toBe("transferring");
    expect(
      inventory.listTransactionsBySource("transfer", order.order_no),
    ).toHaveLength(0);
  });

  it("returns STOCK_CHANGED when stock drops before complete", () => {
    seedStock(5);
    const order = transfer.createOrder();
    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 4,
    });
    const row = productLocations.findByProductLocationBatch(
      productId,
      sourceId,
      null,
    )!;
    productLocations.decreaseQuantity(row.id, 3);
    expect(() => transfer.complete(order.id)).toThrow(/STOCK_CHANGED/);
    expect(
      productLocations.findByProductLocationBatch(productId, sourceId, null)
        ?.quantity,
    ).toBe(2);
    expect(
      productLocations.findByProductLocationBatch(productId, targetId, null),
    ).toBeNull();
  });

  it("prevents double complete", () => {
    seedStock(3);
    const order = transfer.createOrder();
    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 2,
    });
    transfer.complete(order.id);
    expect(() => transfer.complete(order.id)).toThrow(
      /ORDER_ALREADY_COMPLETED|ORDER_STATUS/,
    );
    expect(
      productLocations.findByProductLocationBatch(productId, targetId, null)
        ?.quantity,
    ).toBe(2);
  });

  it("cancel and delete draft only", () => {
    const order = transfer.createOrder();
    transfer.cancelOrder(order.id);
    expect(transfer.getOrder(order.id)?.status).toBe("cancelled");

    const d = transfer.createOrder();
    transfer.deleteDraft(d.id);
    expect(transfer.getOrder(d.id)).toBeNull();

    seedStock(2);
    const r = transfer.createOrder();
    transfer.upsertItem({
      orderId: r.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 1,
    });
    expect(() => transfer.cancelOrder(r.id)).toThrow(/ORDER_STATUS_INVALID/);
  });

  it("InventoryService.transferInventory moves and writes ledger", () => {
    seedStock(8);
    inventory.transferInventory({
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 3,
      sourceRef: "TRTEST",
    });
    expect(
      productLocations.findByProductLocationBatch(productId, sourceId, null)
        ?.quantity,
    ).toBe(5);
    expect(
      productLocations.findByProductLocationBatch(productId, targetId, null)
        ?.quantity,
    ).toBe(3);
    const txs = inventory.listTransactionsBySource("transfer", "TRTEST");
    expect(txs).toHaveLength(2);
    expect(txs[0]!.quantity_delta).toBe(-3);
    expect(txs[1]!.quantity_delta).toBe(3);
  });

  it("rejects invalid quantity", () => {
    seedStock(5);
    const order = transfer.createOrder();
    expect(() =>
      transfer.upsertItem({
        orderId: order.id,
        productId,
        sourceLocationId: sourceId,
        targetLocationId: targetId,
        quantity: 0,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      transfer.upsertItem({
        orderId: order.id,
        productId,
        sourceLocationId: sourceId,
        targetLocationId: targetId,
        quantity: 1.5,
      }),
    ).toThrow(ValidationError);
  });

  it("completed orders are read-only", () => {
    seedStock(2);
    const order = transfer.createOrder();
    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 1,
    });
    transfer.complete(order.id);
    expect(() =>
      transfer.upsertItem({
        orderId: order.id,
        productId,
        sourceLocationId: sourceId,
        targetLocationId: targetId,
        quantity: 1,
      }),
    ).toThrow(/ORDER_STATUS_INVALID/);
  });

  it("allows target with zero existing stock", () => {
    seedStock(2);
    const order = transfer.createOrder();
    transfer.upsertItem({
      orderId: order.id,
      productId,
      sourceLocationId: sourceId,
      targetLocationId: targetId,
      quantity: 2,
    });
    transfer.complete(order.id);
    expect(
      productLocations.findByProductLocationBatch(productId, sourceId, null)
        ?.quantity,
    ).toBe(0);
    expect(
      productLocations.findByProductLocationBatch(productId, targetId, null)
        ?.quantity,
    ).toBe(2);
  });
});
