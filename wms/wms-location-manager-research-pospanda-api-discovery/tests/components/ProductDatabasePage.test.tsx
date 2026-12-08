/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../src/i18n/index.js";
import type { Product } from "../../src/db/types.js";
import type { IpcResult } from "../../src/shared/ipc.js";
import { ProductDatabasePage } from "../../src/ui/ProductDatabasePage";
import type { WarehouseMapClient } from "../../src/ui/wmsApiClient";

afterEach(() => {
  cleanup();
});

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

const sample: Product[] = [
  {
    id: 1,
    reference: "905008",
    barcode: "8053630050084",
    name: "LED A60",
    is_active: 1,
    archived_at: null,
    archived_by: null,
    archive_reason: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
  {
    id: 2,
    reference: "905001",
    barcode: null,
    name: "Other",
    is_active: 1,
    archived_at: null,
    archived_by: null,
    archive_reason: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
];

function createClient(
  overrides: Partial<WarehouseMapClient> = {},
): WarehouseMapClient {
  return {
    listWarehouses: vi.fn(async () => ok([])),
    listAisles: vi.fn(async () => ok([])),
    listZones: vi.fn(async () => ok([])),
    getZoneView: vi.fn(),
    getLocationDetail: vi.fn(),
    searchProducts: vi.fn(async () => ok([])),
    findProductByBarcode: vi.fn(async () => ok(null)),
    listProducts: vi.fn(async () => ok(sample)),
    createProduct: vi.fn(async (input) =>
      ok({
        id: 99,
        reference: input.reference,
        barcode: input.barcode ?? null,
        name: input.name,
        is_active: 1,
        archived_at: null,
        archived_by: null,
        archive_reason: null,
        created_at: "2026-01-02T00:00:00.000Z",
        updated_at: "2026-01-02T00:00:00.000Z",
      }),
    ),
    updateProduct: vi.fn(async (id, input) => {
      const base = sample.find((p) => p.id === id)!;
      return ok({
        ...base,
        reference: input.reference ?? base.reference,
        name: input.name ?? base.name,
        barcode:
          input.barcode !== undefined ? input.barcode : base.barcode,
        updated_at: "2026-01-03T00:00:00.000Z",
      });
    }),
    deleteProduct: vi.fn(async (id) => {
      const base = sample.find((p) => p.id === id)!;
      return ok({
        deleted: true,
        reference: base.reference,
        productLocationsRemoved: 1,
      });
    }),
    runWarehouseAudit: vi.fn(),
    exportWarehouseAuditCsv: vi.fn(),
    estimateLabels: vi.fn(),
    previewLabels: vi.fn(),
    exportLabelsPdf: vi.fn(),
    printLabels: vi.fn(),
    listPrinters: vi.fn(async () => ok([])),
    pickProductImportFile: vi.fn(),
    parseProductImportFile: vi.fn(),
    previewProductImport: vi.fn(),
    commitProductImport: vi.fn(),
    exportProductImportErrors: vi.fn(),
    ...overrides,
  };
}

describe("ProductDatabasePage", () => {
  it("lists products and saves an edit", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<ProductDatabasePage client={client} />, {
      wrapper: I18nProvider,
    });

    await screen.findByText("905008");
    expect(screen.getByText("共 2 个产品")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "905008" }));
    const nameInput = screen.getByDisplayValue("LED A60");
    await user.clear(nameInput);
    await user.type(nameInput, "LED Updated");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(client.updateProduct).toHaveBeenCalledWith(1, {
        reference: "905008",
        name: "LED Updated",
        barcode: "8053630050084",
      });
    });
    await screen.findByText(/已保存产品 905008/);
  });

  it("deletes the selected product after confirm", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const client = createClient({
      listProducts: vi
        .fn()
        .mockResolvedValueOnce(ok(sample))
        .mockResolvedValue(ok(sample.filter((p) => p.id !== 1))),
    });
    render(<ProductDatabasePage client={client} />, {
      wrapper: I18nProvider,
    });
    await screen.findByText("905008");
    await user.click(screen.getByRole("button", { name: "905008" }));
    await user.click(screen.getByRole("button", { name: "删除产品" }));
    await waitFor(() => {
      expect(client.deleteProduct).toHaveBeenCalledWith(1);
    });
    await screen.findByText(/已删除产品 905008/);
    confirmSpy.mockRestore();
  });

  it("filters by reference", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<ProductDatabasePage client={client} />, {
      wrapper: I18nProvider,
    });
    await screen.findByText("905001");

    const search = screen.getByPlaceholderText(/货号/);
    await user.type(search, "905008");
    expect(screen.getByText("905008")).toBeTruthy();
    expect(screen.queryByText("905001")).toBeNull();
  });

  it("enables batch print after selecting products", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<ProductDatabasePage client={client} />, {
      wrapper: I18nProvider,
    });
    await screen.findByText("905008");

    const printBtn = screen.getByRole("button", {
      name: /打印货位标签/,
    }) as HTMLButtonElement;
    expect(printBtn.disabled).toBe(true);

    await user.click(screen.getByLabelText("选择 905008"));
    await user.click(screen.getByLabelText("选择 905001"));
    expect(printBtn.disabled).toBe(false);
    expect(printBtn.textContent).toContain("2");
  });
});
