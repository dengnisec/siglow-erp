import { beforeEach, describe, expect, it } from "vitest";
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
import { OutboundService } from "../src/services/outbound/OutboundService.js";

describe("legacy complete guard (Stage 19.2)", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let legacy: OutboundService;
  let allocation: AllocationService;
  let warehouseId: number;
  let productId: number;
  let locationId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    core = new OutboundOrderCoreService(db);
    legacy = new OutboundService(db);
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
    productLocations.create({ product_id: productId, location_id: locationId, quantity: 20 });
  });

  it("allows legacy OB orders to complete via OutboundService", () => {
    const order = legacy.createOrder();
    legacy.upsertItem({
      orderId: order.id,
      productId,
      locationId,
      quantity: 2,
    });
    legacy.startPicking(order.id);
    expect(() => legacy.complete(order.id)).not.toThrow();
    expect(legacy.getOrder(order.id)?.status).toBe("completed");
  });

  it("blocks formal OUT- orders even if forced to picking with locations", () => {
    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 3 }],
    });
    core.setReady(detail.order.id, "tester");
    allocation.commit({
      orderId: detail.order.id,
      strategyCode: "FIFO",
      allowPartial: false,
    });
    db.prepare(`UPDATE outbound_orders SET status = 'picking' WHERE id = ?`).run(detail.order.id);
    db.prepare(`UPDATE outbound_order_items SET location_id = ?, quantity = ordered_quantity WHERE order_id = ?`).run(
      locationId,
      detail.order.id,
    );
    expect(() => legacy.complete(detail.order.id)).toThrow(/legacy_shipment_bypass_attempt/);
  });

  it("blocks promoted-style identity via staging_order_id", () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO integration_sources (source_code, source_name, source_type, connection_mode, created_at, updated_at)
       VALUES ('ERP1', 'ERP', 'erp', 'mock', ?, ?)`,
    ).run(now, now);
    const sourceId = Number((db.prepare(`SELECT last_insert_rowid() AS id`).get() as { id: number }).id);
    db.prepare(
      `INSERT INTO staging_outbound_orders (
         order_no, source_id, external_order_id, external_order_no, status,
         payload_hash, first_imported_at, last_imported_at, created_at, updated_at
       ) VALUES ('STG-1', ?, 'EXT-1', 'SO-1', 'ready', 'hash', ?, ?, ?, ?)`,
    ).run(sourceId, now, now, now, now);
    const stagingId = Number((db.prepare(`SELECT last_insert_rowid() AS id`).get() as { id: number }).id);
    db.prepare(
      `INSERT INTO outbound_orders (
         order_no, status, order_type, source_type, warehouse_id, staging_order_id, created_at, updated_at
       ) VALUES ('OUT-20260728-000001', 'picking', 'promoted', 'erp', ?, ?, ?, ?)`,
    ).run(warehouseId, stagingId, now, now);
    const orderId = Number((db.prepare(`SELECT last_insert_rowid() AS id`).get() as { id: number }).id);
    db.prepare(
      `INSERT INTO outbound_order_items (
         order_id, product_id, location_id, ordered_quantity, quantity, line_status, created_at, updated_at
       ) VALUES (?, ?, ?, 1, 1, 'open', ?, ?)`,
    ).run(orderId, productId, locationId, now, now);
    expect(() => legacy.complete(orderId)).toThrow(/legacy_shipment_bypass_attempt/);
  });
});
