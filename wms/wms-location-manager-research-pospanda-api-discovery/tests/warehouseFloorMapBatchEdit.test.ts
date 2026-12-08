import { describe, expect, it } from "vitest";
import { ValidationError } from "../src/db/index.js";
import { WarehouseMapBatchEdit } from "../src/services/warehouseFloorMap/index.js";
import type { BatchEditableBlock } from "../src/services/warehouseFloorMap/index.js";

const {
  alignLeft,
  alignRight,
  alignTop,
  alignBottom,
  alignCenterH,
  alignCenterV,
  distributeHorizontal,
  distributeVertical,
  unifyWidth,
  unifyHeight,
  unifyRotation,
  arrangeRow,
  arrangeColumn,
  arrangeMatrix,
  arrangeBackToBack,
} = WarehouseMapBatchEdit;

function block(id: number, x: number, y: number, width = 50, height = 30, rotation = 0): BatchEditableBlock {
  return { id, x, y, width, height, rotation };
}

describe("WarehouseMapBatchEdit", () => {
  it("alignLeft sets all blocks to the minimum x, preserving other fields", () => {
    const blocks = [block(1, 100, 0), block(2, 20, 50), block(3, 60, 100)];
    const result = alignLeft(blocks);
    expect(result.map((r) => r.x)).toEqual([20, 20, 20]);
    expect(result.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(result[0]?.width).toBe(50);
  });

  it("alignRight sets all right edges to the maximum right edge", () => {
    const blocks = [block(1, 0, 0, 50), block(2, 100, 0, 20)];
    const result = alignRight(blocks);
    // maxRight = max(0+50, 100+20) = 120
    expect(result.find((r) => r.id === 1)?.x).toBe(70); // 120 - 50
    expect(result.find((r) => r.id === 2)?.x).toBe(100); // 120 - 20
  });

  it("alignTop and alignBottom mirror alignLeft/alignRight on the Y axis", () => {
    const blocks = [block(1, 0, 30, 50, 20), block(2, 0, 100, 50, 40)];
    const top = alignTop(blocks);
    expect(top.map((r) => r.y)).toEqual([30, 30]);

    const bottom = alignBottom(blocks);
    // maxBottom = max(30+20, 100+40) = 140
    expect(bottom.find((r) => r.id === 1)?.y).toBe(120); // 140 - 20
    expect(bottom.find((r) => r.id === 2)?.y).toBe(100); // 140 - 40
  });

  it("alignCenterH aligns horizontal centers (same centerX)", () => {
    const blocks = [block(1, 0, 0, 20), block(2, 80, 50, 20)];
    // bbox: minX=0, maxRight=100 -> centerX=50
    const result = alignCenterH(blocks);
    for (const r of result) {
      expect(r.x + r.width / 2).toBeCloseTo(50);
    }
  });

  it("alignCenterV aligns vertical centers (same centerY)", () => {
    const blocks = [block(1, 0, 0, 20, 10), block(2, 50, 90, 20, 10)];
    // bbox: minY=0, maxBottom=100 -> centerY=50
    const result = alignCenterV(blocks);
    for (const r of result) {
      expect(r.y + r.height / 2).toBeCloseTo(50);
    }
  });

  it("distributeHorizontal keeps the outer blocks fixed and spaces the rest evenly", () => {
    const blocks = [block(1, 0, 0, 10), block(2, 15, 0, 10), block(3, 90, 0, 10)];
    const result = distributeHorizontal(blocks);
    const first = result.find((r) => r.id === 1)!;
    const last = result.find((r) => r.id === 3)!;
    expect(first.x).toBe(0);
    expect(last.x).toBe(90);
    // total span 0..100, total widths 30, 2 gaps -> gap = (100-30)/2 = 35
    const middle = result.find((r) => r.id === 2)!;
    expect(middle.x).toBe(0 + 10 + 35);
  });

  it("distributeHorizontal is a no-op for fewer than 3 blocks", () => {
    const blocks = [block(1, 0, 0), block(2, 200, 0)];
    const result = distributeHorizontal(blocks);
    expect(result.map((r) => r.x)).toEqual([0, 200]);
  });

  it("distributeVertical keeps the outer blocks fixed and spaces the rest evenly", () => {
    const blocks = [block(1, 0, 0, 10, 10), block(2, 0, 20, 10, 10), block(3, 0, 100, 10, 10)];
    const result = distributeVertical(blocks);
    expect(result.find((r) => r.id === 1)?.y).toBe(0);
    expect(result.find((r) => r.id === 3)?.y).toBe(100);
  });

  it("unifyWidth/unifyHeight apply a target size to every block without moving them", () => {
    const blocks = [block(1, 0, 0, 10, 10), block(2, 50, 50, 30, 40)];
    const widened = unifyWidth(blocks, 25);
    expect(widened.map((r) => r.width)).toEqual([25, 25]);
    expect(widened.map((r) => r.x)).toEqual([0, 50]);

    const heightened = unifyHeight(blocks, 15);
    expect(heightened.map((r) => r.height)).toEqual([15, 15]);
  });

  it("unifyWidth defaults to the first block's width when no target is given", () => {
    const blocks = [block(1, 0, 0, 44), block(2, 0, 0, 10)];
    const result = unifyWidth(blocks);
    expect(result.map((r) => r.width)).toEqual([44, 44]);
  });

  it("unifyWidth rejects a non-positive target width", () => {
    const blocks = [block(1, 0, 0)];
    expect(() => unifyWidth(blocks, 0)).toThrow(ValidationError);
    expect(() => unifyWidth(blocks, -5)).toThrow(ValidationError);
  });

  it("unifyRotation applies a target rotation to every block", () => {
    const blocks = [block(1, 0, 0, 10, 10, 0), block(2, 0, 0, 10, 10, 90)];
    const result = unifyRotation(blocks, 180);
    expect(result.map((r) => r.rotation)).toEqual([180, 180]);
  });

  it("arrangeRow lays out blocks left-to-right with a fixed gap on a shared Y", () => {
    const blocks = [block(1, 5, 5, 20, 10), block(2, 999, 999, 30, 10), block(3, 1, 1, 10, 10)];
    const result = arrangeRow(blocks, { gap: 5, startX: 0, startY: 0 });
    expect(result[0]).toMatchObject({ x: 0, y: 0 });
    expect(result[1]).toMatchObject({ x: 25, y: 0 }); // 0 + 20 + 5
    expect(result[2]).toMatchObject({ x: 60, y: 0 }); // 25 + 30 + 5
  });

  it("arrangeColumn lays out blocks top-to-bottom with a fixed gap on a shared X", () => {
    const blocks = [block(1, 0, 0, 10, 20), block(2, 0, 0, 10, 30)];
    const result = arrangeColumn(blocks, { gap: 5, startX: 0, startY: 0 });
    expect(result[0]).toMatchObject({ x: 0, y: 0 });
    expect(result[1]).toMatchObject({ x: 0, y: 25 }); // 0 + 20 + 5
  });

  it("arrangeMatrix places blocks into a grid using the requested column count", () => {
    const blocks = [block(1, 0, 0, 10, 10), block(2, 0, 0, 10, 10), block(3, 0, 0, 10, 10)];
    const result = arrangeMatrix(blocks, { gap: 5, startX: 0, startY: 0, columns: 2 });
    expect(result[0]).toMatchObject({ x: 0, y: 0 });
    expect(result[1]).toMatchObject({ x: 15, y: 0 }); // cellWidth = 10+5
    expect(result[2]).toMatchObject({ x: 0, y: 15 }); // second row
  });

  it("arrangeMatrix defaults column count to ceil(sqrt(n))", () => {
    const blocks = [1, 2, 3, 4].map((id) => block(id, 0, 0, 10, 10));
    const result = arrangeMatrix(blocks, { gap: 0, startX: 0, startY: 0 });
    // ceil(sqrt(4)) = 2 columns -> a 2x2 grid
    expect(result.map((r) => r.y)).toEqual([0, 0, 10, 10]);
  });

  it("arrangeBackToBack splits blocks into two mirrored, rotated rows across an aisle gap", () => {
    const blocks = [block(1, 0, 0, 20, 10), block(2, 0, 0, 20, 10), block(3, 0, 0, 20, 10)];
    const result = arrangeBackToBack(blocks, { gap: 10, startX: 0, startY: 0 });
    // splitAt = ceil(3/2) = 2 -> top row [1,2], bottom row [3]
    const top = result.filter((r) => r.rotation === 0);
    const bottom = result.filter((r) => r.rotation === 180);
    expect(top).toHaveLength(2);
    expect(bottom).toHaveLength(1);
    expect(bottom[0]?.y).toBe(20); // startY(0) + topRowHeight(10) + aisleGap(10)
  });

  it("arrangeBackToBack is a no-op for a single block", () => {
    const blocks = [block(1, 5, 5)];
    const result = arrangeBackToBack(blocks);
    expect(result).toEqual([{ id: 1, x: 5, y: 5, width: 50, height: 30, rotation: 0 }]);
  });

  it("every function rejects an empty block array", () => {
    expect(() => alignLeft([])).toThrow(ValidationError);
    expect(() => distributeHorizontal([])).toThrow(ValidationError);
    expect(() => arrangeRow([])).toThrow(ValidationError);
  });

  it("batch functions never mutate the input blocks (auto-arrange preview safety)", () => {
    const blocks = [block(1, 0, 0), block(2, 100, 0)];
    const snapshot = JSON.parse(JSON.stringify(blocks));
    alignLeft(blocks);
    distributeHorizontal([...blocks, block(3, 200, 0)]);
    arrangeRow(blocks);
    expect(blocks).toEqual(snapshot);
  });
});
