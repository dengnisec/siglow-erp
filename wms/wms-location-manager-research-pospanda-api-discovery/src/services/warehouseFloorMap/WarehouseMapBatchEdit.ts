import { ValidationError } from "../../db/validation.js";
import type { ArrangeOptions, BatchEditableBlock, BatchEditResult } from "./types.js";

/**
 * Stage 17.3: pure geometry functions for multi-select batch editing and
 * auto-arrange previews. None of these touch the database — the UI computes
 * a preview, lets the user confirm, then persists the returned positions via
 * WarehouseFloorMapService.saveEditedBlocks / WarehouseMapVersionService.saveDraft.
 */

function assertBlocks(blocks: BatchEditableBlock[]): void {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    throw new ValidationError("blocks must be a non-empty array");
  }
}

function toResult(block: BatchEditableBlock, overrides: Partial<BatchEditResult> = {}): BatchEditResult {
  return {
    id: block.id,
    x: block.x,
    y: block.y,
    width: block.width,
    height: block.height,
    rotation: block.rotation,
    ...overrides,
  };
}

function boundingBox(blocks: BatchEditableBlock[]): {
  minX: number;
  maxRight: number;
  minY: number;
  maxBottom: number;
} {
  let minX = Infinity;
  let maxRight = -Infinity;
  let minY = Infinity;
  let maxBottom = -Infinity;
  for (const block of blocks) {
    minX = Math.min(minX, block.x);
    maxRight = Math.max(maxRight, block.x + block.width);
    minY = Math.min(minY, block.y);
    maxBottom = Math.max(maxBottom, block.y + block.height);
  }
  return { minX, maxRight, minY, maxBottom };
}

export function alignLeft(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  const { minX } = boundingBox(blocks);
  return blocks.map((b) => toResult(b, { x: minX }));
}

export function alignRight(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  const { maxRight } = boundingBox(blocks);
  return blocks.map((b) => toResult(b, { x: maxRight - b.width }));
}

export function alignTop(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  const { minY } = boundingBox(blocks);
  return blocks.map((b) => toResult(b, { y: minY }));
}

export function alignBottom(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  const { maxBottom } = boundingBox(blocks);
  return blocks.map((b) => toResult(b, { y: maxBottom - b.height }));
}

/** Aligns horizontal centers (same centerX) — useful for stacking blocks in a vertical column. */
export function alignCenterH(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  const { minX, maxRight } = boundingBox(blocks);
  const centerX = (minX + maxRight) / 2;
  return blocks.map((b) => toResult(b, { x: centerX - b.width / 2 }));
}

/** Aligns vertical centers (same centerY) — useful for lining up blocks in a horizontal row. */
export function alignCenterV(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  const { minY, maxBottom } = boundingBox(blocks);
  const centerY = (minY + maxBottom) / 2;
  return blocks.map((b) => toResult(b, { y: centerY - b.height / 2 }));
}

/** Evenly spaces blocks along X; the leftmost and rightmost blocks keep their position. */
export function distributeHorizontal(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  if (blocks.length < 3) {
    return blocks.map((b) => toResult(b));
  }
  const sorted = [...blocks].sort((a, b) => a.x - b.x);
  const leftMost = sorted[0]!.x;
  const rightMost = sorted[sorted.length - 1]!.x + sorted[sorted.length - 1]!.width;
  const totalWidth = sorted.reduce((sum, b) => sum + b.width, 0);
  const gap = (rightMost - leftMost - totalWidth) / (sorted.length - 1);

  const results = new Map<number, BatchEditResult>();
  let cursor = leftMost;
  for (const block of sorted) {
    results.set(block.id, toResult(block, { x: cursor }));
    cursor += block.width + gap;
  }
  return blocks.map((b) => results.get(b.id)!);
}

/** Evenly spaces blocks along Y; the topmost and bottommost blocks keep their position. */
export function distributeVertical(blocks: BatchEditableBlock[]): BatchEditResult[] {
  assertBlocks(blocks);
  if (blocks.length < 3) {
    return blocks.map((b) => toResult(b));
  }
  const sorted = [...blocks].sort((a, b) => a.y - b.y);
  const topMost = sorted[0]!.y;
  const bottomMost = sorted[sorted.length - 1]!.y + sorted[sorted.length - 1]!.height;
  const totalHeight = sorted.reduce((sum, b) => sum + b.height, 0);
  const gap = (bottomMost - topMost - totalHeight) / (sorted.length - 1);

  const results = new Map<number, BatchEditResult>();
  let cursor = topMost;
  for (const block of sorted) {
    results.set(block.id, toResult(block, { y: cursor }));
    cursor += block.height + gap;
  }
  return blocks.map((b) => results.get(b.id)!);
}

