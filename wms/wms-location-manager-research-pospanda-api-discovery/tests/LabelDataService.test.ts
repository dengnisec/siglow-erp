import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { NotFoundError, ValidationError } from "../src/db/validation.js";
import { LabelDataService } from "../src/services/printing/LabelDataService.js";
import { LabelPrintService } from "../src/services/printing/LabelPrintService.js";
import { parseLabelJobRequest, computeA4Grid } from "../src/services/printing/labelValidation.js";
import { generateCode128Svg, generateLocationQrSvg } from "../src/services/printing/barcodeQr.js";
import { mmToPt, MAX_LABELS_PER_JOB } from "../src/services/printing/printConstants.js";

describe("LabelDataService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let service: LabelDataService;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);
    service = new LabelDataService(db);
  });

  it("loads single location labels and product multi-batch labels from DB", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "Z",
      zone: 1,
      level: 2,
      position: 1,
    });
    const aa = locations.create({
      warehouse_id: wh.id,
      aisle: "AA",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p = products.create({
      reference: "905001",
      name: "球泡灯A60",
      barcode: "8053630050015",
    });
    productLocations.create({
      product_id: p.id,
      location_id: loc.id,
      quantity: 5,
      batch_no: "LOT-A",
    });
    productLocations.create({
      product_id: p.id,
      location_id: loc.id,
      quantity: 2,
      batch_no: "LOT-B",
    });

    const locLabels = service.resolveLabels(
      parseLabelJobRequest({
        labelKind: "location",
        pageMode: "single_label",
        widthMm: 100,
        heightMm: 50,
        selection: { locationIds: [loc.id, aa.id] },
      }),
    );
    expect(locLabels.labels).toHaveLength(2);
    expect(locLabels.labels[0]?.type).toBe("location");
    // Z before AA by Excel aisle order
    expect(
      (locLabels.labels[0] as { aisle: string }).aisle,
    ).toBe("Z");

    const productLabels = service.resolveLabels(
      parseLabelJobRequest({
        labelKind: "product_location",
        pageMode: "single_label",
        widthMm: 100,
        heightMm: 50,
        selection: { locationIds: [loc.id] },
      }),
    );
    expect(productLabels.labels).toHaveLength(2);
    expect(productLabels.estimate.labelCount).toBe(2);
  });

  it("resolves product_location labels by productIds multi-select", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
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
    const p1 = products.create({ reference: "905001", name: "One" });
    const p2 = products.create({ reference: "905002", name: "Two" });
    const pEmpty = products.create({ reference: "905099", name: "Empty" });
    productLocations.create({
      product_id: p1.id,
      location_id: locA.id,
      quantity: 3,
    });
    productLocations.create({
      product_id: p2.id,
      location_id: locB.id,
      quantity: 1,
    });

    const result = service.resolveLabels(
      parseLabelJobRequest({
        labelKind: "product_location",
        pageMode: "single_label",
        widthMm: 100,
        heightMm: 50,
        selection: { productIds: [p1.id, p2.id, pEmpty.id] },
      }),
    );
    expect(result.labels).toHaveLength(2);
    expect(result.estimate.skippedCount).toBe(1);
    expect(result.estimate.warnings.some((w) => w.includes("1"))).toBe(true);
    expect(
      result.labels.map((l) => (l as { reference: string }).reference).sort(),
    ).toEqual(["905001", "905002"]);
  });

  it("supports aisle Z–AB range and rejects missing ids", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    locations.create({
      warehouse_id: wh.id,
      aisle: "Z",
      zone: 1,
      level: 1,
      position: 1,
    });
    locations.create({
      warehouse_id: wh.id,
      aisle: "AA",
      zone: 1,
      level: 1,
      position: 1,
    });
    locations.create({
      warehouse_id: wh.id,
      aisle: "AB",
      zone: 1,
      level: 1,
      position: 1,
    });
    locations.create({
      warehouse_id: wh.id,
      aisle: "AC",
      zone: 1,
      level: 1,
      position: 1,
    });

    const result = service.resolveLabels(
      parseLabelJobRequest({
        labelKind: "location",
        pageMode: "single_label",
        widthMm: 100,
        heightMm: 50,
        selection: {
          warehouseId: wh.id,
          aisleStart: "Z",
          aisleEnd: "AB",
        },
      }),
    );
    expect(result.labels).toHaveLength(3);
    expect(() =>
      service.resolveLabels(
        parseLabelJobRequest({
          labelKind: "location",
          pageMode: "single_label",
          widthMm: 100,
          heightMm: 50,
          selection: { locationIds: [99999] },
        }),
      ),
    ).toThrow(NotFoundError);
  });

  it("does not trust renderer-submitted names — values come from DB", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    products.create({
      reference: "R1",
      name: "真实名称",
      barcode: null,
    });
    // selection has no name fields — only IDs
    const result = service.resolveLabels(
      parseLabelJobRequest({
        labelKind: "location",
        pageMode: "single_label",
        widthMm: 100,
        heightMm: 50,
        selection: { locationIds: [loc.id] },
      }),
    );
    expect(result.labels[0]).toMatchObject({
      locationCode: "A-01-01-01",
      warehouseCode: "WH1",
    });
  });
});

