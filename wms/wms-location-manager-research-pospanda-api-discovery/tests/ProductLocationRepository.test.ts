import { beforeEach, describe, expect, it } from "vitest";
import {
  InsufficientStockError,
  LocationRepository,
  NotFoundError,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";

describe("ProductLocationRepository", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let warehouseId: number;
  let locationA: number;
  let locationB: number;
  let product1: number;
  let product2: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);

    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    locationA = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    }).id;
    locationB = locations.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
    }).id;
    product1 = products.create({ reference: "P1", name: "Product 1" }).id;
    product2 = products.create({ reference: "P2", name: "Product 2" }).id;
  });

  it("allows one product on multiple locations", () => {
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 5,
      batch_no: "LOT-1",
    });
    productLocations.create({
      product_id: product1,
      location_id: locationB,
      quantity: 3,
      batch_no: "LOT-1",
    });
    expect(productLocations.listByProduct(product1)).toHaveLength(2);
  });

  it("allows one location with multiple products", () => {
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
    });
    productLocations.create({
      product_id: product2,
      location_id: locationA,
      quantity: 2,
    });
    expect(productLocations.listByLocation(locationA)).toHaveLength(2);
  });

  it("rejects duplicate same product + location + batch", () => {
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
      batch_no: "BATCH-X",
    });
    expect(() =>
      productLocations.create({
        product_id: product1,
        location_id: locationA,
        quantity: 2,
        batch_no: "BATCH-X",
      }),
    ).toThrow(ValidationError);
  });

  it("rejects duplicate empty/null batch for same product + location", () => {
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
      batch_no: null,
    });
    expect(() =>
      productLocations.create({
        product_id: product1,
        location_id: locationA,
        quantity: 2,
        batch_no: "  ",
      }),
    ).toThrow(ValidationError);
  });

  it("trims batch_no and treats empty as NULL", () => {
    const row = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
      batch_no: "  LOT-42  ",
    });
    expect(row.batch_no).toBe("LOT-42");
    expect(
      productLocations.findByProductLocationBatch(
        product1,
        locationA,
        "LOT-42",
      )?.id,
    ).toBe(row.id);

    const empty = productLocations.create({
      product_id: product1,
      location_id: locationB,
      quantity: 0,
      batch_no: "",
    });
    expect(empty.batch_no).toBeNull();
  });

  it("treats batch_no as case-sensitive", () => {
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
      batch_no: "lot-a",
    });
    const other = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
      batch_no: "LOT-A",
    });
    expect(other.batch_no).toBe("LOT-A");
    expect(productLocations.listByProduct(product1)).toHaveLength(2);
  });

  it("increases and decreases quantity atomically", () => {
    const row = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 10,
    });
    expect(productLocations.increaseQuantity(row.id, 5).quantity).toBe(15);
    expect(productLocations.decreaseQuantity(row.id, 3).quantity).toBe(12);
  });

  it("rejects adjustQuantity when delta is 0", () => {
    const row = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 5,
    });
    expect(() => productLocations.adjustQuantity(row.id, 0)).toThrow(
      ValidationError,
    );
    expect(productLocations.findById(row.id)?.quantity).toBe(5);
  });

  it("throws NotFoundError when adjusting a missing product_location", () => {
    expect(() => productLocations.adjustQuantity(999_999, 1)).toThrow(
      NotFoundError,
    );
  });

  it("fails decrease when stock insufficient and leaves row unchanged", () => {
    const row = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 4,
    });
    expect(() => productLocations.decreaseQuantity(row.id, 5)).toThrow(
      InsufficientStockError,
    );
    expect(productLocations.findById(row.id)?.quantity).toBe(4);
  });

  it("rejects negative quantity on create and setQuantity", () => {
    expect(() =>
      productLocations.create({
        product_id: product1,
        location_id: locationA,
        quantity: -1,
      }),
    ).toThrow(ValidationError);

    const row = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
    });
    expect(() => productLocations.setQuantity(row.id, -3)).toThrow(
      ValidationError,
    );
    expect(productLocations.findById(row.id)?.quantity).toBe(1);
  });

  it("rejects non-integer quantity", () => {
    expect(() =>
      productLocations.create({
        product_id: product1,
        location_id: locationA,
        quantity: 1.5,
      }),
    ).toThrow(ValidationError);
  });

  it("allows quantity 0 and deletes zero-quantity rows explicitly", () => {
    const zero = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 0,
    });
    productLocations.create({
      product_id: product2,
      location_id: locationA,
      quantity: 2,
    });
    expect(productLocations.deleteZeroQuantityRows({ locationId: locationA })).toBe(
      1,
    );
    expect(productLocations.findById(zero.id)).toBeNull();
    expect(productLocations.listByLocation(locationA)).toHaveLength(1);
  });

  it("refuses to delete a product with product_locations rows (Stage 18.2 write guard)", () => {
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 2,
    });
    productLocations.create({
      product_id: product1,
      location_id: locationB,
      quantity: 1,
      batch_no: "B1",
    });

    expect(() => products.deleteById(product1)).toThrow("PRODUCT_HAS_STOCK");
    expect(productLocations.listByProduct(product1)).toHaveLength(2);
  });

  it("cascades product_locations when location is deleted", () => {
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 2,
    });
    productLocations.create({
      product_id: product2,
      location_id: locationA,
      quantity: 1,
    });

    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(locations.deleteById(locationA)).toBe(true);
    expect(productLocations.listByLocation(locationA)).toEqual([]);

    const orphans = db
      .prepare(
        `SELECT pl.id FROM product_locations pl
         LEFT JOIN locations l ON l.id = pl.location_id
         WHERE l.id IS NULL`,
      )
      .all();
    expect(orphans).toEqual([]);
  });

  it("keeps foreign_keys ON during Stage 2 operations", () => {
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 1,
    });
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  it("creates with revision=1 and bumps revision atomically on quantity change", () => {
    const row = productLocations.create({
      product_id: product1,
      location_id: locationA,
      quantity: 10,
    });
    expect(row.revision).toBe(1);

    const afterInc = productLocations.increaseQuantity(row.id, 2);
    expect(afterInc.quantity).toBe(12);
    expect(afterInc.revision).toBe(2);

    const afterDec = productLocations.decreaseQuantity(row.id, 1);
    expect(afterDec.quantity).toBe(11);
    expect(afterDec.revision).toBe(3);

    const same = productLocations.setQuantity(row.id, 11);
    expect(same.revision).toBe(3);

    const afterSet = productLocations.setQuantity(row.id, 20);
    expect(afterSet.quantity).toBe(20);
    expect(afterSet.revision).toBe(4);
  });
});
