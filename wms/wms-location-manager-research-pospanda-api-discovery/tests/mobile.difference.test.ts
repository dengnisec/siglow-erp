import { describe, expect, it } from "vitest";
import {
  aggregateActualFromEntries,
  computeDifferenceSummary,
  summariesMatch,
} from "../src/services/mobile/MobileDifferenceService.js";

describe("MobileDifferenceService", () => {
  it("EXPECTED_COMPARISON classifications", () => {
    const summary = computeDifferenceSummary({
      comparisonMode: "EXPECTED_COMPARISON",
      expected: [
        { barcode: "A", expectedQuantity: 10 },
        { barcode: "B", expectedQuantity: 5 },
        { barcode: "C", expectedQuantity: 3 },
      ],
      actual: [
        { barcode: "A", actualQuantity: 10 },
        { barcode: "B", actualQuantity: 2 },
        { barcode: "D", actualQuantity: 1 },
      ],
    });
    expect(summary.matchedCount).toBe(1);
    expect(summary.shortageCount).toBe(1);
    expect(summary.missingCount).toBe(1);
    expect(summary.unexpectedCount).toBe(1);
    expect(summary.lines.find((l) => l.barcode === "A")?.difference).toBe(0);
    expect(summary.lines.find((l) => l.barcode === "B")?.difference).toBe(-3);
  });

  it("ACTUAL_ONLY never produces UNEXPECTED", () => {
    const summary = computeDifferenceSummary({
      comparisonMode: "ACTUAL_ONLY",
      expected: [{ barcode: "X", expectedQuantity: 99 }],
      actual: [
        { barcode: "A", actualQuantity: 5 },
        { barcode: "U", actualQuantity: 1, isUnknown: true, tempName: "tmp" },
      ],
    });
    expect(summary.unexpectedCount).toBe(0);
    expect(summary.countedCount).toBe(1);
    expect(summary.unknownCount).toBe(1);
    expect(summary.lines.every((l) => l.kind === "COUNTED" || l.kind === "UNKNOWN")).toBe(
      true,
    );
  });

  it("server recompute match", () => {
    const server = computeDifferenceSummary({
      comparisonMode: "EXPECTED_COMPARISON",
      expected: [{ barcode: "A", expectedQuantity: 10 }],
      actual: [{ barcode: "A", actualQuantity: 8 }],
    });
    const match = summariesMatch(server, {
      matched: 0,
      shortage: 1,
      overage: 0,
      missing: 0,
      unexpected: 0,
      unknown: 0,
      totalDifferenceQty: 2,
      lines: [
        {
          barcode: "A",
          expectedQuantity: 10,
          actualQuantity: 8,
          difference: -2,
        },
      ],
    });
    expect(match.ok).toBe(true);
  });

  it("server recompute mismatch", () => {
    const server = computeDifferenceSummary({
      comparisonMode: "EXPECTED_COMPARISON",
      expected: [{ barcode: "A", expectedQuantity: 10 }],
      actual: [{ barcode: "A", actualQuantity: 8 }],
    });
    const match = summariesMatch(server, {
      matched: 1,
      shortage: 0,
      totalDifferenceQty: 0,
      lines: [{ barcode: "A", actualQuantity: 10, expectedQuantity: 10, difference: 0 }],
    });
    expect(match.ok).toBe(false);
    expect(match.details.length).toBeGreaterThan(0);
  });

  it("checksum stable", () => {
    const a = computeDifferenceSummary({
      comparisonMode: "ACTUAL_ONLY",
      expected: [],
      actual: [{ barcode: "A", actualQuantity: 3 }],
    });
    const b = computeDifferenceSummary({
      comparisonMode: "ACTUAL_ONLY",
      expected: [],
      actual: [{ barcode: "A", actualQuantity: 3 }],
    });
    expect(a.checksum).toBe(b.checksum);
  });

  it("aggregateActualFromEntries skips undone", () => {
    const actual = aggregateActualFromEntries([
      { barcode: "A", quantity: 10 },
      { barcode: "A", quantity: 6 },
      { barcode: "A", quantity: 6, undone: true },
      { barcode: "U", quantity: 2, note: "UNKNOWN_PRODUCT:tmp" },
    ]);
    expect(actual.find((x) => x.barcode === "A")?.actualQuantity).toBe(16);
    expect(actual.find((x) => x.barcode === "U")?.isUnknown).toBe(true);
  });
});
