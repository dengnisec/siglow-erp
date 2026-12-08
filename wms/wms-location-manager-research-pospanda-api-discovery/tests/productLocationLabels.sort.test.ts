/**
 * Stage 17.1: queue sort, natural location, expand order, limits, history remark.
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
import {
  LabelPrintService,
  LabelDataService,
  MAX_TOTAL_LABELS,
  makePlKey,
  naturalCompare,
  ProductLocationLabelService,
  sortQueueItems,
  DEFAULT_LABEL_LAYOUT_OPTIONS,
  DEFAULT_SHEET_LAYOUT,
  LABEL_TEMPLATE_IDS,
  type LabelJobConfig,
} from "../src/services/printing/index.js";

function ean13(body12: string): string {
  const digits = body12.replace(/\D/g, "").padStart(12, "0").slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const d = Number(digits[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return `${digits}${check}`;
}

describe("Stage 17.1 queue sort + limits", () => {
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

  it("naturalCompare: A2 < A10 < A100 and hyphenated codes", () => {
    const codes = ["A-100", "A-2", "A-10", "A1", "A2", "A10", "A-01-10", "A-01-02", "B10", "B2"];
    const sorted = [...codes].sort(naturalCompare);
    expect(sorted).toEqual([
      "A1",
      "A2",
      "A10",
      "A-01-02",
      "A-01-10",
      "A-2",
      "A-10",
      "A-100",
      "B2",
      "B10",
    ]);
  });

  it("keeps added order by default and expands quantity after sort", () => {
    const wh = warehouses.create({ code: "W1", name: "One" });
    const locB = locations.create({
      warehouse_id: wh.id,
      aisle: "B",
      zone: 2,
      level: 1,
      position: 1,
    });
    const locA = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p = products.create({
      reference: "REF",
      name: "N",
      barcode: ean13("805363005001"),
    });
    pls.create({
      product_id: p.id,
      location_id: locB.id,
      quantity: 2,
      batch_no: null,
    });
    pls.create({
      product_id: p.id,
      location_id: locA.id,
      quantity: 3,
      batch_no: null,
    });
    const kB = makePlKey(p.id, locB.id, null);
    const kA = makePlKey(p.id, locA.id, null);

    const added = service.expandQueue({
      selection: { mode: "explicit", includedKeys: [kB, kA] },
      queueOrder: [kB, kA],
      quantities: { [kB]: 2, [kA]: 3 },
      sortField: "added",
    });
    expect(added.labels.map((l) => l.locationCode)).toEqual([
      locB.location_code,
      locB.location_code,
      locA.location_code,
      locA.location_code,
      locA.location_code,
    ]);

    const byLoc = service.expandQueue({
      selection: { mode: "explicit", includedKeys: [kB, kA] },
      queueOrder: [kB, kA],
      quantities: { [kB]: 2, [kA]: 3 },
      sortField: "location",
      sortDirection: "asc",
    });
    expect(byLoc.labels.map((l) => l.locationCode)).toEqual([
      locA.location_code,
      locA.location_code,
      locA.location_code,
      locB.location_code,
      locB.location_code,
    ]);
  });

  it("sorts reference / productName / warehouse / batch with stable ties", () => {
    const whA = warehouses.create({ code: "WA", name: "Alpha" });
    const whB = warehouses.create({ code: "WB", name: "Beta" });
    const locA1 = locations.create({
      warehouse_id: whA.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const locA2 = locations.create({
      warehouse_id: whA.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
    });
    const locB1 = locations.create({
      warehouse_id: whB.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const pZ = products.create({
      reference: "Z-REF",
      name: "斑马",
      barcode: "CODE128-Z",
    });
    const pA = products.create({
      reference: "A-REF",
      name: "Prodotto IT",
      barcode: ean13("805363005002"),
    });
    pls.create({
      product_id: pZ.id,
      location_id: locA1.id,
      quantity: 1,
      batch_no: "LOT-B",
    });
    pls.create({
      product_id: pA.id,
      location_id: locA2.id,
      quantity: 1,
      batch_no: null,
    });
    pls.create({
      product_id: pA.id,
      location_id: locB1.id,
      quantity: 1,
      batch_no: "LOT-A",
    });
    const keys = [
      makePlKey(pZ.id, locA1.id, "LOT-B"),
      makePlKey(pA.id, locA2.id, null),
      makePlKey(pA.id, locB1.id, "LOT-A"),
    ];

    const byRef = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      sortField: "product",
      sortDirection: "asc",
    });
    expect(byRef.items.map((i) => i.reference)).toEqual([
      "A-REF",
      "A-REF",
      "Z-REF",
    ]);

    const byNameAsc = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      sortField: "productName",
      sortDirection: "asc",
    });
    const byNameDesc = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      sortField: "productName",
      sortDirection: "desc",
    });
    expect(byNameDesc.items.map((i) => i.productName)).toEqual(
      [...byNameAsc.items.map((i) => i.productName)].reverse(),
    );
    expect(byNameAsc.items.some((i) => i.productName === "斑马")).toBe(true);
    expect(byNameAsc.items.some((i) => i.productName === "Prodotto IT")).toBe(
      true,
    );

    const byWh = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      sortField: "warehouse",
      sortDirection: "asc",
    });
    expect(byWh.items.map((i) => i.warehouseCode)).toEqual([
      "WA",
      "WA",
      "WB",
    ]);

    const byBatch = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      sortField: "batch",
      sortDirection: "asc",
    });
    // empty batch sorts before LOT-A / LOT-B
    expect(byBatch.items.map((i) => i.batchNo)).toEqual([
      null,
      "LOT-A",
      "LOT-B",
    ]);
  });

  it("same location code across warehouses sorts by warehouse first", () => {
    const wh1 = warehouses.create({ code: "W1", name: "One" });
    const wh2 = warehouses.create({ code: "W2", name: "Two" });
    const loc1 = locations.create({
      warehouse_id: wh1.id,
      aisle: "X",
      zone: 1,
      level: 1,
      position: 1,
    });
    const loc2 = locations.create({
      warehouse_id: wh2.id,
      aisle: "X",
      zone: 1,
      level: 1,
      position: 1,
    });
    expect(loc1.location_code).toBe(loc2.location_code);
    const p = products.create({
      reference: "R",
      name: "N",
      barcode: "ABC",
    });
    pls.create({
      product_id: p.id,
      location_id: loc2.id,
      quantity: 1,
      batch_no: null,
    });
    pls.create({
      product_id: p.id,
      location_id: loc1.id,
      quantity: 1,
      batch_no: null,
    });
    const k2 = makePlKey(p.id, loc2.id, null);
    const k1 = makePlKey(p.id, loc1.id, null);
    const expanded = service.expandQueue({
      selection: { mode: "explicit", includedKeys: [k2, k1] },
      queueOrder: [k2, k1],
      sortField: "location",
      sortDirection: "asc",
    });
    expect(expanded.items.map((i) => i.warehouseCode)).toEqual(["W1", "W2"]);
  });

  it("Main re-reads latest DB values for sort (not renderer stale names)", () => {
    const wh = warehouses.create({ code: "W", name: "W" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "R1",
      name: "OldName",
      barcode: "B1",
    });
    const p2 = products.create({
      reference: "R2",
      name: "Middle",
      barcode: "B2",
    });
    pls.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 1,
      batch_no: null,
    });
    pls.create({
      product_id: p2.id,
      location_id: loc.id,
      quantity: 1,
      batch_no: null,
    });
    const k1 = makePlKey(p1.id, loc.id, null);
    const k2 = makePlKey(p2.id, loc.id, null);
    products.update(p1.id, { name: "ZedLast" });
    const expanded = service.expandQueue({
      selection: { mode: "explicit", includedKeys: [k1, k2] },
      queueOrder: [k1, k2],
      sortField: "productName",
      sortDirection: "asc",
    });
    expect(expanded.items.map((i) => i.productName)).toEqual([
      "Middle",
      "ZedLast",
    ]);
  });

  it("preview and PDF HTML use the same expanded order (first 20)", async () => {
    const wh = warehouses.create({ code: "W", name: "W" });
    const locs = [10, 2, 1].map((pos) =>
      locations.create({
        warehouse_id: wh.id,
        aisle: "A",
        zone: 1,
        level: 1,
        position: pos,
      }),
    );
    const p = products.create({
      reference: "R",
      name: "N",
      barcode: ean13("805363005003"),
    });
    for (const loc of locs) {
      pls.create({
        product_id: p.id,
        location_id: loc.id,
        quantity: 1,
        batch_no: null,
      });
    }
    const keys = locs.map((l) => makePlKey(p.id, l.id, null));
    const expanded = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      quantities: Object.fromEntries(keys.map((k) => [k, 2])),
      sortField: "location",
      sortDirection: "asc",
    });
    const print = new LabelPrintService(db);
    const config: LabelJobConfig = {
      labelKind: "product_location",
      templateId: LABEL_TEMPLATE_IDS.PRODUCT_LOCATION_STANDARD_V1,
      pageMode: "single_label",
      size: {
        widthMm: 70,
        heightMm: 40,
        orientation: "portrait",
        marginMm: 2,
      },
      a4: DEFAULT_SHEET_LAYOUT,
      selection: { productIds: [p.id] },
      layout: DEFAULT_LABEL_LAYOUT_OPTIONS,
    };
    const preview = await print.previewFromLabels(expanded.labels, config, 0);
    const built = await print.buildPrintHtmlFromLabels(expanded.labels, config);
    expect(preview.labels.slice(0, 20).map((l) => l.locationCode)).toEqual(
      expanded.labels.slice(0, 20).map((l) => l.locationCode),
    );
    expect(built.estimate.pageCount).toBe(expanded.totalLabels);
    expect(built.html).toContain(expanded.labels[0]!.locationCode);
  });

  it("allows 10000 labels and rejects 10001 before expansion", () => {
    const wh = warehouses.create({ code: "W", name: "W" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p = products.create({
      reference: "R",
      name: "N",
      barcode: "X",
    });
    pls.create({
      product_id: p.id,
      location_id: loc.id,
      quantity: 1,
      batch_no: null,
    });
    const key = makePlKey(p.id, loc.id, null);
    // 10 items × 1000 would exceed per-item max; use many keys with qty
    const keys: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const prod = products.create({
        reference: `R${i}`,
        name: `N${i}`,
        barcode: `C${i}`,
      });
      const l = locations.create({
        warehouse_id: wh.id,
        aisle: "A",
        zone: 1,
        level: 2,
        position: i + 1,
      });
      pls.create({
        product_id: prod.id,
        location_id: l.id,
        quantity: 1,
        batch_no: null,
      });
      keys.push(makePlKey(prod.id, l.id, null));
    }
    // 20 × 500 = 10000
    const qtyOk = Object.fromEntries(keys.map((k) => [k, 500]));
    const ok = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      quantities: qtyOk,
      sortField: "location",
    });
    expect(ok.totalLabels).toBe(MAX_TOTAL_LABELS);
    expect(ok.labels.length).toBe(MAX_TOTAL_LABELS);

    const qtyBad = { ...qtyOk, [keys[0]!]: 501 };
    expect(() =>
      service.expandQueue({
        selection: { mode: "explicit", includedKeys: keys },
        queueOrder: keys,
        quantities: qtyBad,
        sortField: "location",
      }),
    ).toThrow(/TOTAL_LABELS_EXCEEDED:actual=10001,max=10000/);

    // single key still works
    expect(
      service.expandQueue({
        selection: { mode: "explicit", includedKeys: [key] },
        quantities: { [key]: 1 },
      }).totalLabels,
    ).toBe(1);
  });

  it("sort does not change total label count", () => {
    const wh = warehouses.create({ code: "W", name: "W" });
    const loc1 = locations.create({
      warehouse_id: wh.id,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
    });
    const loc2 = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p = products.create({
      reference: "R",
      name: "N",
      barcode: "B",
    });
    pls.create({
      product_id: p.id,
      location_id: loc1.id,
      quantity: 1,
      batch_no: "L1",
    });
    pls.create({
      product_id: p.id,
      location_id: loc2.id,
      quantity: 1,
      batch_no: null,
    });
    const keys = [
      makePlKey(p.id, loc1.id, "L1"),
      makePlKey(p.id, loc2.id, null),
    ];
    const q = { [keys[0]!]: 3, [keys[1]!]: 4 };
    const a = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      quantities: q,
      sortField: "added",
    });
    const b = service.expandQueue({
      selection: { mode: "explicit", includedKeys: keys },
      queueOrder: keys,
      quantities: q,
      sortField: "location",
      sortDirection: "desc",
    });
    expect(a.totalLabels).toBe(7);
    expect(b.totalLabels).toBe(7);
  });

  it("records sortField/sortDirection in job remark JSON", () => {
    const job = service.recordJob({
      templateId: "pl_70x40",
      outputMode: "single_label",
      selectionCount: 3,
      labelCount: 10,
      result: "exported",
      remark: JSON.stringify({
        sortField: "location",
        sortDirection: "asc",
      }),
    });
    const parsed = JSON.parse(job.remark!) as {
      sortField: string;
      sortDirection: string;
    };
    expect(parsed.sortField).toBe("location");
    expect(parsed.sortDirection).toBe("asc");
    expect(() =>
      service.recordJob({
        templateId: "x",
        outputMode: "single_label",
        selectionCount: 1,
        labelCount: 1,
        result: "cancelled",
      }),
    ).toThrow(/CANCELLED_NOT_RECORDED/);
  });

  it("A4 page math: 3x8 grid with startOffset", () => {
    const data = new LabelDataService(db);
    const labels = Array.from({ length: 100 }, (_, i) => ({
      type: "product_location" as const,
      productId: 1,
      reference: `R${i}`,
      barcode: null,
      productName: `N${i}`,
      locationId: 1,
      locationCode: `L${i}`,
      warehouseCode: "W",
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      quantity: 1,
      batchNo: null,
    }));
    const base: LabelJobConfig = {
      labelKind: "product_location",
      templateId: LABEL_TEMPLATE_IDS.PRODUCT_LOCATION_STANDARD_V1,
      pageMode: "a4_sheet",
      size: {
        widthMm: 70,
        heightMm: 40,
        orientation: "portrait",
        marginMm: 2,
      },
      a4: {
        ...DEFAULT_SHEET_LAYOUT,
        cols: 3,
        rows: 8,
        startOffset: 0,
      },
      selection: { productIds: [1] },
      layout: DEFAULT_LABEL_LAYOUT_OPTIONS,
    };
    const e0 = data.estimateForLabels(labels, base);
    expect(e0.pageCount).toBe(Math.ceil(100 / 24));
    const e5 = data.estimateForLabels(labels, {
      ...base,
      a4: { ...base.a4!, startOffset: 5 },
    });
    expect(e5.pageCount).toBe(Math.ceil((100 + 5) / 24));
  });

  it("stable sortQueueItems keeps original index on equal keys", () => {
    const items = [
      {
        key: "1",
        reference: "R",
        productName: "N",
        warehouseCode: "W",
        warehouseName: "W",
        locationCode: "A-1",
        batchNo: null,
        addedIndex: 0,
      },
      {
        key: "2",
        reference: "R",
        productName: "N",
        warehouseCode: "W",
        warehouseName: "W",
        locationCode: "A-1",
        batchNo: null,
        addedIndex: 1,
      },
    ];
    const sorted = sortQueueItems(items, "location", "asc");
    expect(sorted.map((i) => i.key)).toEqual(["1", "2"]);
  });
});
