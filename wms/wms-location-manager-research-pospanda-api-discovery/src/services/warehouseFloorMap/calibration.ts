import { ValidationError } from "../../db/validation.js";
import type { CalibrationPoint } from "./types.js";

/**
 * Stage 17.2: converts a two-point calibration (pixel/canvas distance +
 * known real-world distance) into units_per_meter for the scale bar.
 */
export function computeUnitsPerMeter(
  pointA: CalibrationPoint,
  pointB: CalibrationPoint,
  realDistanceMeters: number,
): number {
  if (typeof realDistanceMeters !== "number" || !(realDistanceMeters > 0)) {
    throw new ValidationError("realDistanceMeters must be a positive number");
  }
  const dx = pointB.x - pointA.x;
  const dy = pointB.y - pointA.y;
  const pixelDistance = Math.sqrt(dx * dx + dy * dy);
  if (pixelDistance === 0) {
    throw new ValidationError("Calibration points must not be identical");
  }
  return pixelDistance / realDistanceMeters;
}
