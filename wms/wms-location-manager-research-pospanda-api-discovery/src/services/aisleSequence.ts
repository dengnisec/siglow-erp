import { normalizeAisle, ValidationError } from "../db/validation.js";

/**
 * Excel-style aisle numbering (1-based):
 * A=1 … Z=26, AA=27, AB=28, … AZ=52, BA=53, …
 *
 * Do not implement aisle ranges via single-char ASCII loops.
 */

export function aisleToNumber(aisle: string): number {
  const normalized = normalizeAisle(aisle);
  let value = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    // A–Z already guaranteed by normalizeAisle
    value = value * 26 + (code - 64);
  }
  if (value < 1) {
    throw new ValidationError(`Invalid aisle number for: ${aisle}`);
  }
  return value;
}

export function numberToAisle(n: number): string {
  if (typeof n !== "number" || Number.isNaN(n) || !Number.isFinite(n)) {
    throw new ValidationError("aisle number must be a finite number");
  }
  if (!Number.isInteger(n) || n < 1) {
    throw new ValidationError("aisle number must be a positive integer (>= 1)");
  }

  let value = n;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

/**
 * Inclusive aisle range from start to end (Excel sequence order).
 * Rejects start > end after normalization.
 */
export function expandAisleRange(aisleStart: string, aisleEnd: string): string[] {
  const startNum = aisleToNumber(aisleStart);
  const endNum = aisleToNumber(aisleEnd);
  if (startNum > endNum) {
    throw new ValidationError(
      `aisleStart (${normalizeAisle(aisleStart)}) must be <= aisleEnd (${normalizeAisle(aisleEnd)})`,
    );
  }

  const aisles: string[] = [];
  for (let n = startNum; n <= endNum; n += 1) {
    aisles.push(numberToAisle(n));
  }
  return aisles;
}

/** Count of aisles in inclusive range without allocating the full array. */
export function countAislesInRange(aisleStart: string, aisleEnd: string): number {
  const startNum = aisleToNumber(aisleStart);
  const endNum = aisleToNumber(aisleEnd);
  if (startNum > endNum) {
    throw new ValidationError(
      `aisleStart (${normalizeAisle(aisleStart)}) must be <= aisleEnd (${normalizeAisle(aisleEnd)})`,
    );
  }
  return endNum - startNum + 1;
}
