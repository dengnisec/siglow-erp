import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { MobileCatalogService } from "../src/services/mobile/MobileCatalogService.js";

describe("MobileCatalogService", () => {
  let db: SqliteDatabase;
  let catalog: MobileCatalogService;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;

  beforeEach(() => {
    db = openMemoryDatabase();
    catalog = new MobileCatalogService(db);
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);

    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "SKU-1",
      name: "Lamp",
      barcode: "08053630050015",
    });
    const p2 = products.create({
      reference: "SKU-2",
      name: "Bulb",
      barcode: "8053630050022",
    });
    db.prepare(
      `INSERT INTO product_barcodes (product_id, barcode, label, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(p2.id, "ALIAS-BULB", "alias", new Date().toISOString());
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 5,
    });
    productLocations.create({
      product_id: p2.id,
      location_id: loc.id,
      quantity: 2,
    });
  });

  it("returns catalog manifest", () => {
    const m = catalog.getManifest();
    expect(m.ok).toBe(true);
    expect(m.schemaVersion).toBe(1);
    expect(m.productCount).toBe(2);
    expect(m.barcodeCount).toBeGreaterThanOrEqual(3);
    expect(m.locationCount).toBe(2);
    expect(m.catalogVersion).toMatch(/^[a-f0-9]{16}$/);
  });

  it("full sync returns products with leading-zero and multi barcodes", () => {
    const page = catalog.listProducts({ mode: "full", limit: 50 });
    expect(page.mode).toBe("full");
    expect(page.products).toHaveLength(2);
    const lamp = page.products.find((p) => p.sku === "SKU-1");
    expect(lamp?.primaryBarcode).toBe("08053630050015");
    expect(lamp?.barcodes).toContain("08053630050015");
    const bulb = page.products.find((p) => p.sku === "SKU-2");
    expect(bulb?.barcodes).toEqual(
      expect.arrayContaining(["8053630050022", "ALIAS-BULB"]),
    );
    expect(bulb?.barcodes).toHaveLength(2);
  });

  it("incremental sync returns tombstones after product delete", () => {
    const before = catalog.getManifest().catalogVersion;
    const since = new Date(Date.now() - 1000).toISOString();
    const p1 = products.listAll().find((p) => p.reference === "SKU-1")!;
    // Stage 18.2 write guard: deleteById refuses products with stock/history — zero and
    // remove the product_locations row first (also emits the location_binding tombstone).
    const row = productLocations.listByProduct(p1.id)[0]!;
    productLocations.setQuantity(row.id, 0);
    productLocations.deleteZeroQuantityRows({ productId: p1.id });
    products.deleteById(p1.id);
    const page = catalog.listProducts({
      mode: "incremental",
      since,
      limit: 50,
    });
    expect(page.mode).toBe("incremental");
    expect(page.tombstones.some((t) => t.entityType === "product")).toBe(true);
    expect(page.tombstones.some((t) => t.entityType === "barcode")).toBe(true);
    expect(
      page.tombstones.some((t) => t.entityType === "location_binding"),
    ).toBe(true);
    expect(catalog.getManifest().catalogVersion).not.toBe(before);
  });

  it("delete alias barcode records tombstone", () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const result = catalog.deleteBarcodeAlias("ALIAS-BULB");
    expect(result.deleted).toBe(true);
    const page = catalog.listProducts({
      mode: "incremental",
      since,
      limit: 50,
    });
    expect(
      page.tombstones.some(
        (t) => t.entityType === "barcode" && t.entityId === "ALIAS-BULB",
      ),
    ).toBe(true);
    const remaining = db
      .prepare(`SELECT COUNT(*) AS c FROM product_barcodes WHERE barcode = ?`)
      .get("ALIAS-BULB") as { c: number };
    expect(remaining.c).toBe(0);
  });

  it("unbind location records location_binding tombstone", () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const p1 = products.listAll().find((p) => p.reference === "SKU-1")!;
    const binding = productLocations.listByProduct(p1.id)[0]!;
    const loc = locations.findById(binding.location_id)!;
    expect(productLocations.deleteById(binding.id)).toBe(true);
    const page = catalog.listProducts({
      mode: "incremental",
      since,
      limit: 50,
    });
    expect(
      page.tombstones.some(
        (t) =>
          t.entityType === "location_binding" &&
          t.entityId === `${p1.id}:${loc.location_code}`,
      ),
    ).toBe(true);
  });

  it("deactivate product records tombstone and active false", () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const p2 = products.listAll().find((p) => p.reference === "SKU-2")!;
    catalog.markProductInactive(p2.id);
    const page = catalog.listProducts({
      mode: "incremental",
      since,
      limit: 50,
    });
    expect(
      page.tombstones.some(
        (t) => t.entityType === "product" && t.entityId === String(p2.id),
      ),
    ).toBe(true);
    const updated = page.products.find((p) => p.productId === String(p2.id));
    expect(updated?.active).toBe(false);
  });

  it("supports cursor pagination", () => {
    const first = catalog.listProducts({ mode: "full", limit: 1 });
    expect(first.products).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    const second = catalog.listProducts({
      mode: "full",
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.products).toHaveLength(1);
    expect(second.products[0]!.productId).not.toBe(
      first.products[0]!.productId,
    );
  });
});
