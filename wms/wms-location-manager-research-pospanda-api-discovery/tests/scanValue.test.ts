import { describe, expect, it } from "vitest";
import { scanValueCandidates } from "../src/services/mobile/scanValue.js";

describe("scanValueCandidates", () => {
  it("keeps raw EAN and location compact form", () => {
    expect(scanValueCandidates("8053630050428")).toContain("8053630050428");
    expect(scanValueCandidates("B-16-01-01")).toEqual(
      expect.arrayContaining(["B-16-01-01", "B160101"]),
    );
  });

  it("unwraps GS1 AI 01 GTIN", () => {
    expect(scanValueCandidates("(01)08053630050428")).toEqual(
      expect.arrayContaining(["08053630050428", "8053630050428"]),
    );
    expect(scanValueCandidates("0108053630050428")).toEqual(
      expect.arrayContaining(["08053630050428", "8053630050428"]),
    );
  });
});
