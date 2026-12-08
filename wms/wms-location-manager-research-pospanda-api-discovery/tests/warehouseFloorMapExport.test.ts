import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  NotFoundError,
  openMemoryDatabase,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import {
  WarehouseFloorMapService,
  WarehouseMapExportService,
} from "../src/services/warehouseFloorMap/index.js";

describe("WarehouseMapExportService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let floorMap: WarehouseFloorMapService;
  let exportService: WarehouseMapExportService;
  let tmpDir: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    floorMap = new WarehouseFloorMapService(db);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-export-test-"));
    exportService = new WarehouseMapExportService(db, tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exports a published layout to SVG with correct dimensions", () => {
    const wh = warehouses.create({ code: "EX1", name: "Export" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const layout = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const result = exportService.exportLayoutPng(wh.id);
    expect(result.width).toBe(layout.canvasWidth);
    expect(result.height).toBe(layout.canvasHeight);
    expect(result.svg).toContain("<svg");
    expect(result.svg).toContain("</svg>");
  });

  it("throws NotFoundError when no published layout exists", () => {
    const wh = warehouses.create({ code: "EX2", name: "NoLayout" });
    expect(() => exportService.exportLayoutPng(wh.id)).toThrow(NotFoundError);
  });

  it("does not mutate the database during export", () => {
    const wh = warehouses.create({ code: "EX3", name: "ReadOnly" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const layout = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const before = db
      .prepare(`SELECT * FROM warehouse_map_layouts WHERE id = ?`)
      .get(layout.id);
    const blocksBefore = db
      .prepare(`SELECT COUNT(*) AS cnt FROM warehouse_map_blocks WHERE layout_id = ?`)
      .get(layout.id);

    exportService.exportLayoutPng(wh.id);
    exportService.exportLayoutSvg(wh.id, { includeBackground: false });

    const after = db.prepare(`SELECT * FROM warehouse_map_layouts WHERE id = ?`).get(layout.id);
    const blocksAfter = db
      .prepare(`SELECT COUNT(*) AS cnt FROM warehouse_map_blocks WHERE layout_id = ?`)
      .get(layout.id);
    expect(after).toEqual(before);
    expect(blocksAfter).toEqual(blocksBefore);
  });

  it("includes rack labels in the SVG output", () => {
    const wh = warehouses.create({ code: "EX4", name: "Labels" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const layout = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));
    const rack = layout.blocks[0]!;

    const result = exportService.exportLayoutSvg(wh.id);
    expect(result.svg).toContain(rack.blockCode ?? "");
  });
});
