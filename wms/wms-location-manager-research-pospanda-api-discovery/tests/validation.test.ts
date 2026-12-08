import { describe, expect, it } from "vitest";
import {
  normalizeAisle,
  normalizeBarcode,
  normalizeBatchNo,
  validateLocationParts,
  validateLocationStatus,
  validateNonNegativeInt,
  validatePositiveInt,
  ValidationError,
} from "../src/db/validation.js";

describe("normalizeAisle", () => {
  it("trims and uppercases", () => {
    expect(normalizeAisle("  ab ")).toBe("AB");
  });

  it("rejects empty, digits, and symbols", () => {
    expect(() => normalizeAisle("")).toThrow(ValidationError);
    expect(() => normalizeAisle("   ")).toThrow(ValidationError);
    expect(() => normalizeAisle("A1")).toThrow(ValidationError);
    expect(() => normalizeAisle("A-")).toThrow(ValidationError);
  });
});

describe("validatePositiveInt", () => {
  it("accepts integers >= 1", () => {
    expect(validatePositiveInt("zone", 1)).toBe(1);
    expect(validatePositiveInt("zone", 99)).toBe(99);
  });

  it("rejects zero, negative, float, NaN", () => {
    expect(() => validatePositiveInt("zone", 0)).toThrow(ValidationError);
    expect(() => validatePositiveInt("level", -3)).toThrow(ValidationError);
    expect(() => validatePositiveInt("position", 1.2)).toThrow(ValidationError);
    expect(() => validatePositiveInt("zone", Number.NaN)).toThrow(
      ValidationError,
    );
  });
});

describe("validateLocationParts", () => {
  it("returns normalized coordinates", () => {
    expect(
      validateLocationParts({ aisle: "c", zone: 2, level: 3, position: 5 }),
    ).toEqual({ aisle: "C", zone: 2, level: 3, position: 5 });
  });
});

describe("validateLocationStatus", () => {
  it("accepts known statuses", () => {
    expect(validateLocationStatus("active")).toBe("active");
    expect(validateLocationStatus("blocked")).toBe("blocked");
  });

  it("rejects unknown status", () => {
    expect(() => validateLocationStatus("mystery")).toThrow(ValidationError);
  });
});

describe("normalizeBatchNo", () => {
  it("trims and converts empty to null without changing case", () => {
    expect(normalizeBatchNo("  AbC  ")).toBe("AbC");
    expect(normalizeBatchNo("")).toBeNull();
    expect(normalizeBatchNo("   ")).toBeNull();
    expect(normalizeBatchNo(null)).toBeNull();
  });
});

describe("normalizeBarcode", () => {
  it("trims and converts empty to null", () => {
    expect(normalizeBarcode(" 123 ")).toBe("123");
    expect(normalizeBarcode("")).toBeNull();
    expect(normalizeBarcode(undefined)).toBeNull();
  });
});

describe("validateNonNegativeInt", () => {
  it("accepts zero and positive integers only", () => {
    expect(validateNonNegativeInt("quantity", 0)).toBe(0);
    expect(validateNonNegativeInt("quantity", 8)).toBe(8);
    expect(() => validateNonNegativeInt("quantity", -1)).toThrow(
      ValidationError,
    );
    expect(() => validateNonNegativeInt("quantity", 1.1)).toThrow(
      ValidationError,
    );
  });
});
