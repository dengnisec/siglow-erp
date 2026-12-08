import { describe, expect, it } from "vitest";
import { translate } from "../src/i18n/translate.js";
import { translateCode } from "../src/i18n/translateCode.js";
import type { TranslateParams } from "../src/i18n/types.js";

const tZh = (key: string, params?: TranslateParams) =>
  translate("zh-CN", key, params);
const tIt = (key: string, params?: TranslateParams) =>
  translate("it-IT", key, params);

describe("Phase 3 renderer i18n wiring", () => {
  it("translates shipment missing qty", () => {
    expect(tZh("shipment.missingQty", { qty: 3 })).toBe("缺 3");
    expect(tIt("shipment.missingQty", { qty: 3 })).toBe("Mancano 3");
  });

  it("translates sheet per-page suffix", () => {
    expect(tZh("print.perPageSuffix")).toBe("/页");
    expect(tIt("print.perPageSuffix")).toBe("/pagina");
  });

  it("translates mobile count statuses (not raw codes)", () => {
    expect(translateCode(tZh, "mobileCount.statusValues", "IMPORTED")).toBe(
      "已导入",
    );
    expect(translateCode(tIt, "mobileCount.statusValues", "COMPLETED")).toBe(
      "Completato",
    );
    expect(translateCode(tZh, "mobileCount.statusValues", "IMPORTED")).not.toBe(
      "IMPORTED",
    );
  });

  it("translates ERP file statuses", () => {
    expect(
      translateCode(tZh, "inventoryAudit.erpSync.fileStatusValues", "discovered"),
    ).toBe("已发现");
    expect(
      translateCode(tIt, "inventoryAudit.erpSync.fileStatusValues", "conflict"),
    ).toBe("Conflitto");
  });

  it("translates cycle count modes", () => {
    expect(tZh("cycleCount.mode.BLIND")).toBe("盲盘");
    expect(tIt("cycleCount.mode.OPEN")).toBe("Aperto");
  });

  it("uses bilingual common.errors fallbacks instead of English", () => {
    expect(tZh("common.errors.exportFailed")).toBe("导出失败");
    expect(tIt("common.errors.previewFailed")).toBe("Anteprima non riuscita");
    expect(tZh("common.errors.exportFailed")).not.toMatch(/failed/i);
  });

  it("translates allocation strategy codes", () => {
    expect(
      translateCode(tZh, "outboundCore.allocation.strategies", "COMPOSITE"),
    ).toContain("综合");
    expect(
      translateCode(tIt, "outboundCore.routing.strategies", "ZONE_AISLE"),
    ).not.toBe("ZONE_AISLE");
  });
});
