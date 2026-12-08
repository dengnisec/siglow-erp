/**
 * Stage 20.5 — real XLSX export tests (exceljs OOXML).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import {
  CycleCountExportService,
  CycleCountService,
  escapeExcelText,
} from "../src/services/cycleCount/index.js";

describe("Stage 20.5 Cycle Count XLSX export", () => {
  let db: SqliteDatabase;
  let warehouseId: number;
  let productId: number;
  let locationId: number;
  let cc: CycleCountService;
  let exporter: CycleCountExportService;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouseId = new WarehouseRepository(db).create({
      code: "WH-XLSX",
      name: "导出仓库 / Magazzino export",
    }).id;
    productId = new ProductRepository(db).create({
      reference: "SKU-X1",
      name: "产品甲 / Prodotto A",
      barcode: "BX1",
    }).id;
    locationId = new LocationRepository(db).create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    new ProductLocationRepository(db).create({
      product_id: productId,
      location_id: locationId,
      quantity: 50,
      batch_no: null,
    });
    cc = new CycleCountService(db);
    exporter = new CycleCountExportService(db);

    const policy = cc.policies.save({
      warehouseId,
      name: "XLSX Policy",
      recountRules: {
        absolute_qty_threshold: 9999,
        percent_threshold: 100,
        high_value_any_diff: false,
        abc_a_any_diff: false,
      },
    });
    // Inject formula-like remark via plan publish path
    cc.policies.save({ id: policy.id, name: "=CMD|evil()" });
  });

  it("escapeExcelText blocks formula injection prefixes", () => {
    expect(escapeExcelText("=1+1")).toBe("'=1+1");
    expect(escapeExcelText("+cmd")).toBe("'+cmd");
    expect(escapeExcelText("-2")).toBe("'-2");
    expect(escapeExcelText("@sum")).toBe("'@sum");
    expect(escapeExcelText("正常文本")).toBe("正常文本");
  });

  it("builds real OOXML xlsx with expected sheets and numeric cells", async () => {
    const { plan, tasks } = cc.plans.publish({
      warehouseId,
      riskThreshold: 0,
      clientEventId: "xlsx-pub-1",
      createdBy: "op-xlsx",
      isBlind: true,
    });
    const taskId = tasks[0]!.id;
    const started = cc.tasks.start({ taskId, operatorId: "op-1" });
    const itemId = started.items[0]!.id as number;
    cc.tasks.countSubmit({
      taskId,
      taskItemId: itemId,
      countedQuantity: 45,
      operatorId: "op-1",
      role: "supervisor",
    });
    cc.tasks.completeTask({ taskId, operatorId: "op-1" });
    cc.approvals.approve({
      taskId,
      taskItemId: itemId,
      approverId: "sup",
      reason: "+bonus",
    });
    cc.approvals.adjust({
      taskId,
      operatorId: "sup",
      clientEventId: "xlsx-adj",
    });

    const built = await exporter.buildXlsx({
      warehouseId,
      planId: plan.id,
      operatorId: "sup",
      locale: "zh-CN",
    });

    expect(built.format).toBe("xlsx");
    expect(built.fileExtension).toBe("xlsx");
    expect(built.mimeType).toContain("spreadsheetml");
    // ZIP/OOXML signature PK
    expect(built.buffer[0]).toBe(0x50);
    expect(built.buffer[1]).toBe(0x4b);

    const expectedSheets = [
      "meta",
      "plans",
      "tasks",
      "first_count",
      "recount",
      "variance",
      "approvals",
      "adjustments",
      "accuracy",
      "exceptions",
    ];
    expect(built.sheetNames).toEqual(expectedSheets);

    const tmp = path.join(
      os.tmpdir(),
      `cycle-count-xlsx-${Date.now()}.xlsx`,
    );
    fs.writeFileSync(tmp, built.buffer);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(tmp);
    expect(wb.worksheets.map((s) => s.name)).toEqual(expectedSheets);

    const plans = wb.getWorksheet("plans")!;
    const plannedCell = plans.getRow(2).getCell(4); // planned_item_count
    expect(typeof plannedCell.value).toBe("number");

    const first = wb.getWorksheet("first_count")!;
    // snapshot / first_counted should be numbers when present
    const snap = first.getRow(2).getCell(7).value;
    const counted = first.getRow(2).getCell(8).value;
    expect(typeof snap).toBe("number");
    expect(typeof counted).toBe("number");

    const approvals = wb.getWorksheet("approvals")!;
    const reason = String(approvals.getRow(2).getCell(7).value ?? "");
    expect(reason.startsWith("'") || reason.startsWith("'+")).toBe(true);

    // bilingual meta warehouse name preserved
    const meta = wb.getWorksheet("meta")!;
    let warehouseName = "";
    meta.eachRow((row) => {
      if (String(row.getCell(1).value) === "warehouse_name") {
        warehouseName = String(row.getCell(2).value ?? "");
      }
    });
    expect(warehouseName).toContain("导出仓库");

    // it-IT locale meta
    const it = await exporter.buildXlsx({
      warehouseId,
      planId: plan.id,
      locale: "it-IT",
    });
    const wbIt = new ExcelJS.Workbook();
    await wbIt.xlsx.load(it.buffer as unknown as ExcelJS.Buffer);
    let localeVal = "";
    wbIt.getWorksheet("meta")!.eachRow((row) => {
      if (String(row.getCell(1).value) === "locale") {
        localeVal = String(row.getCell(2).value ?? "");
      }
    });
    expect(localeVal).toBe("it-IT");
    fs.unlinkSync(tmp);
  });

  it("csv export remains separate and does not claim xlsx", () => {
    cc.plans.publish({
      warehouseId,
      riskThreshold: 0,
      clientEventId: "csv-pub",
    });
    const csv = exporter.buildCsv({ warehouseId, operatorId: "op" });
    expect(csv.format).toBe("csv");
    expect(csv.fileExtension).toBe("csv");
    expect(csv.mimeType).toContain("csv");
    expect(csv.buffer.toString("utf8").startsWith("\uFEFF")).toBe(true);
  });

  it("large-ish xlsx export completes for many plan items", async () => {
    // Add more locations/products for volume
    const locs = new LocationRepository(db);
    const products = new ProductRepository(db);
    const pls = new ProductLocationRepository(db);
    for (let i = 2; i <= 50; i++) {
      const p = products.create({
        reference: `SKU-X${i}`,
        name: `P${i}`,
        barcode: `BX${i}`,
      }).id;
      const loc = locs.create({
        warehouse_id: warehouseId,
        aisle: "B",
        zone: 1,
        level: 1,
        position: i,
        status: "active",
      }).id;
      pls.create({
        product_id: p,
        location_id: loc,
        quantity: i,
        batch_no: null,
      });
    }
    cc.plans.publish({
      warehouseId,
      riskThreshold: 0,
      clientEventId: "xlsx-big",
      limit: 50,
    });
    const built = await exporter.buildXlsx({ warehouseId });
    expect(built.buffer.length).toBeGreaterThan(1000);
    expect(built.rowCounts.plans).toBeGreaterThanOrEqual(1);
    expect(built.rowCounts.tasks).toBeGreaterThanOrEqual(1);
  });
});
