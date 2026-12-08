import { describe, expect, it } from "vitest";
import { ValidationError } from "../src/db/index.js";
import { computeUnitsPerMeter } from "../src/services/warehouseFloorMap/index.js";

describe("computeUnitsPerMeter", () => {
  it("computes units-per-meter from two axis-aligned points", () => {
    const result = computeUnitsPerMeter({ x: 0, y: 0 }, { x: 200, y: 0 }, 10);
    expect(result).toBeCloseTo(20);
  });

  it("computes units-per-meter from two diagonal points via Euclidean distance", () => {
    const result = computeUnitsPerMeter({ x: 0, y: 0 }, { x: 3, y: 4 }, 5);
    expect(result).toBeCloseTo(1);
  });

  it("rejects a non-positive real distance", () => {
    expect(() => computeUnitsPerMeter({ x: 0, y: 0 }, { x: 10, y: 0 }, 0)).toThrow(ValidationError);
    expect(() => computeUnitsPerMeter({ x: 0, y: 0 }, { x: 10, y: 0 }, -5)).toThrow(ValidationError);
  });

  it("rejects identical calibration points", () => {
    expect(() => computeUnitsPerMeter({ x: 5, y: 5 }, { x: 5, y: 5 }, 10)).toThrow(ValidationError);
  });
});
