import { describe, expect, it } from "vitest";
import {
  generateCode128Svg,
  generateLocationQrSvg,
} from "../src/services/printing/barcodeQr.js";

describe("barcodeQr (no jsdom)", () => {
  it("generates Code128 SVG without jsdom", () => {
    const svg = generateCode128Svg("LOC-A-01");
    expect(svg).toContain("<svg");
    expect(svg).toContain("<rect");
    expect(svg.toLowerCase()).toContain("xmlns");
  });

  it("rejects empty Code128 value", () => {
    expect(() => generateCode128Svg("")).toThrow(/non-empty/i);
  });

  it("generates QR SVG", async () => {
    const svg = await generateLocationQrSvg("LOC-A-01");
    expect(svg).toContain("<svg");
  });
});
