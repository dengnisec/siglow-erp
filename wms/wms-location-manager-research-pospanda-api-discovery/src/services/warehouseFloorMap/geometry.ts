import { ValidationError } from "../../db/validation.js";
import { FloorMapBlockType } from "./types.js";

interface RectLike {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

/** Axis-aligned bounding rect after applying rotation (90/270 swap w/h). */
export function effectiveRect(
  block: RectLike,
): { x: number; y: number; width: number; height: number } {
  const swapped = block.rotation === 90 || block.rotation === 270;
  const width = swapped ? block.height : block.width;
  const height = swapped ? block.width : block.height;
  const x = block.x - (width - block.width) / 2;
  const y = block.y - (height - block.height) / 2;
  return { x, y, width, height };
}

export function rectsOverlap(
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

/** Shared with WarehouseMapVersionService.saveDraft — used only by new Stage 17.2 code paths. */
export function assertNoRackOverlap<T extends RectLike & { id?: number }>(
  blocks: T[],
): void {
  const rects = blocks.map((b) => ({ id: b.id, ...effectiveRect(b) }));
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      if (rectsOverlap(rects[i]!, rects[j]!)) {
        throw new ValidationError(
          `Rack blocks overlap (ids ${rects[i]!.id ?? "?"} and ${rects[j]!.id ?? "?"})`,
        );
      }
    }
  }
}

export { FloorMapBlockType };
