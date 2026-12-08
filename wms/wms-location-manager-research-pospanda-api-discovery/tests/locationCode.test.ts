import { describe, expect, it } from "vitest";
import {
  buildLocationCode,
  buildLocationCodeFromParts,
  formatCoordPart,
} from "../src/db/locationCode.js";
import { ValidationError } from "../src/db/validation.js";

describe("formatCoordPart", () => {
  it("pads single-digit values to 2 digits", () => {
    expect(formatCoordPart(1)).toBe("01");
    expect(formatCoordPart(5)).toBe("05");
    expect(formatCoordPart(9)).toBe("09");
  });

  it("keeps multi-digit values without truncation", () => {
    expect(formatCoordPart(10)).toBe("10");
    expect(formatCoordPart(12)).toBe("12");
    expect(formatCoordPart(15)).toBe("15");
  });

  it("rejects non-positive values", () => {
    expect(() => formatCoordPart(0)).toThrow();
    expect(() => formatCoordPart(-1)).toThrow();
    expect(() => formatCoordPart(1.5)).toThrow();
  });
});

describe("buildLocationCode", () => {
  it("builds D-02-03-05 from mixed-case aisle and numeric parts", () => {
    expect(buildLocationCode("d", 2, 3, 5)).toBe("D-02-03-05");
    expect(buildLocationCode("D", 2, 3, 5)).toBe("D-02-03-05");
  });

  it("supports multi-letter aisles for future expansion", () => {
    expect(buildLocationCode("AA", 1, 1, 1)).toBe("AA-01-01-01");
    expect(buildLocationCode("g", 12, 8, 15)).toBe("G-12-08-15");
  });

  it("is the only concatenation path used by FromParts helper", () => {
    expect(
      buildLocationCodeFromParts({
        aisle: "B",
        zone: 6,
        level: 5,
        position: 8,
      }),
    ).toBe("B-06-05-08");
  });

  it("rejects invalid parts via shared validation", () => {
    expect(() => buildLocationCode("", 1, 1, 1)).toThrow(ValidationError);
    expect(() => buildLocationCode("1", 1, 1, 1)).toThrow(ValidationError);
    expect(() => buildLocationCode("A", 0, 1, 1)).toThrow(ValidationError);
  });
});