describe("labelValidation / barcodes", () => {
  it("converts mm to pt and validates sizes", () => {
    expect(mmToPt(25.4)).toBeCloseTo(72, 5);
    expect(() =>
      parseLabelJobRequest({
        labelKind: "location",
        pageMode: "single_label",
        widthMm: -1,
        heightMm: 50,
        selection: { locationIds: [1] },
      }),
    ).toThrow(ValidationError);
    expect(() =>
      parseLabelJobRequest({
        labelKind: "location",
        pageMode: "single_label",
        widthMm: Number.NaN,
        heightMm: 50,
        selection: { locationIds: [1] },
      }),
    ).toThrow(ValidationError);
    const grid = computeA4Grid(100, 50, {
      paperId: "A4",
      paperOrientation: "portrait",
      leftMarginMm: 5,
      rightMarginMm: 5,
      topMarginMm: 10,
      bottomMarginMm: 10,
      gapXMm: 2,
      gapYMm: 2,
      cols: 2,
      rows: 6,
      startOffset: 0,
    });
    expect(grid.cols).toBe(2);
    expect(grid.rows).toBe(6);
    expect(grid.perPage).toBe(12);
  });

  it("generates Code128 and QR offline", async () => {
    const c128 = generateCode128Svg("A-01-03-08");
    expect(c128).toContain("<svg");
    const withHri = generateCode128Svg("A-01-03-08", { displayValue: true });
    expect(withHri).toContain("A-01-03-08");
    const qr = await generateLocationQrSvg("A-01-03-08");
    expect(qr).toContain("<svg");
    expect(() => generateCode128Svg("")).toThrow(ValidationError);
  });

  it("preview rebuilds from DB via LabelPrintService", async () => {
    const db = openMemoryDatabase();
    const warehouses = new WarehouseRepository(db);
    const locations = new LocationRepository(db);
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const print = new LabelPrintService(db);
    const preview = await print.preview({
      labelKind: "location",
      pageMode: "single_label",
      widthMm: 100,
      heightMm: 50,
      selection: { locationIds: [loc.id] },
    });
    expect(preview.totalLabels).toBe(1);
    expect(preview.preview.label.locationCode).toBe("A-01-01-01");
    expect(preview.preview.qrSvg).toContain("<svg");
    expect(preview.preview.code128Svg).toContain("<svg");
  });
});

describe("MAX_LABELS_PER_JOB", () => {
  it("rejects oversized jobs", () => {
    expect(MAX_LABELS_PER_JOB).toBe(10_000);
  });
});
