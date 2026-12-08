import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { ProductSearchService } from "../src/services/ProductSearchService.js";
import {
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_RESULTS,
} from "../src/services/searchConstants.js";

describe("ProductSearchService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let service: ProductSearchService;
  let wh1: number;
  let wh2: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);
    service = new ProductSearchService(db);

    wh1 = warehouses.create({ code: "DEMO-WH", name: "Demo 1" }).id;
    wh2 = warehouses.create({ code: "DEMO-WH2", name: "Demo 2" }).id;

    // Z / AA / AB locations
    for (const aisle of ["Z", "AA", "AB"] as const) {
      locations.create({
        warehouse_id: wh1,
        aisle,
        zone: 1,
        level: 2,
        position: 1,
      });
      locations.create({
        warehouse_id: wh1,
        aisle,
        zone: 1,
        level: 1,
        position: 1,
      });
    }
    locations.create({
      warehouse_id: wh2,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
  });

  function loc(
    warehouseId: number,
    aisle: string,
    zone: number,
    level: number,
    position: number,
  ) {
    return locations.findByCoordinates(
      warehouseId,
      aisle,
      zone,
      level,
      position,
    )!;
  }

  it("matches reference / barcode / name exactly and case-insensitively for names", () => {
    products.create({
      reference: "905001",
      barcode: "8053630050015",
      name: "球泡灯A60",
    });
    products.create({
      reference: "ENG-1",
      barcode: "999",
      name: "Amber Bulb",
    });

    expect(service.search("905001")[0]?.reference).toBe("905001");
    expect(service.search("8053630050015")[0]?.reference).toBe("905001");
    expect(service.search("球泡灯A60")[0]?.reference).toBe("905001");
    expect(service.search("amber bulb")[0]?.reference).toBe("ENG-1");
  });

  it("supports name prefix and contains matching", () => {
    products.create({ reference: "P1", name: "球泡灯A60", barcode: null });
    products.create({ reference: "P2", name: "LED球泡灯", barcode: null });
    const prefix = service.search("球泡");
    expect(prefix.map((p) => p.reference).sort()).toEqual(["P1", "P2"]);
    expect(service.search("泡灯").some((p) => p.reference === "P1")).toBe(true);
  });

  it("normalizes whitespace and ignores empty / blank queries without DB work", () => {
    products.create({ reference: "905001", name: "X", barcode: null });
    const spy = vi.spyOn(db, "prepare");
    expect(service.search("   ")).toEqual([]);
    expect(service.search("")).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    expect(service.search("  905001  ")[0]?.reference).toBe("905001");
  });

  it("rejects oversized queries", () => {
    expect(() => service.search("x".repeat(MAX_SEARCH_QUERY_LENGTH + 1))).toThrow(
      ValidationError,
    );
  });

  it("returns one product for multi-location / multi-batch stock with correct aggregates", () => {
    const product = products.create({
      reference: "MULTI",
      name: "Multi Loc",
      barcode: "111",
    });
    const z = loc(wh1, "Z", 1, 2, 1);
    const aa = loc(wh1, "AA", 1, 1, 1);
    const otherWh = loc(wh2, "A", 1, 1, 1);

    productLocations.create({
      product_id: product.id,
      location_id: z.id,
      quantity: 2,
      batch_no: "B1",
    });
    productLocations.create({
      product_id: product.id,
      location_id: z.id,
      quantity: 3,
      batch_no: "B2",
    });
    productLocations.create({
      product_id: product.id,
      location_id: aa.id,
      quantity: 4,
    });
    productLocations.create({
      product_id: product.id,
      location_id: otherWh.id,
      quantity: 1,
    });

    let locationAggQueries = 0;
    const original = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      if (
        typeof sql === "string" &&
        sql.includes("FROM product_locations pl") &&
        sql.includes("GROUP BY")
      ) {
        locationAggQueries += 1;
      }
      return original(sql);
    }) as typeof db.prepare);

    const results = service.search("MULTI");
    expect(results).toHaveLength(1);
    expect(results[0]?.locationCount).toBe(3);
    expect(results[0]?.totalQuantity).toBe(10);
    const zSummary = results[0]?.locations.find((l) => l.locationId === z.id);
    expect(zSummary?.quantity).toBe(5);
    expect(zSummary?.batchCount).toBe(2);
    expect(locationAggQueries).toBe(1);

    // aisle Excel order within same warehouse: Z before AA
    const codes = results[0]!.locations
      .filter((l) => l.warehouseId === wh1)
      .map((l) => l.aisle);
    expect(codes).toEqual(["Z", "AA"]);
  });

  it("includes products with no locations and zero-quantity locations", () => {
    products.create({ reference: "NOLOC", name: "Unassigned", barcode: null });
    const zeroProduct = products.create({
      reference: "ZERO",
      name: "Zero Stock",
      barcode: null,
    });
    const z = loc(wh1, "Z", 1, 1, 1);
    productLocations.create({
      product_id: zeroProduct.id,
      location_id: z.id,
      quantity: 0,
    });

    const noLoc = service.search("NOLOC")[0];
    expect(noLoc?.locationCount).toBe(0);
    expect(noLoc?.totalQuantity).toBe(0);
    expect(noLoc?.locations).toEqual([]);

    const zero = service.search("ZERO")[0];
    expect(zero?.locationCount).toBe(1);
    expect(zero?.totalQuantity).toBe(0);
    expect(zero?.locations[0]?.quantity).toBe(0);
  });

  it("does not mix products and returns empty for no matches", () => {
    products.create({ reference: "A1", name: "Alpha", barcode: "1" });
    products.create({ reference: "B1", name: "Beta", barcode: "2" });
    const alpha = service.search("Alpha");
    expect(alpha).toHaveLength(1);
    expect(alpha[0]?.reference).toBe("A1");
    expect(service.search("ZZZ-NONE")).toEqual([]);
  });

  it("caps result count at MAX_SEARCH_RESULTS", () => {
    for (let i = 0; i < MAX_SEARCH_RESULTS + 5; i += 1) {
      products.create({
        reference: `REF-${String(i).padStart(3, "0")}`,
        name: `SharedName ${i}`,
        barcode: null,
      });
    }
    expect(service.search("SharedName")).toHaveLength(MAX_SEARCH_RESULTS);
  });

  it("rejects non-string queries", () => {
    expect(() => service.search(123 as unknown as string)).toThrow(
      ValidationError,
    );
  });

  describe("findByBarcodeExact", () => {
    it("matches barcode only and does not use name fuzzy", () => {
      products.create({
        reference: "905001",
        barcode: "8053630050015",
        name: "球泡灯A60",
      });
      products.create({
        reference: "OTHER",
        barcode: null,
        name: "8053630050015",
      });

      const hit = service.findByBarcodeExact("8053630050015");
      expect(hit?.reference).toBe("905001");
      expect(service.findByBarcodeExact("球泡灯A60")).toBeNull();
      expect(service.findByBarcodeExact("905001")).toBeNull();
      expect(service.findByBarcodeExact("9999999999999")).toBeNull();
    });

    it("returns location aggregates without N+1 and includes zero stock", () => {
      const p = products.create({
        reference: "ZERO",
        barcode: "8053630050060",
        name: "Zero",
      });
      const z = loc(wh1, "Z", 1, 1, 1);
      productLocations.create({
        product_id: p.id,
        location_id: z.id,
        quantity: 0,
      });

      let locationAggQueries = 0;
      const original = db.prepare.bind(db);
      vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
        if (
          typeof sql === "string" &&
          sql.includes("FROM product_locations pl") &&
          sql.includes("GROUP BY")
        ) {
          locationAggQueries += 1;
        }
        return original(sql);
      }) as typeof db.prepare);

      const result = service.findByBarcodeExact("8053630050060");
      expect(result?.locationCount).toBe(1);
      expect(result?.totalQuantity).toBe(0);
      expect(locationAggQueries).toBe(1);
    });

    it("does not call search/name fuzzy SQL paths", () => {
      products.create({
        reference: "X",
        barcode: "ABC905001XYZ",
        name: "Code128",
      });
      const spy = vi.spyOn(db, "prepare");
      service.findByBarcodeExact("ABC905001XYZ");
      const sqls = spy.mock.calls.map((c) => String(c[0]));
      expect(sqls.some((s) => s.includes("LIKE"))).toBe(false);
      expect(sqls.some((s) => s.includes("UNION"))).toBe(false);
      spy.mockRestore();
    });
  });
});
