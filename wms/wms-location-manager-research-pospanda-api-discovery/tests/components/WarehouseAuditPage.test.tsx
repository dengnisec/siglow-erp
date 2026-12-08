/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../src/i18n/index.js";
import type { IpcResult } from "../../src/shared/ipc.js";
import type { WarehouseAuditResult } from "../../src/services/audit/auditTypes.js";
import { WarehouseAuditPage } from "../../src/ui/WarehouseAuditPage";
import type { WarehouseMapClient } from "../../src/ui/wmsApiClient";

afterEach(() => {
  cleanup();
});

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function sampleResult(): WarehouseAuditResult {
  return {
    runId: "run-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    durationMs: 10,
    checkedRuleIds: ["PRODUCT_WITHOUT_LOCATION", "ZERO_QUANTITY_PRODUCT_LOCATION"],
    skippedRuleIds: [],
    scope: "all_warehouses",
    summary: {
      totalIssues: 2,
      critical: 0,
      error: 0,
      warning: 1,
      info: 1,
      truncated: false,
      maxIssues: 10000,
    },
    issues: [
      {
        id: "a",
        ruleId: "PRODUCT_WITHOUT_LOCATION",
        severity: "warning",
        title: "产品未分配货位",
        message: "产品存在，但未分配货位",
        reference: "905050",
        barcode: "8053630050050",
        productName: "未分配灯",
        navigationTarget: {
          type: "product",
          productId: 1,
          reference: "905050",
        },
      },
      {
        id: "b",
        ruleId: "ZERO_QUANTITY_PRODUCT_LOCATION",
        severity: "info",
        title: "零库存货位关系",
        message: "零库存",
        warehouseId: 1,
        warehouseCode: "WH1",
        reference: "905060",
        locationCode: "Z-01-01-04",
        aisle: "Z",
        zone: 1,
        locationId: 10,
        quantity: 0,
        navigationTarget: {
          type: "location",
          warehouseId: 1,
          aisle: "Z",
          zone: 1,
          locationId: 10,
        },
      },
    ],
  };
}

function createClient(
  overrides: Partial<WarehouseMapClient> = {},
): WarehouseMapClient {
  return {
    listWarehouses: vi.fn(async () =>
      ok([{ id: 1, code: "WH1", name: "Main" }]),
    ),
    listAisles: vi.fn(),
    listZones: vi.fn(),
    getZoneView: vi.fn(),
    getLocationDetail: vi.fn(),
    searchProducts: vi.fn(),
    findProductByBarcode: vi.fn(),
    listProducts: vi.fn(async () => ok([])),
    createProduct: vi.fn(),
    updateProduct: vi.fn(),
    deleteProduct: vi.fn(),
    runWarehouseAudit: vi.fn(async () => ok(sampleResult())),
    exportWarehouseAuditCsv: vi.fn(async () =>
      ok({ cancelled: false, bytesWritten: 10 }),
    ),
    estimateLabels: vi.fn(),
    previewLabels: vi.fn(),
    exportLabelsPdf: vi.fn(),
    printLabels: vi.fn(),
    listPrinters: vi.fn(),
    pickProductImportFile: vi.fn(),
    parseProductImportFile: vi.fn(),
    previewProductImport: vi.fn(),
    commitProductImport: vi.fn(),
    exportProductImportErrors: vi.fn(),
    ...overrides,
  };
}

