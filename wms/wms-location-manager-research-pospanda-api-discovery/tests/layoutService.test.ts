import { WarehouseMapService } from "../src/services/WarehouseMapService.js";
import { describe, expect, it } from "vitest";
import { openMemoryDatabase } from "../src/db/index.js";
import { LocationRepository } from "../src/db/repositories/LocationRepository.js";
import { ProductLocationRepository } from "../src/db/repositories/ProductLocationRepository.js";
import { ProductRepository } from "../src/db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../src/db/repositories/WarehouseRepository.js";
import { LayoutService } from "../src/services/layout/LayoutService.js";
import { ValidationError } from "../src/db/validation.js";

function seedBase() {
  const db = openMemoryDatabase();
  const warehouses = new WarehouseRepository(db);
  const wh = warehouses.create({ code: "WH1", name: "Main" });
  const layout = new LayoutService(db);
  return { db, wh, layout, warehouses };
}

describe("LayoutService Stage 11", () => {
  it("creates aisle and deletes empty aisle", () => {
    const { layout, wh } = seedBase();
    layout.createAisle(wh.id, "A");
    const structure = layout.getStructure(wh.id);
    expect(structure.aisles.map((a) => a.aisle)).toContain("A");
    const preview = layout.previewDeleteAisle(wh.id, "A");
    expect(preview.canCommit).toBe(true);
    layout.commitDeleteAisle(wh.id, "A");
    expect(layout.getStructure(wh.id).aisles).toHaveLength(0);
  });

  it("blocks deleting aisle that still has locations", () => {
    const { db, layout, wh } = seedBase();
    layout.createAisle(wh.id, "A");
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 1,
    });
    const preview = layout.previewDeleteAisle(wh.id, "A");
    expect(preview.canCommit).toBe(false);
    expect(() => layout.commitDeleteAisle(wh.id, "A")).toThrow(
      ValidationError,
    );
    expect(new LocationRepository(db).listByWarehouse(wh.id)).toHaveLength(1);
  });

  it("batch generates with preview and skips duplicates", () => {
    const { layout, wh } = seedBase();
    const input = {
      warehouseId: wh.id,
      aisleStart: "B",
      aisleEnd: "B",
      zoneStart: 1,
      zoneEnd: 2,
      levelStart: 1,
      levelEnd: 2,
      positionStart: 1,
      positionEnd: 2,
    };
    const preview = layout.previewGenerate(input);
    expect(preview.willCreate).toBe(8);
    expect(preview.canCommit).toBe(true);
    const first = layout.commitGenerate(input);
    expect(first.created).toBe(8);
    const secondPreview = layout.previewGenerate(input);
    expect(secondPreview.willCreate).toBe(0);
    expect(secondPreview.willSkip).toBe(8);
    expect(secondPreview.canCommit).toBe(false);
  });

  it("blocks delete and rename when location has product association", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "C",
      aisleEnd: "C",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 2,
    });
    const locs = new LocationRepository(db).listByWarehouse(wh.id);
    const product = new ProductRepository(db).create({
      reference: "P1",
      name: "Prod",
      barcode: null,
    });
    new ProductLocationRepository(db).create({
      product_id: product.id,
      location_id: locs[0]!.id,
      quantity: 0,
    });

    const del = layout.previewDeleteLocations({
      warehouseId: wh.id,
      locationIds: [locs[0]!.id],
    });
    expect(del.canCommit).toBe(false);

    const rename = layout.previewRenameAisle({
      warehouseId: wh.id,
      fromAisle: "C",
      toAisle: "D",
    });
    expect(rename.canCommit).toBe(false);

    // Unprotected location can be deleted
    const ok = layout.previewDeleteLocations({
      warehouseId: wh.id,
      locationIds: [locs[1]!.id],
    });
    expect(ok.canCommit).toBe(true);
    layout.commitDeleteLocations({
      warehouseId: wh.id,
      locationIds: [locs[1]!.id],
    });
  });

  it("allows status change including deactivate on protected locations", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "E",
      aisleEnd: "E",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 1,
    });
    const loc = new LocationRepository(db).listByWarehouse(wh.id)[0]!;
    const product = new ProductRepository(db).create({
      reference: "P2",
      name: "Prod2",
    });
    new ProductLocationRepository(db).create({
      product_id: product.id,
      location_id: loc.id,
      quantity: 5,
    });
    const preview = layout.previewStatusChange({
      warehouseId: wh.id,
      locationIds: [loc.id],
      status: "inactive",
    });
    expect(preview.canCommit).toBe(true);
    layout.commitStatusChange({
      warehouseId: wh.id,
      locationIds: [loc.id],
      status: "inactive",
    });
    expect(new LocationRepository(db).findById(loc.id)?.status).toBe(
      "inactive",
    );
  });

  it("saves and lists shelf templates", () => {
    const { layout } = seedBase();
    layout.saveTemplate({
      name: "标准货架",
      levels: 5,
      positions: 4,
      defaultStatus: "active",
    });
    const list = layout.listTemplates();
    expect(list).toHaveLength(1);
    expect(list[0]?.levels).toBe(5);
    expect(list[0]?.positions).toBe(4);
  });

  it("renames empty aisle and regenerates location_code", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "F",
      aisleEnd: "F",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 1,
    });
    layout.commitRenameAisle({
      warehouseId: wh.id,
      fromAisle: "F",
      toAisle: "G",
    });
    const locs = new LocationRepository(db).listByWarehouse(wh.id);
    expect(locs[0]?.aisle).toBe("G");
    expect(locs[0]?.location_code).toBe("G-01-01-01");
  });

  it("exports structure CSV with required columns", () => {
    const { layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "H",
      aisleEnd: "H",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 1,
    });
    const csv = layout.buildStructureCsv(wh.id);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(
      "Warehouse,Location Code,Aisle,Zone,Level,Position,Status",
    );
    expect(csv).toContain("H-01-01-01");
  });

  it("generates 5000 locations in one commit", () => {
    const { db, layout, wh } = seedBase();
    // 1 aisle × 25 zones × 5 levels × 40 positions = 5000
    const input = {
      warehouseId: wh.id,
      aisleStart: "Z",
      aisleEnd: "Z",
      zoneStart: 1,
      zoneEnd: 25,
      levelStart: 1,
      levelEnd: 5,
      positionStart: 1,
      positionEnd: 40,
    };
    const preview = layout.previewGenerate(input);
    expect(preview.plannedCount).toBe(5000);
    const started = Date.now();
    const result = layout.commitGenerate(input);
    expect(result.created).toBe(5000);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(new LocationRepository(db).listByWarehouse(wh.id)).toHaveLength(
      5000,
    );
  });

  it("map/search still see generated locations", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "M",
      aisleEnd: "M",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 3,
    });
    const map = new WarehouseMapService(db);
    expect(map.listAisles(wh.id)).toContain("M");
    expect(map.listZones(wh.id, "M")).toEqual([1]);
  });

  it("deletes empty warehouse and warehouse with unprotected locations", () => {
    const { layout, warehouses } = seedBase();
    const empty = warehouses.create({ code: "EMPTY", name: "Empty" });
    expect(layout.previewDeleteWarehouse(empty.id).canCommit).toBe(true);
    layout.commitDeleteWarehouse(empty.id);
    expect(warehouses.findById(empty.id)).toBeNull();

    const withLocs = warehouses.create({ code: "LOCS", name: "With locs" });
    layout.commitGenerate({
      warehouseId: withLocs.id,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 2,
    });
    expect(layout.previewDeleteWarehouse(withLocs.id).canCommit).toBe(true);
    layout.commitDeleteWarehouse(withLocs.id);
    expect(warehouses.findById(withLocs.id)).toBeNull();
  });

  it("blocks deleting warehouse that has product associations", () => {
    const { db, layout, wh, warehouses } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 1,
    });
    const loc = new LocationRepository(db).listByWarehouse(wh.id)[0]!;
    const product = new ProductRepository(db).create({
      reference: "SKU1",
      name: "Item",
      barcode: null,
    });
    new ProductLocationRepository(db).create({
      product_id: product.id,
      location_id: loc.id,
      quantity: 0,
      batch_no: null,
    });
    const preview = layout.previewDeleteWarehouse(wh.id);
    expect(preview.canCommit).toBe(false);
    expect(preview.summary.block).toBeGreaterThan(0);
    expect(() => layout.commitDeleteWarehouse(wh.id)).toThrow(ValidationError);
    expect(warehouses.findById(wh.id)).not.toBeNull();
  });

  it("clears associations including positive stock on inactive location", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 1,
    });
    const loc = new LocationRepository(db).listByWarehouse(wh.id)[0]!;
    new LocationRepository(db).update(loc.id, { status: "inactive" });
    const product = new ProductRepository(db).create({
      reference: "SKU-CLR",
      name: "Clear me",
      barcode: null,
    });
    new ProductLocationRepository(db).create({
      product_id: product.id,
      location_id: loc.id,
      quantity: 4,
      batch_no: null,
    });

    const preview = layout.previewClearAssociations({
      warehouseId: wh.id,
      locationIds: [loc.id],
    });
    expect(preview.canCommit).toBe(true);
    expect(preview.summary.update).toBe(1);

    const result = layout.commitClearAssociations({
      warehouseId: wh.id,
      locationIds: [loc.id],
    });
    expect(result.associationsRemoved).toBe(1);
    expect(result.quantityCleared).toBe(4);
    expect(
      new ProductLocationRepository(db).listByLocation(loc.id),
    ).toHaveLength(0);
    expect(layout.getStructure(wh.id).locations[0]?.isProtected).toBe(false);
  });

  it("getStructure handles more than 999 locations (SQLite variable limit)", () => {
    const { layout, wh } = seedBase();
    // 26 aisles × 1 zone × 1 level × 40 positions = 1040 locations (>999)
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "A",
      aisleEnd: "Z",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 1,
      positionStart: 1,
      positionEnd: 40,
    });
    const structure = layout.getStructure(wh.id);
    expect(structure.locations.length).toBeGreaterThan(999);
    expect(structure.warehouse.locationCount).toBe(structure.locations.length);
  });

  it("marks pillar across all levels of a column", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 3,
      positionStart: 1,
      positionEnd: 2,
    });

    const preview = layout.previewStructureByRange({
      warehouseId: wh.id,
      kind: "pillar",
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      positionStart: 1,
      positionEnd: 1,
      levelStart: 1,
      levelEnd: 1,
    });
    expect(preview.canCommit).toBe(true);
    expect(preview.summary.update).toBe(3);

    const updated = layout.commitStructureByRange({
      warehouseId: wh.id,
      kind: "pillar",
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      positionStart: 1,
      positionEnd: 1,
      levelStart: 1,
      levelEnd: 1,
    });
    expect(updated).toBe(3);

    const locs = new LocationRepository(db).listByWarehouse(wh.id);
    const pillars = locs.filter((l) => l.position === 1);
    const storage = locs.filter((l) => l.position === 2);
    expect(pillars.every((l) => l.structure_kind === "pillar")).toBe(true);
    expect(storage.every((l) => l.structure_kind === "none")).toBe(true);

    const roles = db
      .prepare(
        `SELECT location_code, location_role, structure_kind FROM locations
         WHERE warehouse_id = ? AND position = 1 ORDER BY level`,
      )
      .all(wh.id) as Array<{
      location_code: string;
      location_role: string;
      structure_kind: string;
    }>;
    expect(roles).toHaveLength(3);
    expect(roles.every((r) => r.location_role === "non_pickable")).toBe(true);
    expect(pillars.every((l) => l.status === "blocked")).toBe(true);
  });

  it("marks passage only on selected level range and allows fine-tune clear", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 3,
      positionStart: 2,
      positionEnd: 2,
    });

    layout.commitStructureByRange({
      warehouseId: wh.id,
      kind: "passage",
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 2,
      positionStart: 2,
      positionEnd: 2,
    });

    const after = new LocationRepository(db).listByWarehouse(wh.id);
    expect(
      after.find((l) => l.level === 1)?.structure_kind,
    ).toBe("passage");
    expect(
      after.find((l) => l.level === 2)?.structure_kind,
    ).toBe("passage");
    expect(after.find((l) => l.level === 3)?.structure_kind).toBe("none");

    const level2 = after.find((l) => l.level === 2)!;
    layout.commitStructureByIds({
      warehouseId: wh.id,
      kind: "none",
      locationIds: [level2.id],
      expandPillarLevels: false,
    });
    expect(
      new LocationRepository(db).findById(level2.id)?.structure_kind,
    ).toBe("none");
  });

  it("blocks marking structure when location has stock", () => {
    const { db, layout, wh } = seedBase();
    layout.commitGenerate({
      warehouseId: wh.id,
      aisleStart: "A",
      aisleEnd: "A",
      zoneStart: 1,
      zoneEnd: 1,
      levelStart: 1,
      levelEnd: 2,
      positionStart: 1,
      positionEnd: 1,
    });
    const locs = new LocationRepository(db).listByWarehouse(wh.id);
    const product = new ProductRepository(db).create({
      reference: "P-STRUCT",
      name: "Prod",
      barcode: null,
    });
    new ProductLocationRepository(db).create({
      product_id: product.id,
      location_id: locs[0]!.id,
      quantity: 2,
    });

    const preview = layout.previewStructureByIds({
      warehouseId: wh.id,
      kind: "pillar",
      locationIds: [locs[0]!.id],
    });
    expect(preview.canCommit).toBe(false);
    expect(preview.summary.block).toBeGreaterThan(0);
  });
});
