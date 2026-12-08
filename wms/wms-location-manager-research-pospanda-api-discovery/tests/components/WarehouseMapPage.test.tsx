/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../src/i18n/index.js";
import { OccupancyStatus } from "../../src/shared/occupancy.js";
import type { IpcResult } from "../../src/shared/ipc.js";
import type {
  WarehouseMapLocationDetail,
  WarehouseMapWarehouse,
  WarehouseMapZoneView,
} from "../../src/services/warehouseMapTypes.js";
import { WarehouseMapPage } from "../../src/ui/WarehouseMapPage";
import type { WarehouseMapClient } from "../../src/ui/wmsApiClient";

afterEach(() => {
  cleanup();
});

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function buildView(): WarehouseMapZoneView {
  return {
    warehouse: { id: 1, code: "WH1", name: "Main" },
    aisle: "A",
    zone: 1,
    positionColumns: [1, 2],
    levels: [
      {
        level: 2,
        positions: [
          {
            locationId: 10,
            locationCode: "A-01-02-01",
            aisle: "A",
            zone: 1,
            level: 2,
            position: 1,
            status: "active",
            structureKind: "none",
            totalQuantity: 3,
            productCount: 1,
            occupancyStatus: OccupancyStatus.OCCUPIED,
          },
        ],
      },
      {
        level: 1,
        positions: [
          {
            locationId: 11,
            locationCode: "A-01-01-01",
            aisle: "A",
            zone: 1,
            level: 1,
            position: 1,
            status: "active",
            structureKind: "none",
            totalQuantity: 0,
            productCount: 0,
            occupancyStatus: OccupancyStatus.EMPTY,
          },
        ],
      },
    ],
    stats: {
      totalLocations: 2,
      emptyLocations: 1,
      occupiedLocations: 1,
      exceptionLocations: 0,
    },
  };
}

function createClient(
  overrides: Partial<WarehouseMapClient> = {},
): WarehouseMapClient {
  const warehouses: WarehouseMapWarehouse[] = [
    { id: 1, code: "WH1", name: "Main" },
  ];
  return {
    listWarehouses: vi.fn(async () => ok(warehouses)),
    listAisles: vi.fn(async () => ok(["Z", "AA"])),
    listZones: vi.fn(async () => ok([1, 2])),
    getZoneView: vi.fn(async () => ok(buildView())),
    getLocationDetail: vi.fn(async () =>
      ok({
        locationId: 10,
        locationCode: "A-01-02-01",
        aisle: "A",
        zone: 1,
        level: 2,
        position: 1,
        status: "active",
        structureKind: "none",
        occupancyStatus: OccupancyStatus.OCCUPIED,
        totalQuantity: 3,
        productCount: 1,
        lines: [
          {
            productLocationId: 1,
            productId: 1,
            reference: "905001",
            barcode: "111",
            name: "Widget",
            quantity: 3,
            batchNo: null,
            batchLabel: "无批次",
          },
        ],
      } satisfies WarehouseMapLocationDetail),
    ),
    searchProducts: vi.fn(async () => ok([])),
    findProductByBarcode: vi.fn(async () => ok(null)),
    listProducts: vi.fn(async () => ok([])),
    createProduct: vi.fn(),
    updateProduct: vi.fn(),
    deleteProduct: vi.fn(),
    runWarehouseAudit: vi.fn(async () =>
      ok({
        runId: "x",
        startedAt: "",
        completedAt: "",
        durationMs: 0,
        checkedRuleIds: [],
        skippedRuleIds: [],
        scope: "all_warehouses" as const,
        summary: {
          totalIssues: 0,
          critical: 0,
          error: 0,
          warning: 0,
          info: 0,
          truncated: false,
          maxIssues: 10000,
        },
        issues: [],
      }),
    ),
    exportWarehouseAuditCsv: vi.fn(async () => ok({ cancelled: true })),
    estimateLabels: vi.fn(async () =>
      ok({
        selectedLocationCount: 0,
        labelCount: 0,
        pageCount: 0,
        skippedCount: 0,
        warnings: [],
      }),
    ),
    previewLabels: vi.fn(),
    exportLabelsPdf: vi.fn(async () => ok({ cancelled: true })),
    printLabels: vi.fn(async () => ok({ cancelled: true })),
    listPrinters: vi.fn(async () => ok([])),
    pickProductImportFile: vi.fn(),
    parseProductImportFile: vi.fn(),
    previewProductImport: vi.fn(),
    commitProductImport: vi.fn(),
    exportProductImportErrors: vi.fn(),
    ...overrides,
  };
}

