import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InboundService } from "../src/services/inbound/InboundService.js";
import { InboundImportService } from "../src/services/inboundImport/InboundImportService.js";
import { ProductLocationRepository } from "../src/db/repositories/ProductLocationRepository.js";

describe("InboundImportService", () => {
  let db: SqliteDatabase;
  let inbound: InboundService;
  let importer: InboundImportService;
  let whId: number;
  let locCode: string;
  let csvPath: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    inbound = new InboundService(db);
    importer = new InboundImportService(db);
    const wh = new WarehouseRepository(db).create({ code: "WH1", name: "Main" });
    whId = wh.id;
    const loc = new LocationRepository(db).create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    locCode = loc.location_code;
    db.prepare(`UPDATE locations SET location_role = 'receiving' WHERE id = ?`).run(
      loc.id,
    );
    new ProductRepository(db).create({
      reference: "SKU-1",
      name: "Lamp",
      barcode: "8001111222233",
    });
    csvPath = path.join(os.tmpdir(), `inbound-import-${Date.now()}.csv`);
  });

  function writeCsv(body: string) {
    fs.writeFileSync(csvPath, `\uFEFF${body}`, "utf8");
  }

  it("imports lines into draft order without writing stock", () => {
    const order = inbound.createOrder({});
    writeCsv(
      `reference,barcode,location_code,qty,batch_no,remark\nSKU-1,,${locCode},5,,note\n`,
    );
    const parsed = importer.parseFile(csvPath);
    const preview = importer.preview({
      importId: parsed.importId,
      orderId: order.id,
      warehouseId: whId,
    });
    expect(preview.canCommit).toBe(true);
    expect(preview.okCount).toBe(1);

    const commit = importer.commit({
      importId: parsed.importId,
      orderId: order.id,
      warehouseId: whId,
    });
    expect(commit.linesApplied).toBe(1);
    expect(commit.quantityApplied).toBe(5);

    const detail = inbound.getDetail(order.id)!;
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]?.received_qty).toBe(5);
    expect(detail.order.status).toBe("receiving");

    const stock = new ProductLocationRepository(db).listByLocation(
      detail.items[0]!.location_id,
    );
    expect(stock).toHaveLength(0);
  });

  it("rejects storage location in preview", () => {
    const storage = new LocationRepository(db).create({
      warehouse_id: whId,
      aisle: "S",
      zone: 1,
      level: 1,
      position: 9,
    });
    const order = inbound.createOrder({});
    writeCsv(
      `reference,location_code,qty\nSKU-1,${storage.location_code},1\n`,
    );
    const parsed = importer.parseFile(csvPath);
    const preview = importer.preview({
      importId: parsed.importId,
      orderId: order.id,
      warehouseId: whId,
    });
    expect(preview.canCommit).toBe(false);
    expect(preview.rows[0]?.errors).toContain("LOCATION_NOT_STAGING");
  });

  it("creates unknown SKU on commit and defaults missing location to receiving", () => {
    const order = inbound.createOrder({});
    writeCsv(`reference,qty\n901094,7\n`);
    const parsed = importer.parseFile(csvPath);
    const preview = importer.preview({
      importId: parsed.importId,
      orderId: order.id,
      warehouseId: whId,
    });
    expect(preview.canCommit).toBe(true);
    expect(preview.rows[0]?.createProduct).toBe(true);
    expect(preview.rows[0]?.warnings).toContain("NEW_PRODUCT");
    expect(preview.rows[0]?.errors).toHaveLength(0);

    importer.commit({
      importId: parsed.importId,
      orderId: order.id,
      warehouseId: whId,
    });
    const created = new ProductRepository(db).findByReference("901094");
    expect(created).toBeTruthy();
    const detail = inbound.getDetail(order.id)!;
    expect(detail.items[0]?.product_id).toBe(created!.id);
    expect(detail.items[0]?.received_qty).toBe(7);
  });

  it("defaults unknown receiving code to warehouse staging location", () => {
    const order = inbound.createOrder({});
    writeCsv(`reference,location_code,qty\nSKU-1,RCV-01-01-99,2\n`);
    const parsed = importer.parseFile(csvPath);
    const preview = importer.preview({
      importId: parsed.importId,
      orderId: order.id,
      warehouseId: whId,
    });
    expect(preview.canCommit).toBe(true);
    expect(preview.rows[0]?.warnings).toContain("LOCATION_DEFAULTED");
    expect(preview.rows[0]?.locationId).toBeTruthy();
    expect(preview.rows[0]?.errors).not.toContain("UNKNOWN_LOCATION");
  });

  it("matches by barcode", () => {
    const order = inbound.createOrder({});
    writeCsv(
      `barcode,location_code,qty\n8001111222233,${locCode},2\n`,
    );
    const parsed = importer.parseFile(csvPath);
    const preview = importer.preview({
      importId: parsed.importId,
      orderId: order.id,
      warehouseId: whId,
    });
    expect(preview.canCommit).toBe(true);
    expect(preview.rows[0]?.productId).toBeTruthy();
  });
});
