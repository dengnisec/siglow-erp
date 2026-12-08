import { describe, expect, it } from "vitest";
import { ValidationError } from "../src/db/validation.js";
import {
  aisleToNumber,
  countAislesInRange,
  expandAisleRange,
  numberToAisle,
} from "../src/services/aisleSequence.js";

describe("aisleToNumber / numberToAisle", () => {
  it("maps single letters A–Z", () => {
    expect(aisleToNumber("A")).toBe(1);
    expect(aisleToNumber("Z")).toBe(26);
    expect(numberToAisle(1)).toBe("A");
    expect(numberToAisle(26)).toBe("Z");
  });

  it("maps Excel-style multi-letter aisles", () => {
    expect(aisleToNumber("AA")).toBe(27);
    expect(aisleToNumber("AB")).toBe(28);
    expect(aisleToNumber("AZ")).toBe(52);
    expect(aisleToNumber("BA")).toBe(53);
    expect(aisleToNumber("BC")).toBe(55);
    expect(numberToAisle(27)).toBe("AA");
    expect(numberToAisle(28)).toBe("AB");
    expect(numberToAisle(52)).toBe("AZ");
    expect(numberToAisle(55)).toBe("BC");
  });

  it("normalizes trim and case before conversion", () => {
    expect(aisleToNumber("  ab ")).toBe(28);
    expect(numberToAisle(aisleToNumber("y"))).toBe("Y");
  });

  it("round-trips for a wide numeric range", () => {
    for (let n = 1; n <= 2000; n += 1) {
      const aisle = numberToAisle(n);
      expect(aisleToNumber(aisle)).toBe(n);
      expect(numberToAisle(aisleToNumber(aisle))).toBe(aisle);
    }
  });

  it("rejects invalid aisle numbers and labels", () => {
    expect(() => numberToAisle(0)).toThrow(ValidationError);
    expect(() => numberToAisle(-1)).toThrow(ValidationError);
    expect(() => numberToAisle(1.5)).toThrow(ValidationError);
    expect(() => aisleToNumber("")).toThrow(ValidationError);
    expect(() => aisleToNumber("A1")).toThrow(ValidationError);
  });
});

describe("expandAisleRange", () => {
  it("expands A → D", () => {
    expect(expandAisleRange("A", "D")).toEqual(["A", "B", "C", "D"]);
  });

  it("expands Y → AB", () => {
    expect(expandAisleRange("Y", "AB")).toEqual([
      "Y",
      "Z",
      "AA",
      "AB",
    ]);
  });

  it("expands Z → AA", () => {
    expect(expandAisleRange("Z", "AA")).toEqual(["Z", "AA"]);
  });

  it("expands AA → AD", () => {
    expect(expandAisleRange("AA", "AD")).toEqual([
      "AA",
      "AB",
      "AC",
      "AD",
    ]);
  });

  it("expands AZ → BC", () => {
    expect(expandAisleRange("AZ", "BC")).toEqual([
      "AZ",
      "BA",
      "BB",
      "BC",
    ]);
  });

  it("rejects start > end", () => {
    expect(() => expandAisleRange("C", "A")).toThrow(ValidationError);
    expect(() => countAislesInRange("AB", "AA")).toThrow(ValidationError);
  });

  it("counts without requiring ASCII single-char loops", () => {
    expect(countAislesInRange("A", "F")).toBe(6);
    expect(countAislesInRange("Y", "AB")).toBe(4);
  });
});
