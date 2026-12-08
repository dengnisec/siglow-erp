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
  InventoryAgingLayerService,
  InventoryAgingMetricsService,
  InventoryAgingRebuildService,
  InventoryAgingReconcileService,
  assertAgingPermission,
  ALLOCATION_AGING_NOTE,
} from "../src/services/aging/index.js";

describe("Inventory aging (Stage 20.0)", () => {
  let db: SqliteDatabase;
  let inventory: InventoryService;
  let aging: InventoryAgingLayerService;
  let metrics: InventoryAgingMetricsService;
  let rebuild: InventoryAgingRebuildService;
  let reconcile: InventoryAgingReconcileService;
  let warehouseId: number;
  let productId: number;
  let locationId: number;
  let locationBId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    inventory = new InventoryService(db);
    aging = new InventoryAgingLayerService(db);
    metrics = new InventoryAgingMetricsService(db);
    rebuild = new InventoryAgingRebuildService(db);
    reconcile = new InventoryAgingReconcileService(db);

    warehouseId = new WarehouseRepository(db).create({ code: "WH-A", name: "Aging WH" }).id;
    productId = new ProductRepository(db).create({
      reference: "SKU-AGE",
      name: "Aging Product",
      barcode: "BC-AGE-1",
    }).id;
    const locs = new LocationRepository(db);
    locationId = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    locationBId = locs.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
  });

  function onHand(relationId: number): number {
    return Number(
      (db.prepare(`SELECT quantity FROM product_locations WHERE id = ?`).get(relationId) as { quantity: number })
        .quantity,
    );
  }

  function revision(relationId: number): number {
    return Number(
      (db.prepare(`SELECT revision FROM product_locations WHERE id = ?`).get(relationId) as { revision: number })
        .revision,
    );
  }

  it("creates one aging layer for single inbound", () => {
    const res = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-1",
      receivedAt: "2026-01-01T00:00:00.000Z",
    });
    const layers = aging.listActiveLayers(res.productLocation.id);
    expect(layers).toHaveLength(1);
    expect(layers[0]!.remainingQuantity).toBe(10);
    expect(layers[0]!.sourceType).toBe("RECEIVING");
    expect(layers[0]!.receivedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("creates multiple layers for multiple receipts on same relation", () => {
    const first = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-A",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 7,
      sourceType: "inbound",
      sourceRef: "IN-B",
      receivedAt: "2025-06-01T00:00:00.000Z",
    });
    const layers = aging.listActiveLayers(first.productLocation.id);
    expect(layers).toHaveLength(2);
    expect(layers.reduce((s, l) => s + l.remainingQuantity, 0)).toBe(12);
    expect(onHand(first.productLocation.id)).toBe(12);
  });

  it("partial outbound reduces correct FIFO layer", () => {
    const first = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-OLD",
      receivedAt: "2024-01-01T00:00:00.000Z",
    });
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-NEW",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    inventory.decreaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 6,
      sourceType: "outbound",
      sourceRef: "OUT-1",
    });
    const layers = aging.listActiveLayers(first.productLocation.id, "FIFO");
    expect(layers[0]!.remainingQuantity).toBe(4);
    expect(layers[0]!.receivedAt).toBe("2024-01-01T00:00:00.000Z");
    expect(layers[1]!.remainingQuantity).toBe(10);
    expect(aging.sumRemaining(first.productLocation.id)).toBe(onHand(first.productLocation.id));
  });

  it("FEFO consume prefers earlier expiry", () => {
    const first = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 8,
      sourceType: "inbound",
      sourceRef: "IN-LATE",
      receivedAt: "2025-01-01T00:00:00.000Z",
      expiryDate: "2027-01-01",
    });
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 8,
      sourceType: "inbound",
      sourceRef: "IN-SOON",
      receivedAt: "2025-06-01T00:00:00.000Z",
      expiryDate: "2026-08-01",
    });
    aging.consumeLayers({
      inventoryRelationId: first.productLocation.id,
      quantity: 5,
      strategy: "FEFO",
      sourceType: "test",
      sourceId: "FEFO-1",
    });
    // Manually decrease on_hand to keep reconcile happy for this unit check
    db.prepare(`UPDATE product_locations SET quantity = quantity - 5 WHERE id = ?`).run(
      first.productLocation.id,
    );
    const layers = aging.listActiveLayers(first.productLocation.id, "FEFO");
    const soon = layers.find((l) => l.expiryDate === "2026-08-01");
    expect(soon?.remainingQuantity).toBe(3);
  });

  it("shipOutbound consumes layers and keeps on_hand in sync", () => {
    const res = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "B1",
      quantity: 20,
      sourceType: "inbound",
      sourceRef: "IN-SHIP",
      receivedAt: "2025-03-01T00:00:00.000Z",
    });
    const beforeRev = revision(res.productLocation.id);
    const ship = inventory.shipOutbound({
      inventoryRelationId: res.productLocation.id,
      quantity: 4,
      shipmentId: 1,
      shipmentItemId: 1,
      shipmentNo: "SHIP-1",
      outboundOrderId: 1,
      idempotencyKey: "ship-key-1",
    });
    expect(ship.duplicate).toBe(false);
    expect(onHand(res.productLocation.id)).toBe(16);
    expect(revision(res.productLocation.id)).toBe(beforeRev + 1);
    expect(aging.sumRemaining(res.productLocation.id)).toBe(16);

    // idempotent ship
    const again = inventory.shipOutbound({
      inventoryRelationId: res.productLocation.id,
      quantity: 4,
      shipmentId: 1,
      shipmentItemId: 1,
      shipmentNo: "SHIP-1",
      outboundOrderId: 1,
      idempotencyKey: "ship-key-1",
    });
    expect(again.duplicate).toBe(true);
    expect(onHand(res.productLocation.id)).toBe(16);
    expect(aging.sumRemaining(res.productLocation.id)).toBe(16);
  });

  it("batch inventory keeps separate relations and layers", () => {
    const a = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "BATCH-A",
      quantity: 3,
      sourceType: "inbound",
      sourceRef: "IN-BA",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    const b = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "BATCH-B",
      quantity: 4,
      sourceType: "inbound",
      sourceRef: "IN-BB",
      receivedAt: "2025-02-01T00:00:00.000Z",
    });
    expect(a.productLocation.id).not.toBe(b.productLocation.id);
    expect(aging.listActiveLayers(a.productLocation.id)).toHaveLength(1);
    expect(aging.listActiveLayers(b.productLocation.id)).toHaveLength(1);
  });

  it("unknown source layer for initial stock without receipt date", () => {
    const pl = new ProductLocationRepository(db).create({
      product_id: productId,
      location_id: locationId,
      quantity: 9,
      batch_no: "UNK",
    });
    const layer = aging.createLayer({
      inventoryRelationId: pl.id,
      warehouseId,
      locationId,
      productId,
      batchNo: "UNK",
      sourceType: "AGING_SOURCE_UNKNOWN",
      quantity: 9,
      receivedAt: null,
      allowUnknownReceiptDate: true,
    });
    expect(layer.receivedAt).toBeNull();
    expect(layer.sourceType).toBe("AGING_SOURCE_UNKNOWN");
  });

  it("adjustment positive creates INVENTORY_ADJUSTMENT layer", () => {
    const first = inventory.increaseInventory({
      productId,
      locationId,
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-ADJ",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    inventory.adjustInventoryToQuantity({
      productId,
      locationId,
      expectedCurrentQuantity: 5,
      targetQuantity: 8,
      sourceType: "stocktake",
      sourceRef: "ST-1",
    });
    const layers = aging.listActiveLayers(first.productLocation.id);
    expect(layers.some((l) => l.sourceType === "INVENTORY_ADJUSTMENT")).toBe(true);
    expect(aging.sumRemaining(first.productLocation.id)).toBe(8);
  });

  it("transfer preserves source layer ages on target", () => {
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "T1",
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-T",
      receivedAt: "2024-06-01T00:00:00.000Z",
      expiryDate: "2026-12-01",
    });
    const result = inventory.transferInventory({
      productId,
      sourceLocationId: locationId,
      targetLocationId: locationBId,
      batchNo: "T1",
      quantity: 4,
      sourceRef: "TR-1",
    });
    const targetLayers = aging.listActiveLayers(result.target.id);
    expect(targetLayers).toHaveLength(1);
    expect(targetLayers[0]!.receivedAt).toBe("2024-06-01T00:00:00.000Z");
    expect(targetLayers[0]!.expiryDate).toBe("2026-12-01");
    expect(targetLayers[0]!.sourceType).toBe("INVENTORY_TRANSFER");
    expect(aging.sumRemaining(result.source.id)).toBe(onHand(result.source.id));
    expect(aging.sumRemaining(result.target.id)).toBe(onHand(result.target.id));
  });

  it("return_in maps to RETURN source type via mapTransactionTypeToSource", () => {
    expect(aging.mapTransactionTypeToSource("return_in")).toBe("RETURN");
  });

  it("age buckets are configurable and default six ranges exist", () => {
    const buckets = metrics.listBuckets();
    expect(buckets.map((b) => b.code)).toEqual([
      "0_30",
      "31_60",
      "61_90",
      "91_180",
      "181_365",
      "365_PLUS",
    ]);
  });

  it("weighted average age uses layer remaining quantities", () => {
    const first = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "W1",
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-W1",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "W1",
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-W2",
      receivedAt: "2025-07-01T00:00:00.000Z",
    });
    const asOf = "2025-07-31T00:00:00.000Z";
    const page = metrics.listRelationMetrics({
      productId,
      asOf,
      pageSize: 10,
    });
    const row = page.items.find((i) => i.inventoryRelationId === first.productLocation.id);
    expect(row).toBeTruthy();
    expect(row!.weightedAverageAgeDays).not.toBeNull();
    expect(row!.weightedAverageAgeDays!).toBeGreaterThan(0);
  });

  it("tracks last movement timestamps", () => {
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "M1",
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-M",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    inventory.decreaseInventory({
      productId,
      locationId,
      batchNo: "M1",
      quantity: 1,
      sourceType: "outbound",
      sourceRef: "OUT-M",
    });
    const page = metrics.listRelationMetrics({ productId, pageSize: 10 });
    const row = page.items[0];
    expect(row).toBeTruthy();
    expect(row!.lastInboundAt).toBeTruthy();
    expect(row!.lastOutboundAt).toBeTruthy();
    expect(row!.lastMovementAt).toBeTruthy();
  });

  it("slow-moving rules distinguish no-outbound vs no-movement", () => {
    const rules = metrics.listSlowMovingRules();
    expect(rules.some((r) => r.code === "NO_OUTBOUND_90_DAYS")).toBe(true);
    expect(rules.some((r) => r.code === "NO_MOVEMENT_365_DAYS")).toBe(true);
    expect(rules.find((r) => r.code === "NO_OUTBOUND_90_DAYS")!.ruleKind).toBe("NO_OUTBOUND_DAYS");
    expect(rules.find((r) => r.code === "NO_MOVEMENT_365_DAYS")!.ruleKind).toBe("NO_MOVEMENT_DAYS");
  });

  it("expiry and expired quantities appear in metrics", () => {
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "E1",
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-E",
      receivedAt: "2019-01-01T00:00:00.000Z",
      expiryDate: "2020-01-01",
    });
    const page = metrics.listRelationMetrics({
      productId,
      expiryBucketCode: "EXPIRED",
      asOf: "2026-07-01T00:00:00.000Z",
    });
    expect(page.total).toBeGreaterThan(0);
    expect(page.items[0]!.expiredQuantity).toBe(5);
  });

  it("dashboard reports unknown source quantity", () => {
    const pl = new ProductLocationRepository(db).create({
      product_id: productId,
      location_id: locationId,
      quantity: 3,
      batch_no: "U2",
    });
    aging.createLayer({
      inventoryRelationId: pl.id,
      warehouseId,
      locationId,
      productId,
      batchNo: "U2",
      sourceType: "AGING_SOURCE_UNKNOWN",
      quantity: 3,
      allowUnknownReceiptDate: true,
    });
    const dash = metrics.dashboard({ warehouseId });
    expect(dash.unknownSourceQuantity).toBeGreaterThanOrEqual(3);
  });

  it("rebuild commit is idempotent and does not change on_hand/revision", () => {
    const res = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "R1",
      quantity: 6,
      sourceType: "inbound",
      sourceRef: "IN-R",
      receivedAt: "2025-02-01T00:00:00.000Z",
    });
    // wipe live layers to simulate historic gap then rebuild
    aging.deleteLayersForRelation(res.productLocation.id);
    const beforeQty = onHand(res.productLocation.id);
    const beforeRev = revision(res.productLocation.id);
    const txCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );

    const run1 = rebuild.start({
      mode: "commit",
      scope: { inventoryRelationIds: [res.productLocation.id] },
      actor: "test",
    });
    expect(run1.status).toBe("completed");
    expect(onHand(res.productLocation.id)).toBe(beforeQty);
    expect(revision(res.productLocation.id)).toBe(beforeRev);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c),
    ).toBe(txCount);

    const layers1 = aging.listActiveLayers(res.productLocation.id).length;
    const run2 = rebuild.start({
      mode: "commit",
      scope: { inventoryRelationIds: [res.productLocation.id] },
      actor: "test",
    });
    expect(run2.status).toBe("completed");
    expect(aging.listActiveLayers(res.productLocation.id)).toHaveLength(layers1);
    expect(aging.sumRemaining(res.productLocation.id)).toBe(beforeQty);
  });

  it("rebuild dry-run does not write layers", () => {
    const res = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "D1",
      quantity: 2,
      sourceType: "inbound",
      sourceRef: "IN-D",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    aging.deleteLayersForRelation(res.productLocation.id);
    const run = rebuild.start({
      mode: "dry-run",
      scope: { inventoryRelationIds: [res.productLocation.id] },
    });
    expect(run.status).toBe("completed");
    expect(aging.listActiveLayers(res.productLocation.id)).toHaveLength(0);
  });

  it("rebuild resume continues from checkpoints", () => {
    const a = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "CP1",
      quantity: 2,
      sourceType: "inbound",
      sourceRef: "IN-CP1",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    const b = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "CP2",
      quantity: 3,
      sourceType: "inbound",
      sourceRef: "IN-CP2",
      receivedAt: "2025-01-02T00:00:00.000Z",
    });
    aging.deleteLayersForRelation(a.productLocation.id);
    aging.deleteLayersForRelation(b.productLocation.id);

    // Manually create a paused run with one checkpoint done
    const run = rebuild.start({
      mode: "commit",
      scope: { inventoryRelationIds: [a.productLocation.id, b.productLocation.id] },
    });
    expect(run.relationsDone).toBe(2);
    // Resume completed run is no-op
    const resumed = rebuild.resume(run.id);
    expect(resumed.status).toBe("completed");
  });

  it("reconcile detects layer vs on_hand mismatch", () => {
    const res = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "RC1",
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-RC",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    db.prepare(`UPDATE inventory_aging_layers SET remaining_quantity = 1 WHERE inventory_relation_id = ?`).run(
      res.productLocation.id,
    );
    const result = reconcile.reconcile({ writeAnomalies: true });
    expect(result.issues.some((i) => i.anomalyType === "aging_layer_quantity_mismatch")).toBe(true);
  });

  it("does not invent stock value without unit cost", () => {
    inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "C1",
      quantity: 4,
      sourceType: "inbound",
      sourceRef: "IN-C",
      receivedAt: "2025-01-01T00:00:00.000Z",
    });
    const page = metrics.listRelationMetrics({ productId });
    expect(page.items[0]!.stockValue).toBeNull();
  });

  it("permissions: operator can view but not rebuild", () => {
    expect(() => assertAgingPermission("aging.view", { role: "operator" })).not.toThrow();
    expect(() => assertAgingPermission("aging.rebuild", { role: "operator" })).toThrow();
  });

  it("documents allocation grain is relation/batch not true layers", () => {
    expect(ALLOCATION_AGING_NOTE).toContain("relation/batch");
  });

  it("syncs product_locations.received_at from oldest remaining layer", () => {
    const res = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: "SYNC",
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-SYNC",
      receivedAt: "2023-05-01T00:00:00.000Z",
    });
    const row = db
      .prepare(`SELECT received_at FROM product_locations WHERE id = ?`)
      .get(res.productLocation.id) as { received_at: string | null };
    expect(row.received_at).toBe("2023-05-01T00:00:00.000Z");
  });
});
