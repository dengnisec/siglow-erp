import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { ValidationError } from "../src/db/validation.js";
import {
  assertMappingNoDuplicateColumns,
  buildInventoryErrorCsv,
  buildInventoryImportTemplateCsv,
  clearInventoryImportSessions,
  expireInventoryImportSessionForTest,
  guessInventoryFieldMapping,
  InventoryImportService,
  inventoryImportSessionCount,
  MAX_QUANTITY_PER_ROW,
  parseInventoryQuantity,
  putInventoryImportSession,
  safeAddQuantity,
} from "../src/services/inventoryImport/index.js";
import type {
  InventoryFieldMapping,
  ParsedInventoryFile,
} from "../src/services/inventoryImport/inventoryImportTypes.js";
import { parseProductCsv } from "../src/services/productImport/parseCsv.js";

const defaultMapping: InventoryFieldMapping = {
  reference: "Reference",
  aisle: "Aisle",
  zone: "Zone",
  level: "Level",
  position: "Position",
  batchNo: "Batch No",
  quantity: "Quantity",
};

async function xlsxBuffer(
  headers: string[],
  rows: Array<Array<string | number>>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Stock");
  sheet.addRow(headers);
  for (const row of rows) sheet.addRow(row);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

function seedBase(db: SqliteDatabase) {
  const warehouses = new WarehouseRepository(db);
  const locations = new LocationRepository(db);
  const products = new ProductRepository(db);
  const wh = warehouses.create({ code: "WH1", name: "Main" });
  const wh2 = warehouses.create({ code: "WH2", name: "Other" });
  const locActive = locations.create({
    warehouse_id: wh.id,
    aisle: "A",
    zone: 1,
    level: 1,
    position: 1,
    status: "active",
  });
  const locInactive = locations.create({
    warehouse_id: wh.id,
    aisle: "A",
    zone: 1,
    level: 1,
    position: 2,
    status: "inactive",
  });
  const locBlocked = locations.create({
    warehouse_id: wh.id,
    aisle: "A",
    zone: 1,
    level: 1,
    position: 3,
    status: "blocked",
  });
  const locOtherWh = locations.create({
    warehouse_id: wh2.id,
    aisle: "C",
    zone: 1,
    level: 1,
    position: 1,
    status: "active",
  });
  const locB = locations.create({
    warehouse_id: wh.id,
    aisle: "B",
    zone: 1,
    level: 1,
    position: 1,
    status: "active",
  });
  const p1 = products.create({ reference: "P1", name: "产品一" });
  const p2 = products.create({ reference: "P2", name: "Prodotto due" });
  return {
    warehouses,
    locations,
    products,
    productLocations: new ProductLocationRepository(db),
    wh,
    wh2,
    locActive,
    locInactive,
    locBlocked,
    locOtherWh,
    locB,
    p1,
    p2,
  };
}

function parsedFromRows(
  rows: Array<{
    rowNumber: number;
    reference: string;
    aisle: string;
    zone: string;
    level: string;
    position: string;
    batch?: string;
    quantity: string;
  }>,
): ParsedInventoryFile {
  return {
    fileName: "t.csv",
    format: "csv",
    headers: [
      "Reference",
      "Aisle",
      "Zone",
      "Level",
      "Position",
      "Batch No",
      "Quantity",
    ],
    suggestedMapping: defaultMapping,
    rows: rows.map((r) => ({
      rowNumber: r.rowNumber,
      cells: {
        Reference: r.reference,
        Aisle: r.aisle,
        Zone: r.zone,
        Level: r.level,
        Position: r.position,
        "Batch No": r.batch ?? "",
        Quantity: r.quantity,
      },
    })),
  };
}

/** Helpers for common seed locations. */
const locA010101 = { aisle: "A", zone: "1", level: "1", position: "1" };
const locA010102 = { aisle: "A", zone: "1", level: "1", position: "2" };
const locA010103 = { aisle: "A", zone: "1", level: "1", position: "3" };
const locB010101 = { aisle: "B", zone: "1", level: "1", position: "1" };
const locC010101 = { aisle: "C", zone: "1", level: "1", position: "1" };
const locUnknown = { aisle: "Z", zone: "99", level: "99", position: "99" };

describe("inventory import quantity + mapping", () => {
  it("parses positive integers and rejects invalid quantities", () => {
    expect(parseInventoryQuantity("12")).toEqual({ ok: true, value: 12 });
    expect(parseInventoryQuantity("+3")).toEqual({ ok: true, value: 3 });
    expect(parseInventoryQuantity("0").ok).toBe(false);
    expect(parseInventoryQuantity("-1").ok).toBe(false);
    expect(parseInventoryQuantity("1.5").ok).toBe(false);
    expect(parseInventoryQuantity("1e3").ok).toBe(false);
    expect(parseInventoryQuantity("NaN").ok).toBe(false);
    expect(parseInventoryQuantity("abc").ok).toBe(false);
    expect(parseInventoryQuantity(String(MAX_QUANTITY_PER_ROW + 1)).ok).toBe(
      false,
    );
  });

  it("guesses EN/ZH/IT aliases", () => {
    expect(
      guessInventoryFieldMapping([
        "SKU",
        "Aisle",
        "Zone",
        "Level",
        "Position",
        "Batch",
        "Qty",
      ]),
    ).toMatchObject({
      reference: "SKU",
      aisle: "Aisle",
      zone: "Zone",
      level: "Level",
      position: "Position",
      batchNo: "Batch",
      quantity: "Qty",
    });
    expect(
      guessInventoryFieldMapping([
        "货号",
        "通道",
        "区域",
        "层级",
        "位置",
        "批次",
        "数量",
      ]),
    ).toMatchObject({
      reference: "货号",
      aisle: "通道",
      zone: "区域",
      level: "层级",
      position: "位置",
      batchNo: "批次",
      quantity: "数量",
    });
    expect(
      guessInventoryFieldMapping([
        "Codice articolo",
        "Corsia",
        "Zona",
        "Livello",
        "Posizione",
        "Lotto",
        "Quantità",
      ]),
    ).toMatchObject({
      reference: "Codice articolo",
      aisle: "Corsia",
      zone: "Zona",
      level: "Livello",
      position: "Posizione",
      batchNo: "Lotto",
      quantity: "Quantità",
    });
  });

  it("rejects duplicate column mapping", () => {
    expect(() =>
      assertMappingNoDuplicateColumns({
        reference: "A",
        aisle: "A",
        zone: "B",
        level: "C",
        position: "D",
        batchNo: null,
        quantity: "E",
      }),
    ).toThrow(ValidationError);
  });

  it("detects overflow on safeAddQuantity", () => {
    expect(safeAddQuantity(MAX_QUANTITY_PER_ROW, 1)).toBeNull();
    expect(safeAddQuantity(10, 5)).toBe(15);
  });

  it("builds template and error CSV with BOM and formula guard", () => {
    const template = buildInventoryImportTemplateCsv();
    expect(template.startsWith("\uFEFF")).toBe(true);
    expect(template).toContain(
      "Reference,Aisle,Zone,Level,Position,Quantity",
    );
    const csv = buildInventoryErrorCsv(
      [
        {
          rowNumber: 2,
          reference: "=CMD",
          warehouseCode: "WH1",
          locationCode: "A-01-01-01",
          batchNo: null,
          quantity: 1,
          errors: [{ code: "UNKNOWN_PRODUCT" }],
        },
      ],
      {
        row: "Row",
        reference: "Reference",
        warehouse: "Warehouse",
        locationCode: "Location",
        batchNo: "Batch",
        quantity: "Qty",
        errorCode: "Code",
        errorMessage: "Msg",
      },
      (code) => code,
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=CMD");
  });
});

describe("inventory import parse formats", () => {
  it("parses CSV comma, semicolon, BOM, Chinese and Italian accents", () => {
    const comma = parseProductCsv(
      "Reference,Aisle,Zone,Level,Position,Batch No,Quantity\nP1,A,1,1,1,,5\n",
    );
    expect(comma.rows).toHaveLength(1);

    const semi = parseProductCsv(
      "\uFEFFCodice;Corsia;Zona;Livello;Posizione;Lotto;Quantità\nP1;A;1;1;1;;5\n",
    );
    expect(semi.headers[0]).toBe("Codice");
    expect(semi.rows[0]?.cells.Quantità).toBe("5");

    const zh = parseProductCsv(
      "货号,通道,区域,层级,位置,批次,数量\n中文SKU,A,1,1,1,,1\n",
    );
    expect(zh.rows[0]?.cells.货号).toBe("中文SKU");
  });

  it("parses xlsx with numeric quantity", async () => {
    const buf = await xlsxBuffer(
      ["Reference", "Aisle", "Zone", "Level", "Position", "Batch No", "Quantity"],
      [["P1", "A", 1, 1, 1, "", 42]],
    );
    const tmp = path.join(os.tmpdir(), `inv-import-${Date.now()}.xlsx`);
    fs.writeFileSync(tmp, buf);
    try {
      clearInventoryImportSessions();
      const db = openMemoryDatabase();
      seedBase(db);
      const svc = new InventoryImportService(db);
      const parsed = await svc.parseFilePath(tmp);
      expect(parsed.rowCount).toBe(1);
      expect(parsed.suggestedMapping.quantity).toBe("Quantity");
      expect(parsed.suggestedMapping.aisle).toBe("Aisle");
      expect(parsed.suggestedMapping.zone).toBe("Zone");
      expect(parsed.suggestedMapping.level).toBe("Level");
      expect(parsed.suggestedMapping.position).toBe("Position");
    } finally {
      fs.unlinkSync(tmp);
    }
  });
});

describe("inventory import preview + commit", () => {
  let db: SqliteDatabase;
  let svc: InventoryImportService;
  let seed: ReturnType<typeof seedBase>;

  beforeEach(() => {
    clearInventoryImportSessions();
    db = openMemoryDatabase();
    seed = seedBase(db);
    svc = new InventoryImportService(db);
  });

  afterEach(() => {
    clearInventoryImportSessions();
  });

  it("validates products, warehouses, locations, status, quantity, duplicates", () => {
    const importId = "imp-1";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "5",
        },
        {
          rowNumber: 3,
          reference: "MISSING",
          ...locA010101,
          quantity: "1",
        },
        {
          rowNumber: 4,
          reference: "P1",
          ...locUnknown,
          quantity: "1",
        },
        {
          rowNumber: 5,
          reference: "P1",
          ...locC010101,
          quantity: "1",
        },
        {
          rowNumber: 6,
          reference: "P1",
          ...locA010102,
          quantity: "1",
        },
        {
          rowNumber: 7,
          reference: "P1",
          ...locA010103,
          quantity: "1",
        },
        {
          rowNumber: 8,
          reference: "P1",
          ...locA010101,
          quantity: "0",
        },
        {
          rowNumber: 9,
          reference: "P1",
          ...locA010101,
          quantity: "-3",
        },
        {
          rowNumber: 10,
          reference: "P1",
          ...locA010101,
          quantity: "1.5",
        },
        {
          rowNumber: 11,
          reference: "P1",
          ...locA010101,
          batch: "LOT-A",
          quantity: "2",
        },
        {
          rowNumber: 12,
          reference: "P1",
          ...locA010101,
          batch: "LOT-A",
          quantity: "3",
        },
        {
          rowNumber: 13,
          reference: "P2",
          ...locB010101,
          quantity: "4",
        },
      ]),
    );

    const preview = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "WH1",
      1,
      100,
    );
    expect(preview.warehouseCode).toBe("WH1");
    expect(preview.summary.error).toBeGreaterThan(0);
    const codes = preview.rows.flatMap((r) => r.errors.map((e) => e.code));
    expect(codes).toContain("UNKNOWN_PRODUCT");
    expect(codes).toContain("UNKNOWN_LOCATION");
    expect(codes).toContain("LOCATION_WAREHOUSE_MISMATCH");
    expect(codes).toContain("LOCATION_NOT_ACTIVE");
    expect(codes).toContain("INVALID_QUANTITY");
    expect(codes).toContain("DUPLICATE_FILE_ROW");
    expect(preview.canCommit).toBe(false);

    const badWh = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "NOPE",
      1,
      100,
    );
    expect(
      badWh.rows.flatMap((r) => r.errors.map((e) => e.code)),
    ).toContain("UNKNOWN_WAREHOUSE");
  });

  it("first_init succeeds on empty stock and rejects when any relation exists", () => {
    const importId = "first-ok";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "10",
        },
      ]),
    );
    const preview = svc.preview(importId, defaultMapping, "first_init", "WH1");
    expect(preview.canCommit).toBe(true);
    expect(preview.summary.create).toBe(1);
    expect(preview.warehouseCode).toBe("WH1");
    const result = svc.commit(importId);
    expect(result.created).toBe(1);
    expect(
      seed.productLocations.findByProductLocationBatch(
        seed.p1.id,
        seed.locActive.id,
        null,
      )?.quantity,
    ).toBe(10);

    const importId2 = "first-fail";
    putInventoryImportSession(
      importId2,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P2",
          ...locB010101,
          quantity: "1",
        },
      ]),
    );
    const preview2 = svc.preview(
      importId2,
      defaultMapping,
      "first_init",
      "WH1",
    );
    expect(preview2.canCommit).toBe(false);
    expect(
      preview2.rows.some((r) =>
        r.errors.some((e) => e.code === "FIRST_INIT_NOT_EMPTY"),
      ),
    ).toBe(true);
    expect(() => svc.commit(importId2)).toThrow(ValidationError);
  });

  it("first_init rejects zero-quantity existing relations", () => {
    seed.productLocations.create({
      product_id: seed.p1.id,
      location_id: seed.locActive.id,
      quantity: 0,
    });
    const importId = "first-zero";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P2",
          ...locB010101,
          quantity: "1",
        },
      ]),
    );
    const preview = svc.preview(importId, defaultMapping, "first_init", "WH1");
    expect(preview.canCommit).toBe(false);
  });

  it("increment creates and accumulates; empty batch normalizes to null", () => {
    const importId = "inc-1";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          batch: "  ",
          quantity: "5",
        },
      ]),
    );
    svc.preview(importId, defaultMapping, "increment", "WH1");
    svc.commit(importId);
    const row = seed.productLocations.findByProductLocationBatch(
      seed.p1.id,
      seed.locActive.id,
      null,
    );
    expect(row?.quantity).toBe(5);
    expect(row?.batch_no).toBeNull();

    const importId2 = "inc-2";
    putInventoryImportSession(
      importId2,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "7",
        },
        {
          rowNumber: 3,
          reference: "P1",
          ...locA010101,
          batch: "LOT-1",
          quantity: "2",
        },
      ]),
    );
    const preview = svc.preview(importId2, defaultMapping, "increment", "WH1");
    expect(preview.summary.increment).toBe(1);
    expect(preview.summary.create).toBe(1);
    svc.commit(importId2);
    expect(
      seed.productLocations.findByProductLocationBatch(
        seed.p1.id,
        seed.locActive.id,
        null,
      )?.quantity,
    ).toBe(12);
    expect(
      seed.productLocations.findByProductLocationBatch(
        seed.p1.id,
        seed.locActive.id,
        "LOT-1",
      )?.quantity,
    ).toBe(2);
  });

  it("replace sets quantity, marks unchanged, and guards concurrency", () => {
    const existing = seed.productLocations.create({
      product_id: seed.p1.id,
      location_id: seed.locActive.id,
      quantity: 10,
      batch_no: "L1",
    });
    const importId = "rep-1";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          batch: "L1",
          quantity: "10",
        },
        {
          rowNumber: 3,
          reference: "P2",
          ...locB010101,
          quantity: "3",
        },
      ]),
    );
    const preview = svc.preview(importId, defaultMapping, "replace", "WH1");
    expect(preview.summary.unchanged).toBe(1);
    expect(preview.summary.create).toBe(1);

    // Change quantity after preview → replace commit must fail and roll back.
    const importId2 = "rep-2";
    putInventoryImportSession(
      importId2,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          batch: "L1",
          quantity: "99",
        },
      ]),
    );
    svc.preview(importId2, defaultMapping, "replace", "WH1");
    seed.productLocations.setQuantity(existing.id, 11);
    expect(() => svc.commit(importId2)).toThrow(/CONCURRENT_QUANTITY_CHANGED/);
    expect(
      seed.productLocations.findById(existing.id)?.quantity,
    ).toBe(11);
  });

  it("rolls back entire batch when any commit row fails", () => {
    const importId = "tx-1";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "5",
        },
        {
          rowNumber: 3,
          reference: "P2",
          ...locB010101,
          quantity: "6",
        },
      ]),
    );
    svc.preview(importId, defaultMapping, "increment", "WH1");

    // Force second location blocked after preview.
    seed.locations.update(seed.locB.id, { status: "blocked" });
    expect(() => svc.commit(importId)).toThrow();
    expect(seed.productLocations.listByProduct(seed.p1.id)).toHaveLength(0);
    expect(seed.productLocations.listByProduct(seed.p2.id)).toHaveLength(0);
  });

  it("rejects overflow on increment", () => {
    seed.productLocations.create({
      product_id: seed.p1.id,
      location_id: seed.locActive.id,
      quantity: MAX_QUANTITY_PER_ROW - 1,
    });
    const importId = "ovf";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "2",
        },
      ]),
    );
    const preview = svc.preview(importId, defaultMapping, "increment", "WH1");
    expect(
      preview.rows[0]?.errors.some((e) => e.code === "QUANTITY_OVERFLOW"),
    ).toBe(true);
  });

  it("session: invalid, expired, committed, cancelled, max prune", () => {
    expect(() =>
      svc.preview("missing", defaultMapping, "increment", "WH1"),
    ).toThrow(/NO_SESSION/);

    const id = "sess-1";
    putInventoryImportSession(
      id,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "1",
        },
      ]),
    );
    expireInventoryImportSessionForTest(id);
    expect(() =>
      svc.preview(id, defaultMapping, "increment", "WH1"),
    ).toThrow(/NO_SESSION/);

    const id2 = "sess-2";
    putInventoryImportSession(
      id2,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "1",
        },
      ]),
    );
    svc.preview(id2, defaultMapping, "increment", "WH1");
    svc.commit(id2);
    expect(() => svc.commit(id2)).toThrow(/SESSION_ALREADY_COMMITTED/);

    const id3 = "sess-3";
    putInventoryImportSession(
      id3,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P2",
          ...locB010101,
          quantity: "1",
        },
      ]),
    );
    svc.cancel(id3);
    expect(() =>
      svc.preview(id3, defaultMapping, "increment", "WH1"),
    ).toThrow(/SESSION_CANCELLED/);

    clearInventoryImportSessions();
    for (let i = 0; i < 10; i += 1) {
      putInventoryImportSession(
        `bulk-${i}`,
        parsedFromRows([
          {
            rowNumber: 2,
            reference: "P1",
            ...locA010101,
            quantity: "1",
          },
        ]),
      );
    }
    expect(inventoryImportSessionCount()).toBeLessThanOrEqual(8);
  });

  it("commits 2_000 rows in one transaction without N+1 failure", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      rowNumber: i + 2,
      reference: i % 2 === 0 ? "P1" : "P2",
      ...(i % 2 === 0 ? locA010101 : locB010101),
      batch: `B${i}`,
      quantity: "1",
    }));
    const importId = "perf-2k";
    putInventoryImportSession(importId, parsedFromRows(rows));
    const preview = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "WH1",
      1,
      50,
    );
    expect(preview.summary.create).toBe(2000);
    expect(preview.totalRows).toBe(2000);
    expect(preview.filteredTotal).toBe(2000);
    expect(preview.pageCount).toBe(40);
    expect(preview.rows).toHaveLength(50);
    expect(preview.warehouseCode).toBe("WH1");
    const started = Date.now();
    const result = svc.commit(importId);
    expect(result.created).toBe(2000);
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("applies statusFilter on full preview then paginates", () => {
    const importId = "filter-full";
    putInventoryImportSession(
      importId,
      parsedFromRows([
        {
          rowNumber: 2,
          reference: "P1",
          ...locA010101,
          quantity: "1",
        },
        {
          rowNumber: 3,
          reference: "MISSING",
          ...locA010101,
          quantity: "1",
        },
        {
          rowNumber: 4,
          reference: "ALSO_MISSING",
          ...locA010101,
          quantity: "1",
        },
      ]),
    );
    const page1 = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "WH1",
      1,
      1,
      "error",
    );
    expect(page1.filteredTotal).toBe(2);
    expect(page1.pageCount).toBe(2);
    expect(page1.rows).toHaveLength(1);
    expect(page1.rows[0]?.status).toBe("error");
    expect(page1.warehouseCode).toBe("WH1");
    const page2 = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "WH1",
      2,
      1,
      "error",
    );
    expect(page2.rows[0]?.status).toBe("error");
    expect(page2.rows[0]?.rowNumber).not.toBe(page1.rows[0]?.rowNumber);
  });

  it("20_000 row preview and commit with pagination (no full renderer payload)", () => {
    const ROW_COUNT = 20_000;
    const rows = Array.from({ length: ROW_COUNT }, (_, i) => ({
      rowNumber: i + 2,
      reference: i % 2 === 0 ? "P1" : "P2",
      ...(i % 2 === 0 ? locA010101 : locB010101),
      batch: `B${i}`,
      quantity: "1",
    }));
    const importId = "perf-20k";
    const memBefore = process.memoryUsage().heapUsed;
    putInventoryImportSession(importId, parsedFromRows(rows));
    const previewStarted = Date.now();
    const preview = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "WH1",
      1,
      100,
      "all",
    );
    const previewMs = Date.now() - previewStarted;
    expect(preview.totalRows).toBe(ROW_COUNT);
    expect(preview.filteredTotal).toBe(ROW_COUNT);
    expect(preview.rows).toHaveLength(100);
    expect(preview.pageCount).toBe(200);
    expect(preview.summary.create).toBe(ROW_COUNT);
    expect(preview.warehouseCode).toBe("WH1");
    // Renderer only receives one page.
    expect(preview.rows.length).toBeLessThanOrEqual(100);

    const commitStarted = Date.now();
    const result = svc.commit(importId);
    const commitMs = Date.now() - commitStarted;
    expect(result.created).toBe(ROW_COUNT);
    const memAfter = process.memoryUsage().heapUsed;
    // Soft bound: keep under ~1.5 GiB growth for this fixture.
    expect(memAfter - memBefore).toBeLessThan(1.5 * 1024 * 1024 * 1024);
    expect(previewMs).toBeLessThan(120_000);
    expect(commitMs).toBeLessThan(180_000);
    console.info(
      `[perf] 20k previewMs=${previewMs} commitMs=${commitMs} heapDeltaMB=${(
        (memAfter - memBefore) /
        (1024 * 1024)
      ).toFixed(1)} rendererRows=${preview.rows.length} pageCount=${preview.pageCount}`,
    );
  }, 300_000);

  it("50_000 row parse-structure preview pressure (session filter + page)", () => {
    const ROW_COUNT = 50_000;
    const rows = Array.from({ length: ROW_COUNT }, (_, i) => ({
      rowNumber: i + 2,
      reference: i % 2 === 0 ? "P1" : "P2",
      ...(i % 2 === 0 ? locA010101 : locB010101),
      batch: `X${i}`,
      quantity: i % 997 === 0 ? "0" : "1", // inject some errors
    }));
    const importId = "perf-50k";
    const memBefore = process.memoryUsage().heapUsed;
    const buildStarted = Date.now();
    putInventoryImportSession(importId, parsedFromRows(rows));
    const buildMs = Date.now() - buildStarted;
    const previewStarted = Date.now();
    const previewAll = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "WH1",
      1,
      100,
      "all",
    );
    const previewMs = Date.now() - previewStarted;
    expect(previewAll.totalRows).toBe(ROW_COUNT);
    expect(previewAll.rows).toHaveLength(100);
    expect(previewAll.warehouseCode).toBe("WH1");
    const errorPage = svc.preview(
      importId,
      defaultMapping,
      "increment",
      "WH1",
      1,
      100,
      "error",
    );
    expect(errorPage.filteredTotal).toBe(previewAll.summary.error);
    expect(errorPage.rows.every((r) => r.status === "error")).toBe(true);
    expect(errorPage.rows.length).toBeLessThanOrEqual(100);
    const memAfter = process.memoryUsage().heapUsed;
    expect(previewMs).toBeLessThan(180_000);
    console.info(
      `[perf] 50k buildMs=${buildMs} previewMs=${previewMs} errors=${previewAll.summary.error} heapDeltaMB=${(
        (memAfter - memBefore) /
        (1024 * 1024)
      ).toFixed(1)} rendererRows=${previewAll.rows.length} filteredErrorTotal=${errorPage.filteredTotal}`,
    );
  }, 300_000);
});

describe("inventory changed broadcast", () => {
  it("emits once on success path helper; listeners can unsubscribe", async () => {
    const {
      emitInventoryChanged,
      resetInventoryRevisionForTest,
      subscribeInventoryChangedForTest,
      getInventoryRevision,
    } = await import(
      "../electron/ipc/inventoryChangedBroadcast.js"
    );
    resetInventoryRevisionForTest();
    const events: number[] = [];
    const unsub = subscribeInventoryChangedForTest((p) => {
      events.push(p.revision);
    });
    emitInventoryChanged();
    emitInventoryChanged();
    expect(events).toEqual([1, 2]);
    expect(getInventoryRevision()).toBe(2);
    unsub();
    emitInventoryChanged();
    expect(events).toEqual([1, 2]);
    expect(getInventoryRevision()).toBe(3);
  });
});