describe("WarehouseMapPage", () => {
  it("shows loading then renders map cells", async () => {
    const client = createClient();
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    expect(screen.getByText(/加载中/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByLabelText(/A-01-02-01/)).toBeTruthy();
    });
    expect(document.querySelector(".map-stats__value")?.textContent).toBe("2");
  });

  it("shows empty warehouse state", async () => {
    const client = createClient({
      listWarehouses: vi.fn(async () => ok([])),
    });
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    await waitFor(() => {
      expect(screen.getByText(/当前没有仓库/)).toBeTruthy();
    });
  });

  it("does not make absent coordinates activatable", async () => {
    const client = createClient();
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    await waitFor(() => screen.getByLabelText(/A-01-02-01/));
    const absent = document.querySelectorAll(".map-cell--absent");
    expect(absent.length).toBeGreaterThan(0);
    for (const node of absent) {
      expect(node.tagName).not.toBe("BUTTON");
    }
  });

  it("opens detail when a location is clicked", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    const cell = await screen.findByLabelText(/A-01-02-01/);
    await user.click(cell);
    await waitFor(() => {
      expect(screen.getByText("905001")).toBeTruthy();
      expect(screen.getByText("无批次")).toBeTruthy();
    });
  });

  it("supports keyboard activation of a location cell", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    const cell = await screen.findByLabelText(/A-01-01-01/);
    cell.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(client.getLocationDetail).toHaveBeenCalled();
    });
  });

  it("shows user-facing error without raw db text", async () => {
    const client = createClient({
      getZoneView: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: "DATABASE_ERROR" as const,
          message: "Database operation failed. Please try again.",
        },
      })),
    });
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("数据库操作失败");
      expect(alert.textContent).not.toContain("SQLITE");
    });
  });

  it("reloads aisles when warehouse changes", async () => {
    const user = userEvent.setup();
    const client = createClient({
      listWarehouses: vi.fn(async () =>
        ok([
          { id: 1, code: "WH1", name: "Main" },
          { id: 2, code: "WH2", name: "Second" },
        ]),
      ),
    });
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    await screen.findByLabelText(/A-01-02-01/);
    await user.selectOptions(screen.getByLabelText("仓库"), "2");
    await waitFor(() => {
      expect(client.listAisles).toHaveBeenCalledWith(2);
    });
  });

  it("fires click handler via Space on focused button", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    const cell = await screen.findByLabelText(/A-01-02-01/);
    cell.focus();
    await user.keyboard(" ");
    await waitFor(() => {
      expect(client.getLocationDetail).toHaveBeenCalledWith(10);
    });
  });

  it("locates a product in another aisle without false missing error", async () => {
    const user = userEvent.setup();
    const viewA: WarehouseMapZoneView = {
      ...buildView(),
      aisle: "A",
      zone: 1,
    };
    const viewD: WarehouseMapZoneView = {
      warehouse: { id: 1, code: "WH1", name: "Main" },
      aisle: "D",
      zone: 2,
      positionColumns: [2],
      levels: [
        {
          level: 1,
          positions: [
            {
              locationId: 3139,
              locationCode: "D-02-01-02",
              aisle: "D",
              zone: 2,
              level: 1,
              position: 2,
              status: "active",
              structureKind: "none",
              totalQuantity: 1000,
              productCount: 1,
              occupancyStatus: OccupancyStatus.OCCUPIED,
            },
          ],
        },
      ],
      stats: {
        totalLocations: 1,
        emptyLocations: 0,
        occupiedLocations: 1,
        exceptionLocations: 0,
      },
    };
    const client = createClient({
      listAisles: vi.fn(async () => ok(["A", "D"])),
      listZones: vi.fn(async (_wh, aisle) =>
        ok(aisle === "D" ? [1, 2] : [1]),
      ),
      getZoneView: vi.fn(async (_wh, aisle, zone) => {
        if (aisle === "D" && zone === 2) return ok(viewD);
        return ok(viewA);
      }),
      searchProducts: vi.fn(async () =>
        ok([
          {
            productId: 16,
            reference: "905008",
            barcode: "8053630050084",
            name: "LED",
            totalQuantity: 1000,
            locationCount: 1,
            locations: [
              {
                locationId: 3139,
                warehouseId: 1,
                warehouseCode: "WH1",
                warehouseName: "Main",
                locationCode: "D-02-01-02",
                aisle: "D",
                zone: 2,
                level: 1,
                position: 2,
                quantity: 1000,
                batchCount: 1,
              },
            ],
          },
        ]),
      ),
      getLocationDetail: vi.fn(async () =>
        ok({
          locationId: 3139,
          locationCode: "D-02-01-02",
          aisle: "D",
          zone: 2,
          level: 1,
          position: 2,
          status: "active",
          structureKind: "none",
          occupancyStatus: OccupancyStatus.OCCUPIED,
          totalQuantity: 1000,
          productCount: 1,
          lines: [
            {
              productLocationId: 1,
              productId: 16,
              reference: "905008",
              barcode: "8053630050084",
              name: "LED",
              quantity: 1000,
              batchNo: null,
              batchLabel: "无批次",
            },
          ],
        } satisfies WarehouseMapLocationDetail),
      ),
    });

    render(<WarehouseMapPage client={client} />, { wrapper: I18nProvider });
    await screen.findByLabelText(/A-01-02-01/);

    const input = screen.getByPlaceholderText(/货号.*条码/);
    await user.type(input, "905008");
    await waitFor(() => {
      expect(client.searchProducts).toHaveBeenCalled();
    });
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(screen.getByLabelText(/D-02-01-02/)).toBeTruthy();
    });
    expect(screen.queryByText(/目标货位已不存在/)).toBeNull();
    expect(
      (screen.getByLabelText("通道") as HTMLSelectElement).value,
    ).toBe("D");
    expect(
      (screen.getByLabelText("区") as HTMLSelectElement).value,
    ).toBe("2");
    await waitFor(() => {
      expect(client.getLocationDetail).toHaveBeenCalledWith(3139);
    });
  });
});