export function unifyWidth(blocks: BatchEditableBlock[], targetWidth?: number): BatchEditResult[] {
  assertBlocks(blocks);
  const width = targetWidth ?? blocks[0]!.width;
  if (width <= 0) {
    throw new ValidationError("targetWidth must be > 0");
  }
  return blocks.map((b) => toResult(b, { width }));
}

export function unifyHeight(blocks: BatchEditableBlock[], targetHeight?: number): BatchEditResult[] {
  assertBlocks(blocks);
  const height = targetHeight ?? blocks[0]!.height;
  if (height <= 0) {
    throw new ValidationError("targetHeight must be > 0");
  }
  return blocks.map((b) => toResult(b, { height }));
}

export function unifyRotation(blocks: BatchEditableBlock[], targetRotation?: number): BatchEditResult[] {
  assertBlocks(blocks);
  const rotation = targetRotation ?? blocks[0]!.rotation;
  return blocks.map((b) => toResult(b, { rotation }));
}

export function arrangeRow(blocks: BatchEditableBlock[], options: ArrangeOptions = {}): BatchEditResult[] {
  assertBlocks(blocks);
  const gap = options.gap ?? 10;
  const startX = options.startX ?? blocks[0]!.x;
  const startY = options.startY ?? blocks[0]!.y;
  let cursor = startX;
  return blocks.map((b) => {
    const result = toResult(b, { x: cursor, y: startY });
    cursor += b.width + gap;
    return result;
  });
}

export function arrangeColumn(blocks: BatchEditableBlock[], options: ArrangeOptions = {}): BatchEditResult[] {
  assertBlocks(blocks);
  const gap = options.gap ?? 10;
  const startX = options.startX ?? blocks[0]!.x;
  const startY = options.startY ?? blocks[0]!.y;
  let cursor = startY;
  return blocks.map((b) => {
    const result = toResult(b, { x: startX, y: cursor });
    cursor += b.height + gap;
    return result;
  });
}

/** Arranges blocks into a grid; row/column heights follow the tallest/widest block per row to avoid overlap. */
export function arrangeMatrix(blocks: BatchEditableBlock[], options: ArrangeOptions = {}): BatchEditResult[] {
  assertBlocks(blocks);
  const gap = options.gap ?? 10;
  const startX = options.startX ?? blocks[0]!.x;
  const startY = options.startY ?? blocks[0]!.y;
  const columns = options.columns && options.columns > 0 ? options.columns : Math.ceil(Math.sqrt(blocks.length));

  const cellWidth = Math.max(...blocks.map((b) => b.width)) + gap;
  const cellHeight = Math.max(...blocks.map((b) => b.height)) + gap;

  return blocks.map((b, index) => {
    const row = Math.floor(index / columns);
    const col = index % columns;
    return toResult(b, {
      x: startX + col * cellWidth,
      y: startY + row * cellHeight,
    });
  });
}

/**
 * Arranges blocks into two facing rows separated by an aisle gap — the
 * classic warehouse "back to back" rack layout. The first half of the input
 * forms the top row (unrotated); the second half forms the bottom row,
 * mirrored left-to-right and rotated 180° so the two rows face each other
 * across the aisle.
 */
export function arrangeBackToBack(blocks: BatchEditableBlock[], options: ArrangeOptions = {}): BatchEditResult[] {
  assertBlocks(blocks);
  if (blocks.length < 2) {
    return blocks.map((b) => toResult(b));
  }
  const gap = options.gap ?? 10;
  const startX = options.startX ?? blocks[0]!.x;
  const startY = options.startY ?? blocks[0]!.y;

  const splitAt = Math.ceil(blocks.length / 2);
  const topRow = blocks.slice(0, splitAt);
  const bottomRow = blocks.slice(splitAt);

  const results: BatchEditResult[] = [];
  let cursor = startX;
  const columnX: number[] = [];
  for (const block of topRow) {
    columnX.push(cursor);
    results.push(toResult(block, { x: cursor, y: startY, rotation: 0 }));
    cursor += block.width + gap;
  }

  const topRowHeight = Math.max(...topRow.map((b) => b.height));
  const aisleGap = options.gap ?? 10;
  const bottomY = startY + topRowHeight + aisleGap;
  const mirroredBottomRow = [...bottomRow].reverse();
  for (let i = 0; i < mirroredBottomRow.length; i += 1) {
    const block = mirroredBottomRow[i]!;
    const x = columnX[i] ?? startX + i * (block.width + gap);
    results.push(toResult(block, { x, y: bottomY, rotation: 180 }));
  }

  return results;
}
