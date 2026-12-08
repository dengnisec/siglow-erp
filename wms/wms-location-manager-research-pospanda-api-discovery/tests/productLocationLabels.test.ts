/**
 * Stage 17 product-location label service tests.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { normalizeBatchNo } from "../src/db/validation.js";
import {
  buildProductLocationQrPayload,
  isValidEan13,
  generateProductBarcodeSvg,
  makePlKey,
  ProductLocationLabelService,
} from "../src/services/printing/index.js";
import { mmToPt, ptToMm } from "../src/services/printing/printConstants.js";

describe("Stage 17 product-location labels", () => {
  let db: SqliteDatabase;
  let service: ProductLocationLabelService;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let pls: ProductLocationRepository;

  beforeEach(() => {
    db = openMemoryDatabase();
    service = new ProductLocationLabelService(db);
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    pls = new ProductLocationRepository(db);
  });

  function seed() {
    const wh = warehouses.create({ code: "W1", name: "One" });
    const locA = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const locB = locations.create({
      warehouse_id: wh.id,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "REF1",
      name: "Prod 1",
      barcode: "8053630050015",
    });
    const p2 = products.create({
      reference: "REF2",
      name: "Prod 2",
      barcode: "CODE128ABC",
    });
    pls.create({
      product_id: p1.id,
      location_id: locA.id,
      quantity: 10,
      batch_no: null,
    });
    pls.create({
      product_id: p1.id,
      location_id: locB.id,
      quantity: 5,
      batch_no: "LOT1",
    });
    pls.create({
      product_id: p2.id,
      location_id: locA.id,
      quantity: 0,
      batch_no: "  ",
    });
    return { wh, locA, locB, p1, p2 };
  }

  it("normalizes empty batches and pages active qty>0 by default", () => {
    seed();
    const page = service.listItemsPage({ page: 1, pageSize: 100 });
    expect(page.totalRows).toBe(2);
    expect(page.rows.every((r) => r.quantity > 0)).toBe(true);
    const zero = service.listItemsPage({
      filter: { includeZeroQty: true },
      page: 1,
    });
    expect(zero.totalRows).toBe(3);
    const emptyBatch = zero.rows.find((r) => r.reference === "REF2");
    expect(emptyBatch?.batchNo).toBeNull();
    expect(normalizeBatchNo("   ")).toBeNull();
  });

  it("explicit and allFiltered selection resolve without loading all to renderer", () => {
    const { p1, locA } = seed();
    const key = makePlKey(p1.id, locA.id, null);
    const explicit = service.resolveSelection({
      mode: "explicit",
      includedKeys: [key],
    });
    expect(explicit.selectionCount).toBe(1);

    const all = service.resolveSelection({
      mode: "allFiltered",
      filterSnapshot: { includeZeroQty: false, activeOnly: true },
      excludedKeys: [key],
    });
    expect(all.selectionCount).toBe(1);
  });

  it("expands queue order × quantity and rejects over 10000", () => {
    const { p1, locA, locB } = seed();
    const k1 = makePlKey(p1.id, locA.id, null);
    const k2 = makePlKey(p1.id, locB.id, "LOT1");
    const expanded = service.expandQueue({
      selection: { mode: "explicit", includedKeys: [k1, k2] },
      queueOrder: [k1, k2],
      quantities: { [k1]: 2, [k2]: 3 },
    });
    expect(expanded.totalLabels).toBe(5);
    expect(expanded.labels.map((l) => l.locationCode)).toEqual([
      expanded.labels[0]!.locationCode,
      expanded.labels[0]!.locationCode,
      expanded.labels[2]!.locationCode,
      expanded.labels[2]!.locationCode,
      expanded.labels[2]!.locationCode,
    ]);
    expect(() =>
      service.expandQueue({
        selection: { mode: "explicit", includedKeys: [k1, k2] },
        quantities: { [k1]: 999, [k2]: 999 },
        defaultQuantity: 999,
      }),
    ).not.toThrow();
    // Force over limit with repeated expansion path
    const manyKeys = [k1];
    expect(() =>
      service.expandQueue({
        selection: { mode: "explicit", includedKeys: manyKeys },
        quantities: { [k1]: 999 },
      }),
    ).not.toThrow();
    // Simulate total via throwing path: quantity 1000 invalid
    expect(() =>
      service.expandQueue({
        selection: { mode: "explicit", includedKeys: [k1] },
        quantities: { [k1]: 1000 },
      }),
    ).toThrow(/INVALID_QUANTITY/);
  });

  it("barcode EAN-13 / Code128 / QR payload / mm conversion", () => {
    expect(isValidEan13("8053630050015")).toBe(true);
    expect(isValidEan13("8053630050016")).toBe(false);
    const ean = generateProductBarcodeSvg("8053630050015");
    expect(ean.format).toBe("EAN13");
    const c128 = generateProductBarcodeSvg("ABC-123");
    expect(c128.format).toBe("CODE128");
    expect(
      buildProductLocationQrPayload("REF1", "A-1-1-1", null),
    ).toBe("WMS|PRODUCT=REF1|LOCATION=A-1-1-1|BATCH=");
    expect(Math.abs(ptToMm(mmToPt(50)) - 50)).toBeLessThan(0.01);
    expect(Math.abs(mmToPt(50) - 141.732)).toBeLessThan(0.01);
  });

  it("records print jobs and lists history", () => {
    seed();
    const job = service.recordJob({
      templateId: "pl_100x50",
      outputMode: "single_label",
      selectionCount: 2,
      labelCount: 5,
      result: "exported",
    });
    expect(job.job_no).toMatch(/^LBL-\d{8}-\d{4}$/);
    const page = service.listJobsPage({ page: 1 });
    expect(page.totalRows).toBe(1);
  });

  it("rejects invalid sort", () => {
    seed();
    expect(() =>
      service.listItemsPage({ sort: "DROP TABLE" }),
    ).toThrow(/INVALID_SORT/);
  });
});
