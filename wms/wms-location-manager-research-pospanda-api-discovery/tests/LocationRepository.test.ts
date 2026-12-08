import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";

describe("LocationRepository", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let warehouseId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    warehouseId = warehouses.create({
      code: "WH1",
      name: "Main",
    }).id;
  });

  it("creates location with generated location_code D-02-03-05", () => {
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "d",
      zone: 2,
      level: 3,
      position: 5,
    });
    expect(loc.aisle).toBe("D");
    expect(loc.zone).toBe(2);
    expect(loc.level).toBe(3);
    expect(loc.position).toBe(5);
    expect(loc.location_code).toBe("D-02-03-05");
    expect(loc.status).toBe("active");
  });

  it("rejects invalid aisle/zone/level/position", () => {
    expect(() =>
      locations.create({
        warehouse_id: warehouseId,
        aisle: "9",
        zone: 1,
        level: 1,
        position: 1,
      }),
    ).toThrow(ValidationError);

    expect(() =>
      locations.create({
        warehouse_id: warehouseId,
        aisle: "A",
        zone: 0,
        level: 1,
        position: 1,
      }),
    ).toThrow(ValidationError);
  });

  it("rejects create for missing warehouse", () => {
    expect(() =>
      locations.create({
        warehouse_id: 99999,
        aisle: "A",
        zone: 1,
        level: 1,
        position: 1,
      }),
    ).toThrow(ValidationError);
  });

  it("enforces unique warehouse_id + aisle + zone + level + position", () => {
    locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    expect(() =>
      locations.create({
        warehouse_id: warehouseId,
        aisle: "A",
        zone: 1,
        level: 1,
        position: 1,
      }),
    ).toThrow(ValidationError);
  });

  it("allows same coordinates in a different warehouse", () => {
    const other = warehouses.create({ code: "WH2", name: "Other" });
    locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const loc = locations.create({
      warehouse_id: other.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    expect(loc.warehouse_id).toBe(other.id);
    expect(loc.location_code).toBe("A-01-01-01");
  });

  it("finds by code and by coordinates", () => {
    locations.create({
      warehouse_id: warehouseId,
      aisle: "D",
      zone: 2,
      level: 3,
      position: 5,
    });
    expect(
      locations.findByCode(warehouseId, "d-02-03-05")?.location_code,
    ).toBe("D-02-03-05");
    expect(
      locations.findByCoordinates(warehouseId, "d", 2, 3, 5)?.location_code,
    ).toBe("D-02-03-05");
  });

  it("lists aisles and zones dynamically from DB rows", () => {
    locations.create({
      warehouse_id: warehouseId,
      aisle: "G",
      zone: 12,
      level: 8,
      position: 15,
    });
    locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    locations.create({
      warehouse_id: warehouseId,
      aisle: "G",
      zone: 1,
      level: 1,
      position: 1,
    });

    expect(locations.listAisles(warehouseId)).toEqual(["A", "G"]);
    expect(locations.listZones(warehouseId, "g")).toEqual([1, 12]);
  });

  it("updates coordinates and regenerates location_code via buildLocationCode", () => {
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const updated = locations.update(loc.id, {
      aisle: "F",
      zone: 6,
      level: 5,
      position: 8,
    });
    expect(updated.location_code).toBe("F-06-05-08");
    expect(updated.aisle).toBe("F");
  });

  it("deletes a single location", () => {
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    expect(locations.deleteById(loc.id)).toBe(true);
    expect(locations.findById(loc.id)).toBeNull();
  });

  it("stores structure columns separately — not only location_code", () => {
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "D",
      zone: 2,
      level: 3,
      position: 5,
    });
    const row = db
      .prepare("SELECT aisle, zone, level, position, location_code FROM locations WHERE id = ?")
      .get(loc.id) as {
      aisle: string;
      zone: number;
      level: number;
      position: number;
      location_code: string;
    };
    expect(row).toEqual({
      aisle: "D",
      zone: 2,
      level: 3,
      position: 5,
      location_code: "D-02-03-05",
    });
  });
});
