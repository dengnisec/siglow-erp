import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { AvailabilityService } from "../src/services/allocation/AvailabilityService.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import { PICKABLE_LOCATION_ROLES } from "../src/services/allocation/allocationTypes.js";

describe("AvailabilityService (Stage 19.2)", () => {
  let db: SqliteDatabase;
  let availability: AvailabilityService;
  let products: ProductRepository;
  let locations: LocationRepository;
  let productLocations: ProductLocationRepository;
  let warehouseId: number;
  let productId: number;
  let pickLocId: number;
  let blockedLocId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    availability = new AvailabilityService(db);
    products = new ProductRepository(db);
    locations = new LocationRepository(db);
    productLocations = new ProductLocationRepository(db);
    warehouseId = new WarehouseRepository(db).create({ code: "WH1", name: "Main" }).id;
    productId = products.create({ reference: "P1", name: "Product 1" }).id;
    pickLocId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    blockedLocId = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "active",
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(pickLocId);
    db.prepare(`UPDATE locations SET location_role = 'non_pickable' WHERE id = ?`).run(blockedLocId);
  });

  it("computes available = on_hand - active reservations", () => {
    const pl = productLocations.create({
      product_id: productId,
      location_id: pickLocId,
      quantity: 10,
    });
    expect(availability.available(pl.id, 10)).toBe(10);

    const core = new OutboundOrderCoreService(db);
    const alloc = new AllocationService(db);
    const orderId = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 3 }],
    }).order.id;
    core.setReady(orderId, "tester");
    alloc.commit({ orderId, strategyCode: "FIFO", allowPartial: false });
    expect(availability.reservedQuantity(pl.id)).toBe(3);
    expect(availability.available(pl.id, 10)).toBe(7);
  });

  it("lists candidates with eligibility annotations", () => {
    productLocations.create({
      product_id: productId,
      location_id: pickLocId,
      quantity: 5,
      batch_no: "LOT-A",
    });
    productLocations.create({
      product_id: productId,
      location_id: blockedLocId,
      quantity: 99,
    });
    const candidates = availability.listCandidates({ warehouseId, productId });
    expect(candidates).toHaveLength(2);
    const pickable = candidates.find((c) => c.locationId === pickLocId)!;
    const blocked = candidates.find((c) => c.locationId === blockedLocId)!;
    expect(pickable.eligible).toBe(true);
    expect(pickable.available).toBe(5);
    expect(blocked.eligible).toBe(false);
    expect(blocked.rejectionReason).toBe("location_role_not_pickable");
    expect(PICKABLE_LOCATION_ROLES.has(pickable.locationRole)).toBe(true);
  });

  it("filters by batch when requested", () => {
    productLocations.create({
      product_id: productId,
      location_id: pickLocId,
      quantity: 4,
      batch_no: "B1",
    });
    productLocations.create({
      product_id: productId,
      location_id: pickLocId,
      quantity: 6,
      batch_no: "B2",
    });
    const scoped = availability.listCandidates({ warehouseId, productId, batchNo: "B1" });
    expect(scoped).toHaveLength(1);
    expect(scoped[0]!.batchNo).toBe("B1");
    expect(scoped[0]!.onHand).toBe(4);
  });

  it("rejects expired stock", () => {
    const pl = productLocations.create({
      product_id: productId,
      location_id: pickLocId,
      quantity: 3,
    });
    db.prepare(`UPDATE product_locations SET expiry_date = '2000-01-01' WHERE id = ?`).run(pl.id);
    const candidates = availability.listCandidates({ warehouseId, productId });
    expect(candidates[0]!.eligible).toBe(false);
    expect(candidates[0]!.rejectionReason).toBe("expired");
  });
});
