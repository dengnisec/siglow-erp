import { beforeEach, describe, expect, it } from "vitest";
import {
  buildLocationCode,
  LocationRepository,
  openMemoryDatabase,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { MAX_LOCATION_GENERATION_COUNT } from "../src/services/constants.js";
import { LocationGenerationService } from "../src/services/LocationGenerationService.js";

describe("LocationGenerationService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let service: LocationGenerationService;
  let warehouseId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    service = new LocationGenerationService(db);
    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
  });

  const sampleInput = () => ({
    warehouseId,
    aisleStart: "A",
    aisleEnd: "F",
    zoneStart: 1,
    zoneEnd: 6,
    levelStart: 1,
    levelEnd: 5,
    positionStart: 1,
    positionEnd: 8,
  });

  it("plans 6×6×5×8 = 1440 locations for the sample range", () => {
    const plan = service.plan(sampleInput());
    expect(plan.aisleCount).toBe(6);
    expect(plan.zoneCount).toBe(6);
    expect(plan.levelCount).toBe(5);
    expect(plan.positionCount).toBe(8);
    expect(plan.plannedCount).toBe(1440);
    expect(service.estimateCount(sampleInput())).toBe(1440);
    expect(plan.aisles[0]).toBe("A");
    expect(plan.aisles[plan.aisles.length - 1]).toBe("F");
  });

  it("generates all sample locations with Stage 1 location_code", () => {
    const result = service.generate(sampleInput());
    expect(result.plannedCount).toBe(1440);
    expect(result.createdCount).toBe(1440);
    expect(result.skippedCount).toBe(0);

    const all = locations.listByWarehouse(warehouseId);
    expect(all).toHaveLength(1440);

    const first = locations.findByCoordinates(warehouseId, "A", 1, 1, 1);
    const last = locations.findByCoordinates(warehouseId, "F", 6, 5, 8);
    expect(first?.location_code).toBe(buildLocationCode("A", 1, 1, 1));
    expect(last?.location_code).toBe(buildLocationCode("F", 6, 5, 8));
    expect(first?.location_code).toBe("A-01-01-01");
    expect(last?.location_code).toBe("F-06-05-08");
  });

  it("skips existing locations and does not duplicate", () => {
    locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });

    const result = service.generate({
      warehouseId,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 3,
    });

    expect(result.plannedCount).toBe(3);
    expect(result.createdCount).toBe(2);
    expect(result.skippedCount).toBe(1);
    expect(locations.listByWarehouse(warehouseId)).toHaveLength(3);
  });

  it("second identical generate creates zero new rows", () => {
    service.generate({
      warehouseId,
      aisleStart: "B",
      aisleEnd: "B",
      zoneStart: 1,
      zoneEnd: 2,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 2,
    });
    const second = service.generate({
      warehouseId,
      aisleStart: "B",
      aisleEnd: "B",
      zoneStart: 1,
      zoneEnd: 2,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 2,
    });
    expect(second.createdCount).toBe(0);
    expect(second.skippedCount).toBe(4);
    expect(locations.listByWarehouse(warehouseId)).toHaveLength(4);
  });

  it("rolls back the whole batch when a non-duplicate DB error occurs", () => {
    const locRepo = (
      service as unknown as { locations: LocationRepository }
    ).locations;
    const realTryInsert = locRepo.tryInsert.bind(locRepo);
    let calls = 0;
    locRepo.tryInsert = (input) => {
      calls += 1;
      if (calls === 3) {
        throw new Error("simulated database failure");
      }
      return realTryInsert(input);
    };

    expect(() =>
      service.generate({
        warehouseId,
        aisleStart: "A",
        aisleEnd: "A",
        zoneStart: 1,
        zoneEnd: 1,
        levelStart: 1,
        levelEnd: 1,
        positionStart: 1,
        positionEnd: 5,
      }),
    ).toThrow("simulated database failure");

    expect(locations.listByWarehouse(warehouseId)).toHaveLength(0);
  });

  it("rejects missing warehouse and invalid warehouseId", () => {
    expect(() =>
      service.generate({ ...sampleInput(), warehouseId: 99999 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.generate({ ...sampleInput(), warehouseId: 0 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.generate({ ...sampleInput(), warehouseId: 1.5 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.generate({ ...sampleInput(), warehouseId: Number.NaN }),
    ).toThrow(ValidationError);
    expect(() =>
      service.generate({
        ...sampleInput(),
        warehouseId: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(ValidationError);
  });

  it("rejects inverted and invalid coordinate ranges", () => {
    expect(() =>
      service.plan({ ...sampleInput(), aisleStart: "F", aisleEnd: "A" }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), zoneStart: 6, zoneEnd: 1 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), levelStart: 5, levelEnd: 1 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), positionStart: 8, positionEnd: 1 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), zoneStart: 0 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), levelStart: -1 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), positionEnd: 1.2 }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), aisleStart: "" }),
    ).toThrow(ValidationError);
    expect(() =>
      service.plan({ ...sampleInput(), aisleStart: "A1" }),
    ).toThrow(ValidationError);
  });

  it("rejects planned counts above the central safety limit", () => {
    expect(MAX_LOCATION_GENERATION_COUNT).toBe(100_000);
    expect(() =>
      service.plan({
        warehouseId,
        aisleStart: "A",
        aisleEnd: "Z",
        zoneStart: 1,
        zoneEnd: 100,
        levelStart: 1,
        levelEnd: 100,
        positionStart: 1,
        positionEnd: 100,
      }),
    ).toThrow(ValidationError);
  });

  it("supports multi-letter aisle generation across Z → AA", () => {
    const result = service.generate({
      warehouseId,
      aisleStart: "Z",
      aisleEnd: "AA",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 1,
    });
    expect(result.createdCount).toBe(2);
    expect(
      locations.findByCoordinates(warehouseId, "Z", 1, 1, 1)?.location_code,
    ).toBe("Z-01-01-01");
    expect(
      locations.findByCoordinates(warehouseId, "AA", 1, 1, 1)?.location_code,
    ).toBe("AA-01-01-01");
  });
});
