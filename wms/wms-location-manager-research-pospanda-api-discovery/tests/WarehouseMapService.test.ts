import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LocationRepository,
  NotFoundError,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { OccupancyStatus } from "../src/shared/occupancy.js";
import { WarehouseMapService } from "../src/services/WarehouseMapService.js";
import { EMPTY_BATCH_LABEL } from "../src/services/warehouseMapTypes.js";

describe("WarehouseMapService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let service: WarehouseMapService;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);
    service = new WarehouseMapService(db);
  });

  it("returns empty aisles for an empty warehouse", () => {
    const wh = warehouses.create({ code: "E1", name: "Empty" });
    expect(service.listAisles(wh.id)).toEqual([]);
    expect(service.listWarehouses().some((w) => w.id === wh.id)).toBe(true);
  });

  it("builds a single aisle/zone view with stable sorts", () => {
    const wh = warehouses.create({ code: "W1", name: "Main" });
    // Irregular: missing A-01-02-02
    for (const [level, position] of [
      [1, 1],
      [1, 2],
      [2, 1],
      [2, 3],
    ] as const) {
      locations.create({
        warehouse_id: wh.id,
        aisle: "A",
        zone: 1,
        level,
        position,
      });
    }

    const view = service.getZoneView(wh.id, "A", 1);
    expect(view.levels.map((l) => l.level)).toEqual([2, 1]); // high → low
    expect(view.levels[0]?.positions.map((p) => p.position)).toEqual([1, 3]);
    expect(view.positionColumns).toEqual([1, 2, 3]);
    expect(view.levels.flatMap((l) => l.positions).map((p) => p.locationCode)).toEqual([
      "A-01-02-01",
      "A-01-02-03",
      "A-01-01-01",
      "A-01-01-02",
    ]);
    // Does not invent A-01-02-02
    expect(
      view.levels
        .flatMap((l) => l.positions)
        .some((p) => p.locationCode === "A-01-02-02"),
    ).toBe(false);
  });

  it("sorts aisles in Excel order Z before AA before AB", () => {
    const wh = warehouses.create({ code: "W2", name: "Sort" });
    for (const aisle of ["AB", "Z", "AA"]) {
      locations.create({
        warehouse_id: wh.id,
        aisle,
        zone: 1,
        level: 1,
        position: 1,
      });
    }
    expect(service.listAisles(wh.id)).toEqual(["Z", "AA", "AB"]);
  });

  it("sorts zones ascending", () => {
    const wh = warehouses.create({ code: "W3", name: "Zones" });
    for (const zone of [3, 1, 2]) {
      locations.create({
        warehouse_id: wh.id,
        aisle: "A",
        zone,
        level: 1,
        position: 1,
      });
    }
    expect(service.listZones(wh.id, "A")).toEqual([1, 2, 3]);
  });

  it("marks empty, occupied, and exception occupancy", () => {
    const wh = warehouses.create({ code: "W4", name: "Occ" });
    const empty = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const occupied = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
    });
    const blocked = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 3,
      status: "blocked",
    });
    const zeroQty = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 4,
    });

    const p1 = products.create({ reference: "R1", name: "P1" });
    productLocations.create({
      product_id: p1.id,
      location_id: occupied.id,
      quantity: 5,
    });
    productLocations.create({
      product_id: p1.id,
      location_id: zeroQty.id,
      quantity: 0,
    });

    const view = service.getZoneView(wh.id, "A", 1);
    const byId = new Map(view.levels.flatMap((l) => l.positions).map((p) => [p.locationId, p]));
    expect(byId.get(empty.id)?.occupancyStatus).toBe(OccupancyStatus.EMPTY);
    expect(byId.get(occupied.id)?.occupancyStatus).toBe(OccupancyStatus.OCCUPIED);
    expect(byId.get(blocked.id)?.occupancyStatus).toBe(OccupancyStatus.EXCEPTION);
    expect(byId.get(zeroQty.id)?.occupancyStatus).toBe(OccupancyStatus.EMPTY);
    expect(view.stats).toEqual({
      totalLocations: 4,
      emptyLocations: 2,
      occupiedLocations: 1,
      exceptionLocations: 1,
    });
  });

  it("aggregates multi-product and multi-batch stock without N+1", () => {
    const wh = warehouses.create({ code: "W5", name: "Agg" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "B",
      zone: 2,
      level: 1,
      position: 1,
    });
    const p1 = products.create({ reference: "A", name: "Alpha" });
    const p2 = products.create({ reference: "B", name: "Beta" });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 2,
      batch_no: "B1",
    });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 3,
      batch_no: "B2",
    });
    productLocations.create({
      product_id: p2.id,
      location_id: loc.id,
      quantity: 4,
    });

    let aggregateQueries = 0;
    const originalPrepare = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      if (
        typeof sql === "string" &&
        sql.includes("LEFT JOIN product_locations") &&
        sql.includes("GROUP BY")
      ) {
        aggregateQueries += 1;
      }
      return originalPrepare(sql);
    }) as typeof db.prepare);

    const view = service.getZoneView(wh.id, "B", 2);
    expect(aggregateQueries).toBe(1);
    const cell = view.levels[0]?.positions[0];
    expect(cell?.totalQuantity).toBe(9);
    expect(cell?.productCount).toBe(2);
    expect(cell?.occupancyStatus).toBe(OccupancyStatus.OCCUPIED);
  });

  it("isolates warehouses and rejects missing warehouse", () => {
    const a = warehouses.create({ code: "WA", name: "A" });
    const b = warehouses.create({ code: "WB", name: "B" });
    locations.create({
      warehouse_id: a.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    expect(service.listAisles(b.id)).toEqual([]);
    expect(() => service.getZoneView(999, "A", 1)).toThrow(NotFoundError);
    expect(() => service.listAisles(0)).toThrow(ValidationError);
  });

  it("returns location detail with normalized empty batch label", () => {
    const wh = warehouses.create({ code: "W6", name: "Detail" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "C",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "905001",
      name: "Widget",
      barcode: "111",
    });
    const p2 = products.create({ reference: "905002", name: "Gadget" });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 2,
      batch_no: null,
    });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 1,
      batch_no: "LOT-1",
    });
    productLocations.create({
      product_id: p2.id,
      location_id: loc.id,
      quantity: 4,
      batch_no: "LOT-9",
    });

    const detail = service.getLocationDetail(loc.id);
    expect(detail.totalQuantity).toBe(7);
    expect(detail.productCount).toBe(2);
    expect(detail.lines).toHaveLength(3);
    expect(detail.lines.some((l) => l.batchLabel === EMPTY_BATCH_LABEL)).toBe(
      true,
    );
    expect(detail.lines.every((l) => l.batchLabel !== "null")).toBe(true);
  });

  it("throws when location detail is missing", () => {
    expect(() => service.getLocationDetail(42)).toThrow(NotFoundError);
  });

  it("returns empty detail lines for empty location", () => {
    const wh = warehouses.create({ code: "W7", name: "EmptyLoc" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "D",
      zone: 1,
      level: 1,
      position: 1,
    });
    const detail = service.getLocationDetail(loc.id);
    expect(detail.occupancyStatus).toBe(OccupancyStatus.EMPTY);
    expect(detail.lines).toEqual([]);
  });
});
