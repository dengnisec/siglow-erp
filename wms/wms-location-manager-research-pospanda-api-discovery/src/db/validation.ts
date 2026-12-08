import type { LocationCoordinates } from "./types.js";

export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR" as const;

  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/** Thrown when a requested row does not exist. */
export class NotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;

  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

/** Thrown when an atomic stock decrease would make quantity negative. */
export class InsufficientStockError extends Error {
  readonly code = "INSUFFICIENT_STOCK" as const;

  constructor(message: string) {
    super(message);
    this.name = "InsufficientStockError";
  }
}

/** Aisle letters only (A–Z). Length is not capped so AA/AB remain valid later. */
const AISLE_PATTERN = /^[A-Z]+$/;

const LOCATION_STATUSES = new Set(["active", "inactive", "blocked"]);

/** Canonical location status whitelist (Stage 1 compatible). */
export const ALLOWED_LOCATION_STATUSES = [
  "active",
  "inactive",
  "blocked",
] as const;

export type AllowedLocationStatus = (typeof ALLOWED_LOCATION_STATUSES)[number];

/**
 * Statuses that should not hold positive stock (Stage 7 audit).
 * Matches Warehouse Map exception occupancy treatment.
 */
export const STOCK_BLOCKING_LOCATION_STATUSES = [
  "inactive",
  "blocked",
] as const;

export function normalizeAisle(aisle: string): string {
  if (typeof aisle !== "string") {
    throw new ValidationError("aisle must be a string");
  }
  const normalized = aisle.trim().toUpperCase();
  if (!normalized) {
    throw new ValidationError("aisle is required");
  }
  if (!AISLE_PATTERN.test(normalized)) {
    throw new ValidationError("aisle must contain only letters A-Z");
  }
  return normalized;
}

export function validatePositiveInt(name: string, value: number): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new ValidationError(`${name} must be a number`);
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer (>= 1)`);
  }
  return value;
}

/**
 * Non-negative integer quantity. Rejects floats — stock is never JS float math.
 */
export function validateNonNegativeInt(name: string, value: number): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new ValidationError(`${name} must be a number`);
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new ValidationError(`${name} must be a non-negative integer (>= 0)`);
  }
  return value;
}

/** Integer delta for atomic stock adjust (may be negative; zero rejected). */
export function validateQuantityDelta(delta: number): number {
  if (typeof delta !== "number" || Number.isNaN(delta)) {
    throw new ValidationError("quantity delta must be a number");
  }
  if (!Number.isInteger(delta)) {
    throw new ValidationError("quantity delta must be an integer");
  }
  if (delta === 0) {
    throw new ValidationError("quantity delta must not be zero");
  }
  return delta;
}

export function validateLocationParts(
  input: LocationCoordinates,
): LocationCoordinates {
  return {
    aisle: normalizeAisle(input.aisle),
    zone: validatePositiveInt("zone", input.zone),
    level: validatePositiveInt("level", input.level),
    position: validatePositiveInt("position", input.position),
  };
}

export function normalizeWarehouseCode(code: string): string {
  if (typeof code !== "string") {
    throw new ValidationError("warehouse code must be a string");
  }
  const normalized = code.trim();
  if (!normalized) {
    throw new ValidationError("warehouse code is required");
  }
  return normalized;
}

export function normalizeWarehouseName(name: string): string {
  if (typeof name !== "string") {
    throw new ValidationError("warehouse name must be a string");
  }
  const normalized = name.trim();
  if (!normalized) {
    throw new ValidationError("warehouse name is required");
  }
  return normalized;
}

export function validateLocationStatus(status: string): string {
  if (!LOCATION_STATUSES.has(status)) {
    throw new ValidationError(
      `status must be one of: ${[...LOCATION_STATUSES].join(", ")}`,
    );
  }
  return status;
}

export function normalizeProductReference(reference: string): string {
  if (typeof reference !== "string") {
    throw new ValidationError("reference must be a string");
  }
  const normalized = reference.trim();
  if (!normalized) {
    throw new ValidationError("reference is required");
  }
  return normalized;
}

export function normalizeProductName(name: string): string {
  if (typeof name !== "string") {
    throw new ValidationError("product name must be a string");
  }
  const normalized = name.trim();
  if (!normalized) {
    throw new ValidationError("product name is required");
  }
  return normalized;
}

/**
 * barcode: trim; empty → NULL. Uniqueness only applies when not null.
 */
export function normalizeBarcode(
  barcode: string | null | undefined,
): string | null {
  if (barcode === null || barcode === undefined) {
    return null;
  }
  if (typeof barcode !== "string") {
    throw new ValidationError("barcode must be a string or null");
  }
  const trimmed = barcode.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * batch_no rules:
 * - trim whitespace
 * - empty string → NULL
 * - case-sensitive (no case folding); "LOT-a" and "LOT-A" are distinct
 */
export function normalizeBatchNo(
  batchNo: string | null | undefined,
): string | null {
  if (batchNo === null || batchNo === undefined) {
    return null;
  }
  if (typeof batchNo !== "string") {
    throw new ValidationError("batch_no must be a string or null");
  }
  const trimmed = batchNo.trim();
  return trimmed === "" ? null : trimmed;
}
