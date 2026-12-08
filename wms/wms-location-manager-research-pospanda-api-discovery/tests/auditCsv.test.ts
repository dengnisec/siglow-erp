import { describe, expect, it } from "vitest";
import {
  buildAuditCsv,
  escapeCsvField,
  parseAuditResultForExport,
} from "../src/services/audit/auditCsv.js";
import { MAX_AUDIT_EXPORT_ISSUES } from "../src/services/audit/auditConstants.js";
import type { WarehouseAuditResult } from "../src/services/audit/auditTypes.js";
import { ValidationError } from "../src/db/validation.js";

function sampleResult(
  overrides: Partial<WarehouseAuditResult> = {},
): WarehouseAuditResult {
  return {
    runId: "audit-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    durationMs: 1000,
    checkedRuleIds: ["PRODUCT_WITHOUT_LOCATION"],
    skippedRuleIds: [],
    scope: "all_warehouses",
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
        reference: "=CMD",
        barcode: "+123",
        productName: '中文, "quoted"\nline',
        locationCode: "-1",
        quantity: 0,
        batchNo: null,
        navigationTarget: { type: "none" },
      },
    ],
    ...overrides,
  };
}

describe("auditCsv", () => {
  it("includes UTF-8 BOM, localized headers, and escapes commas/quotes/newlines", () => {
    const csv = buildAuditCsv(sampleResult());
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("运行ID,检查时间,严重程度");
    expect(csv).toContain("产品未分配货位");
    expect(csv).toContain('"中文, ""quoted""');
    expect(csv).toContain("\nline");
  });

  it("uses Italian headers when language is it-IT", () => {
    const csv = buildAuditCsv(sampleResult(), "it-IT");
    expect(csv).toContain("ID esecuzione,Data controllo,Gravità");
    expect(csv).toContain("Prodotto senza ubicazione");
  });

  it("guards formula injection", () => {
    expect(escapeCsvField("=1+1")).toBe("'=1+1");
    expect(escapeCsvField("+cmd")).toBe("'+cmd");
    expect(escapeCsvField("-1")).toBe("'-1");
    expect(escapeCsvField("@x")).toBe("'@x");
  });

  it("handles null batch and rejects oversized exports", () => {
    const csv = buildAuditCsv(sampleResult());
    expect(csv).toContain(",0,,");
    expect(() =>
      buildAuditCsv(
        sampleResult({
          issues: Array.from({ length: MAX_AUDIT_EXPORT_ISSUES + 1 }, (_, i) => ({
            id: String(i),
            ruleId: "PRODUCT_WITHOUT_LOCATION",
            severity: "warning",
            title: "t",
            message: "m",
            navigationTarget: { type: "none" as const },
          })),
        }),
      ),
    ).toThrow(ValidationError);
  });

  it("parseAuditResultForExport validates shape", () => {
    expect(() => parseAuditResultForExport(null)).toThrow(ValidationError);
    const parsed = parseAuditResultForExport(sampleResult());
    expect(parsed.runId).toBe("audit-1");
    expect(parsed.issues).toHaveLength(1);
  });
});