describe("WarehouseAuditPage", () => {
  it("shows empty state then summary after run", async () => {
    const user = userEvent.setup();
    const client = createClient();
    const onNavigateToLocation = vi.fn();
    const onNavigateToProduct = vi.fn();
    render(
      <WarehouseAuditPage
        client={client}
        onNavigateToLocation={onNavigateToLocation}
        onNavigateToProduct={onNavigateToProduct}
      />,
      { wrapper: I18nProvider },
    );
    expect(screen.getByText(/尚未运行检查/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "运行检查" }));
    await waitFor(() => {
      expect(screen.getByText(/总计 2/)).toBeTruthy();
    });
    expect(client.runWarehouseAudit).toHaveBeenCalled();
  });

  it("filters by severity and navigates location issues", async () => {
    const user = userEvent.setup();
    const onNavigateToLocation = vi.fn();
    const onNavigateToProduct = vi.fn();
    render(
      <WarehouseAuditPage
        client={createClient()}
        onNavigateToLocation={onNavigateToLocation}
        onNavigateToProduct={onNavigateToProduct}
      />,
      { wrapper: I18nProvider },
    );
    await user.click(screen.getByRole("button", { name: "运行检查" }));
    await screen.findByText(/总计 2/);
    await user.selectOptions(screen.getByLabelText("严重程度"), "info");
    expect(screen.getByText("905060")).toBeTruthy();
    expect(screen.queryByText("905050")).toBeNull();
    const viewButtons = screen.getAllByRole("button", { name: "查看" });
    await user.click(viewButtons[0]!);
    expect(onNavigateToLocation).toHaveBeenCalled();
  });

  it("treats export cancel as non-error", async () => {
    const user = userEvent.setup();
    const client = createClient({
      exportWarehouseAuditCsv: vi.fn(async () => ok({ cancelled: true })),
    });
    render(
      <WarehouseAuditPage
        client={client}
        onNavigateToLocation={vi.fn()}
        onNavigateToProduct={vi.fn()}
      />,
      { wrapper: I18nProvider },
    );
    await user.click(screen.getByRole("button", { name: "运行检查" }));
    await screen.findByText(/总计 2/);
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => {
      expect(client.exportWarehouseAuditCsv).toHaveBeenCalled();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows skipped global rules notice for single-warehouse runs", async () => {
    const user = userEvent.setup();
    const client = createClient({
      runWarehouseAudit: vi.fn(async () =>
        ok({
          ...sampleResult(),
          scope: "single_warehouse" as const,
          warehouseId: 1,
          checkedRuleIds: ["ZERO_QUANTITY_PRODUCT_LOCATION" as const],
          skippedRuleIds: [
            "PRODUCT_WITHOUT_LOCATION" as const,
            "DUPLICATE_PRODUCT_REFERENCE" as const,
            "DUPLICATE_PRODUCT_BARCODE" as const,
            "NON_NORMALIZED_REFERENCE" as const,
            "NON_NORMALIZED_BARCODE" as const,
          ],
          issues: [sampleResult().issues[1]!],
          summary: {
            ...sampleResult().summary,
            totalIssues: 1,
            warning: 0,
          },
        }),
      ),
    });
    render(
      <WarehouseAuditPage
        client={client}
        onNavigateToLocation={vi.fn()}
        onNavigateToProduct={vi.fn()}
      />,
      { wrapper: I18nProvider },
    );
    await waitFor(() => {
      expect(screen.getByLabelText("检查范围")).toBeTruthy();
      expect(
        (screen.getByLabelText("检查范围") as HTMLSelectElement).options.length,
      ).toBeGreaterThan(1);
    });
    await user.selectOptions(screen.getByLabelText("检查范围"), "1");
    await user.click(screen.getByRole("button", { name: "运行检查" }));
    await waitFor(() => {
      expect(
        screen.getByText(/单仓库检查未包含 5 条全局产品主数据规则/),
      ).toBeTruthy();
    });
  });

  it("disables run button while running", async () => {
    let resolveRun: (v: IpcResult<WarehouseAuditResult>) => void = () =>
      undefined;
    const client = createClient({
      runWarehouseAudit: vi.fn(
        () =>
          new Promise<IpcResult<WarehouseAuditResult>>((resolve) => {
            resolveRun = resolve;
          }),
      ),
    });
    const user = userEvent.setup();
    render(
      <WarehouseAuditPage
        client={client}
        onNavigateToLocation={vi.fn()}
        onNavigateToProduct={vi.fn()}
      />,
      { wrapper: I18nProvider },
    );
    const runBtn = screen.getByRole("button", { name: "运行检查" });
    await user.click(runBtn);
    expect(
      (screen.getByRole("button", { name: "检查中…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    resolveRun(ok(sampleResult()));
    await screen.findByText(/总计 2/);
  });
});
