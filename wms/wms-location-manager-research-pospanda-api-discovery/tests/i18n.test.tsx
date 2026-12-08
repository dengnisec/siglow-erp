/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  I18nProvider,
  resolveDefaultLanguage,
  translate,
  LANGUAGE_STORAGE_KEY,
} from "../src/i18n/index.js";
import { useTranslation } from "../src/i18n/useTranslation.js";
import { buildAuditCsv } from "../src/services/audit/auditCsv.js";
import type { WarehouseAuditResult } from "../src/services/audit/auditTypes.js";
import { renderLabelHtml, extractEmbeddedLabelFragment } from "../src/services/printing/labelTemplates.js";
import type { LocationLabelData } from "../src/services/printing/labelTypes.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function Probe() {
  const { t, language, setLanguage } = useTranslation();
  return (
    <div>
      <span data-testid="lang">{language}</span>
      <span data-testid="nav">{t("app.navMap")}</span>
      <span data-testid="missing">{t("does.not.exist")}</span>
      <button type="button" onClick={() => setLanguage("it-IT")}>
        it
      </button>
      <button type="button" onClick={() => setLanguage("zh-CN")}>
        zh
      </button>
    </div>
  );
}

describe("i18n core", () => {
  it("defaults to it-IT for Italian system locales", () => {
    expect(resolveDefaultLanguage("it")).toBe("it-IT");
    expect(resolveDefaultLanguage("it-IT")).toBe("it-IT");
    expect(resolveDefaultLanguage("it_IT")).toBe("it-IT");
    expect(resolveDefaultLanguage("zh-CN")).toBe("zh-CN");
    expect(resolveDefaultLanguage("en-US")).toBe("zh-CN");
  });

  it("translates known keys and falls back safely for missing keys", () => {
    expect(translate("zh-CN", "app.navMap")).toBe("仓库地图");
    expect(translate("it-IT", "app.navMap")).toBe("Mappa magazzino");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(translate("zh-CN", "missing.key.path")).toBe("missing.key.path");
    expect(warn).toHaveBeenCalled();
  });

  it("persists language and re-renders React on switch", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLanguage="zh-CN">
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId("lang").textContent).toBe("zh-CN");
    expect(screen.getByTestId("nav").textContent).toBe("仓库地图");

    await user.click(screen.getByRole("button", { name: "it" }));
    expect(screen.getByTestId("lang").textContent).toBe("it-IT");
    expect(screen.getByTestId("nav").textContent).toBe("Mappa magazzino");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("it-IT");

    await user.click(screen.getByRole("button", { name: "zh" }));
    expect(screen.getByTestId("nav").textContent).toBe("仓库地图");
  });

  it("restores stored language on provider init", () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "it-IT");
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId("lang").textContent).toBe("it-IT");
    expect(screen.getByTestId("nav").textContent).toBe("Mappa magazzino");
  });

  it("localizes audit CSV headers and rule titles", () => {
    const result: WarehouseAuditResult = {
      runId: "r1",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:01.000Z",
      durationMs: 1,
      scope: "all_warehouses",
      checkedRuleIds: ["PRODUCT_WITHOUT_LOCATION"],
      skippedRuleIds: [],
      summary: {
        totalIssues: 1,
        critical: 0,
        error: 0,
        warning: 1,
        info: 0,
        truncated: false,
        maxIssues: 10000,
      },
      issues: [
        {
          id: "1",
          ruleId: "PRODUCT_WITHOUT_LOCATION",
          severity: "warning",
          title: "产品未分配货位",
          message: "产品存在，但未分配货位",
          reference: "905050",
          navigationTarget: { type: "none" },
        },
      ],
    };
    const zh = buildAuditCsv(result, "zh-CN");
    const it = buildAuditCsv(result, "it-IT");
    expect(zh).toContain("仓库代码");
    expect(zh).toContain("产品未分配货位");
    expect(it).toContain("Codice magazzino");
    expect(it).toContain("Prodotto senza ubicazione");
  });

  it("localizes printed label chrome", () => {
    const label: LocationLabelData = {
      type: "location",
      locationId: 1,
      warehouseCode: "WH1",
      warehouseName: "One",
      locationCode: "Z-01-01-01",
      aisle: "Z",
      zone: 1,
      level: 1,
      position: 1,
    };
    const size = {
      widthMm: 100,
      heightMm: 50,
      orientation: "portrait" as const,
      marginMm: 2,
    };
    const zh = renderLabelHtml(label, size, null, "<svg/>", "zh-CN");
    const it = renderLabelHtml(label, size, null, "<svg/>", "it-IT");
    expect(zh.html).toContain("通道 Z");
    expect(it.html).toContain("Corsia Z");
  });

  it("strips document rules when embedding labels into sheet slots", () => {
    const label: LocationLabelData = {
      type: "location",
      locationId: 1,
      warehouseCode: "WH1",
      warehouseName: "One",
      locationCode: "Z-01-01-01",
      aisle: "Z",
      zone: 1,
      level: 1,
      position: 1,
    };
    const size = {
      widthMm: 70,
      heightMm: 37,
      orientation: "portrait" as const,
      marginMm: 1,
    };
    const full = renderLabelHtml(label, size, null, "<svg/>", "zh-CN");
    const { style, body } = extractEmbeddedLabelFragment(full.html);
    expect(style).not.toMatch(/@page/i);
    expect(style).not.toMatch(/html\s*,\s*body/i);
    expect(style).toMatch(/width:\s*100%/);
    expect(style).toMatch(/height:\s*100%/);
    expect(body).toContain("Z-01-01-01");
  });
});
