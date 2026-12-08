import { beforeEach, describe, expect, it } from "vitest";
import {
  openMemoryDatabase,
  ProductRepository,
  ValidationError,
  type SqliteDatabase,
} from "../src/db/index.js";

describe("ProductRepository", () => {
  let db: SqliteDatabase;
  let products: ProductRepository;

  beforeEach(() => {
    db = openMemoryDatabase();
    products = new ProductRepository(db);
  });

  it("creates a product", () => {
    const product = products.create({
      reference: " 905001 ",
      name: " Widget ",
      barcode: " 8001234567890 ",
    });
    expect(product.reference).toBe("905001");
    expect(product.name).toBe("Widget");
    expect(product.barcode).toBe("8001234567890");
    expect(products.findByReference("905001")?.id).toBe(product.id);
    expect(products.findByBarcode("8001234567890")?.id).toBe(product.id);
  });

  it("rejects duplicate reference", () => {
    products.create({ reference: "REF-1", name: "A" });
    expect(() =>
      products.create({ reference: "REF-1", name: "B" }),
    ).toThrow(ValidationError);
  });

  it("rejects duplicate barcode when non-null", () => {
    products.create({
      reference: "REF-A",
      name: "A",
      barcode: "111",
    });
    expect(() =>
      products.create({
        reference: "REF-B",
        name: "B",
        barcode: "111",
      }),
    ).toThrow(ValidationError);
  });

  it("allows multiple products with null barcode", () => {
    const a = products.create({
      reference: "REF-NULL-1",
      name: "A",
      barcode: null,
    });
    const b = products.create({
      reference: "REF-NULL-2",
      name: "B",
      barcode: "   ",
    });
    expect(a.barcode).toBeNull();
    expect(b.barcode).toBeNull();
  });

  it("updates product fields", () => {
    const product = products.create({
      reference: "R1",
      name: "Old",
      barcode: "B1",
    });
    const updated = products.update(product.id, {
      name: "New",
      barcode: null,
    });
    expect(updated.name).toBe("New");
    expect(updated.barcode).toBeNull();
  });
});
