import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { WarehouseFloorMapGenerator } from "../src/services/warehouseFloorMap/WarehouseFloorMapGenerator.js";
import { FloorMapBlockType } from "../src/services/warehouseFloorMap/types.js";

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

describe("WarehouseFloorMapGenerator", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let generator: WarehouseFloorMapGenerator;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    generator = new WarehouseFloorMapGenerator(db);
  });

  it("groups locations into one rack block per (aisle, zone)", () => {
    const wh = warehouses.create({ code: "G1", name: "Gen" });
    for (const [aisle, zone, level, position] of [
      ["A", 1, 1, 1],
      ["A", 1, 1, 2],
      ["A", 1, 2, 1],
      ["A", 2, 1, 1],
      ["B", 1, 1, 1],
    ] as const) {
      locations.create({ warehouse_id: wh.id, aisle, zone, level, position });
    }

    const draft = generator.generatePreview(wh.id);
    const rackBlocks = draft.blocks.filter((b) => b.blockType === FloorMapBlockType.RACK);
    expect(rackBlocks).toHaveLength(3);
    const keys = rackBlocks.map((b) => b.entityKey).sort();
    expect(keys).toEqual(["A:1", "A:2", "B:1"]);
    expect(draft.bindings).toHaveLength(5);

    const a1Binding = draft.bindings.find(
      (b) => b.blockEntityKey === "A:1" && b.localRow === 2 && b.localColumn === 1,
    );
    expect(a1Binding).toBeDefined();
  });

  it("produces no overlapping rack blocks (horizontal orientation)", () => {
    const wh = warehouses.create({ code: "G2", name: "Gen2" });
    const aisles = ["A", "B", "C"];
    for (const aisle of aisles) {
      for (let zone = 1; zone <= 3; zone += 1) {
        for (let level = 1; level <= 4; level += 1) {
          for (let position = 1; position <= 5; position += 1) {
            locations.create({ warehouse_id: wh.id, aisle, zone, level, position });
          }
        }
      }
    }

    const draft = generator.generatePreview(wh.id, { orientation: "horizontal" });
    const rackBlocks = draft.blocks.filter((b) => b.blockType === FloorMapBlockType.RACK);
    expect(rackBlocks).toHaveLength(9);

    for (let i = 0; i < rackBlocks.length; i += 1) {
      for (let j = i + 1; j < rackBlocks.length; j += 1) {
        expect(rectsOverlap(rackBlocks[i]!, rackBlocks[j]!)).toBe(false);
      }
    }

    for (const block of rackBlocks) {
      expect(block.x).toBeGreaterThanOrEqual(0);
      expect(block.y).toBeGreaterThanOrEqual(0);
      expect(block.x + block.width).toBeLessThanOrEqual(draft.canvasWidth);
      expect(block.y + block.height).toBeLessThanOrEqual(draft.canvasHeight);
    }
  });

  it("produces no overlapping rack blocks (vertical orientation)", () => {
    const wh = warehouses.create({ code: "G3", name: "Gen3" });
    for (const aisle of ["A", "B"]) {
      for (let zone = 1; zone <= 4; zone += 1) {
        locations.create({ warehouse_id: wh.id, aisle, zone, level: 1, position: 1 });
        locations.create({ warehouse_id: wh.id, aisle, zone, level: 2, position: 3 });
      }
    }

    const draft = generator.generatePreview(wh.id, { orientation: "vertical" });
    const rackBlocks = draft.blocks.filter((b) => b.blockType === FloorMapBlockType.RACK);
    expect(rackBlocks).toHaveLength(8);
    for (let i = 0; i < rackBlocks.length; i += 1) {
      for (let j = i + 1; j < rackBlocks.length; j += 1) {
        expect(rectsOverlap(rackBlocks[i]!, rackBlocks[j]!)).toBe(false);
      }
    }
  });

  it("does not invent locations for an empty warehouse", () => {
    const wh = warehouses.create({ code: "G4", name: "Empty" });
    const draft = generator.generatePreview(wh.id);
    expect(draft.blocks).toEqual([]);
    expect(draft.bindings).toEqual([]);
  });

  it("rejects invalid geometry options", () => {
    const wh = warehouses.create({ code: "G5", name: "Bad" });
    expect(() => generator.generatePreview(wh.id, { cellWidth: 0 })).toThrow();
    expect(() => generator.generatePreview(wh.id, { cellHeight: -1 })).toThrow();
  });

  it("generates 500 locations reasonably fast", () => {
    const wh = warehouses.create({ code: "G6", name: "Perf" });
    const insertMany = db.transaction(() => {
      for (const aisle of ["A", "B", "C", "D", "E"]) {
        for (let zone = 1; zone <= 5; zone += 1) {
          for (let level = 1; level <= 4; level += 1) {
            for (let position = 1; position <= 5; position += 1) {
              locations.create({ warehouse_id: wh.id, aisle, zone, level, position });
            }
          }
        }
      }
    });
    insertMany();

    const totalLocations = 5 * 5 * 4 * 5;
    expect(totalLocations).toBe(500);

    const start = Date.now();
    const draft = generator.generatePreview(wh.id);
    const elapsed = Date.now() - start;

    expect(draft.bindings).toHaveLength(500);
    expect(elapsed).toBeLessThan(5000);
  });
});
