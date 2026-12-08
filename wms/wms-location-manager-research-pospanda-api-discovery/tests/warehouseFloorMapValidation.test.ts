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
  LayoutValidationService,
  WarehouseFloorMapService,
  WarehouseMapBackgroundService,
} from "../src/services/warehouseFloorMap/index.js";

describe("LayoutValidationService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let floorMap: WarehouseFloorMapService;
  let backgrounds: WarehouseMapBackgroundService;
  let validation: LayoutValidationService;
  let tmpDir: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    floorMap = new WarehouseFloorMapService(db);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-validate-test-"));
    backgrounds = new WarehouseMapBackgroundService(db, tmpDir);
    validation = new LayoutValidationService(db, tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("throws NotFoundError for an unknown layout id", () => {
    expect(() => validation.validateLayoutForPublish(99999)).toThrow(NotFoundError);
  });

  it("reports EMPTY_LAYOUT warning for a layout with zero blocks", () => {
    const wh = warehouses.create({ code: "V1", name: "Empty" });
    const ts = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO warehouse_map_layouts (
           warehouse_id, name, version, canvas_width, canvas_height,
           background_type, background_image_path, orientation, is_active,
           created_at, updated_at
         ) VALUES (?, 'Empty', 1, 100, 100, 'none', NULL, 'horizontal', 0, ?, ?)`,
      )
      .run(wh.id, ts, ts);
    const issues = validation.validateLayoutForPublish(Number(result.lastInsertRowid));
    expect(issues.some((i) => i.code === "EMPTY_LAYOUT" && i.severity === "WARNING")).toBe(true);
  });

  it("passes cleanly for a freshly generated layout with full location coverage", () => {
    const wh = warehouses.create({ code: "V2", name: "Clean" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));
    const issues = validation.validateLayoutForPublish(saved.id);
    expect(issues.filter((i) => i.severity === "ERROR")).toHaveLength(0);
  });

  it("reports LOCATIONS_NOT_ON_MAP warning when a location exists but is unbound", () => {
    const wh = warehouses.create({ code: "V3", name: "Missing" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));
    // Add a location after the layout was generated — it will never be bound.
    locations.create({ warehouse_id: wh.id, aisle: "B", zone: 1, level: 1, position: 1 });

    const issues = validation.validateLayoutForPublish(saved.id);
    const issue = issues.find((i) => i.code === "LOCATIONS_NOT_ON_MAP");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("WARNING");
    expect(issue?.count).toBe(1);
  });

  it("reports ORPHAN_BINDING_MISSING_LOCATION for a binding whose location row is gone", () => {
    const wh = warehouses.create({ code: "V4", name: "Orphan" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    // The schema's ON DELETE CASCADE means a real location delete also
    // removes its binding — simulate a pre-cascade DB state (e.g. from an
    // older backup) by disabling FK enforcement only for this direct delete.
    db.pragma("foreign_keys = OFF");
    db.prepare(`DELETE FROM locations WHERE id = ?`).run(loc.id);
    db.pragma("foreign_keys = ON");

    const issues = validation.validateLayoutForPublish(saved.id);
    expect(issues.some((i) => i.code === "ORPHAN_BINDING_MISSING_LOCATION")).toBe(true);
  });

  it("reports RACK_OVERLAP as an ERROR when rack rects intersect", () => {
    const wh = warehouses.create({ code: "V5", name: "Overlap" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));
    const rack = saved.blocks[0]!;

    // Directly write a second overlapping rack, bypassing saveEditedBlocks'
    // own overlap guard, to exercise the validation service in isolation.
    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO warehouse_map_blocks (
         layout_id, block_type, entity_type, entity_key, block_code, label,
         x, y, width, height, rotation, z_index, metadata_json, is_locked,
         created_at, updated_at
       ) VALUES (?, 'rack', 'rack', 'A:99', 'A-99', NULL, ?, ?, ?, ?, 0, 0, NULL, 0, ?, ?)`,
    ).run(saved.id, rack.x, rack.y, rack.width, rack.height, ts, ts);

    const issues = validation.validateLayoutForPublish(saved.id);
    expect(issues.some((i) => i.code === "RACK_OVERLAP" && i.severity === "ERROR")).toBe(true);
  });

  it("reports BACKGROUND_FILE_MISSING when the referenced file was deleted from disk", () => {
    const wh = warehouses.create({ code: "V6", name: "BgMissing" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const srcPath = path.join(tmpDir, "src.png");
    fs.writeFileSync(srcPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1]));
    const bg = backgrounds.importBackground(wh.id, srcPath);
    db.prepare(`UPDATE warehouse_map_layouts SET background_id = ? WHERE id = ?`).run(bg.id, saved.id);

    fs.unlinkSync(backgrounds.resolveBackgroundFilePath(bg.relativePath));

    const issues = validation.validateLayoutForPublish(saved.id);
    expect(issues.some((i) => i.code === "BACKGROUND_FILE_MISSING" && i.severity === "ERROR")).toBe(
      true,
    );
  });

  it("reports CALIBRATION_NOT_SET info when a background exists but no scale is configured", () => {
    const wh = warehouses.create({ code: "V7", name: "NoCal" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const srcPath = path.join(tmpDir, "src2.png");
    fs.writeFileSync(srcPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1]));
    const bg = backgrounds.importBackground(wh.id, srcPath);
    db.prepare(`UPDATE warehouse_map_layouts SET background_id = ? WHERE id = ?`).run(bg.id, saved.id);

    const issues = validation.validateLayoutForPublish(saved.id);
    expect(issues.some((i) => i.code === "CALIBRATION_NOT_SET" && i.severity === "INFO")).toBe(true);
  });

  it("never writes to the database while validating", () => {
    const wh = warehouses.create({ code: "V8", name: "ReadOnly" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const before = db.prepare(`SELECT updated_at FROM warehouse_map_layouts WHERE id = ?`).get(saved.id);
    validation.validateLayoutForPublish(saved.id);
    const after = db.prepare(`SELECT updated_at FROM warehouse_map_layouts WHERE id = ?`).get(saved.id);
    expect(after).toEqual(before);
  });
});
