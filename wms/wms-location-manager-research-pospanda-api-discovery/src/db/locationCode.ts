import type { LocationCoordinates } from "./types.js";
import { validateLocationParts } from "./validation.js";

/**
 * Formats a numeric coordinate (zone / level / position) for location_code.
 * Pads to at least 2 digits: 5 → "05", 12 → "12".
 */
export function formatCoordPart(value: number): string {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Coordinate part must be a positive integer, got: ${value}`);
  }
  return String(value).padStart(2, "0");
}

/**
 * Single source of truth for location_code generation.
 * Do not concatenate aisle/zone/level/position elsewhere.
 *
 * Example: buildLocationCode("d", 2, 3, 5) → "D-02-03-05"
 */
export function buildLocationCode(
  aisle: string,
  zone: number,
  level: number,
  position: number,
): string {
  const parts = validateLocationParts({ aisle, zone, level, position });
  return `${parts.aisle}-${formatCoordPart(parts.zone)}-${formatCoordPart(parts.level)}-${formatCoordPart(parts.position)}`;
}

/** Builds location_code from a validated coordinates object. */
export function buildLocationCodeFromParts(
  parts: LocationCoordinates,
): string {
  return buildLocationCode(parts.aisle, parts.zone, parts.level, parts.position);
}
