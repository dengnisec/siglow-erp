import { MAX_QUANTITY_PER_ROW } from "./inventoryImportConstants.js";

/**
 * Parse inventory quantity from a cell string.
 * Accepts only finite positive integers in decimal digit form (optional leading +).
 * Rejects 0, negatives, floats, NaN, Infinity, scientific notation, and non-digits.
 */
export function parseInventoryQuantity(
  raw: string,
): { ok: true; value: number } | { ok: false } {
  const s = raw.trim();
  if (s === "") return { ok: false };
  if (/[eE]/.test(s)) return { ok: false };
  if (!/^\+?\d+$/.test(s)) return { ok: false };
  const n = Number(s);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return { ok: false };
  if (n < 1 || n > MAX_QUANTITY_PER_ROW) return { ok: false };
  return { ok: true, value: n };
}

export function inventoryFileKey(
  reference: string,
  warehouseCode: string,
  locationCode: string,
  batchNo: string | null,
): string {
  return `${reference}\u0000${warehouseCode}\u0000${locationCode}\u0000${batchNo ?? ""}`;
}

export function inventoryStockKey(
  productId: number,
  locationId: number,
  batchNo: string | null,
): string {
  return `${productId}\u0000${locationId}\u0000${batchNo ?? ""}`;
}

/** Safe add for inventory quantities; returns null on overflow past MAX. */
export function safeAddQuantity(a: number, b: number): number | null {
  if (a > MAX_QUANTITY_PER_ROW - b) return null;
  return a + b;
}
