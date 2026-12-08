/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductSearchResult } from "../src/services/productSearchTypes.js";
import type { IpcResult } from "../src/shared/ipc.js";
import { MAX_SCAN_HISTORY } from "../src/services/scannerConstants.js";
import { useBarcodeScanWorkflow } from "../src/ui/useBarcodeScanWorkflow";
import type { WarehouseMapClient } from "../src/ui/wmsApiClient";

afterEach(() => {
  cleanup();
});

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function loc(
  overrides: Partial<ProductSearchResult["locations"][number]> = {},
): ProductSearchResult["locations"][number] {
  return {
    locationId: 1,
    warehouseId: 1,
    warehouseCode: "WH1",
    warehouseName: "Main",
    locationCode: "Z-01-02-01",
    aisle: "Z",
    zone: 1,
    level: 2,
    position: 1,
    quantity: 5,
    batchCount: 1,
    ...overrides,
  };
}

function product(
  overrides: Partial<ProductSearchResult> & Pick<ProductSearchResult, "barcode">,
): ProductSearchResult {
  const locations = overrides.locations ?? [loc()];
  return {
    productId: 1,
    reference: "905001",
    name: "球泡灯A60",
    totalQuantity: locations.reduce((s, l) => s + l.quantity, 0),
    locationCount: locations.length,
    ...overrides,
    locations,
  };
}

function createClient(
  findImpl: (
    barcode: string,
  ) => Promise<IpcResult<ProductSearchResult | null>>,
): WarehouseMapClient {
  return {
    listWarehouses: vi.fn(),
    listAisles: vi.fn(),
    listZones: vi.fn(),
    getZoneView: vi.fn(),
    getLocationDetail: vi.fn(),
    searchProducts: vi.fn(),
    findProductByBarcode: vi.fn(findImpl),
    listProducts: vi.fn(),
    createProduct: vi.fn(),
    updateProduct: vi.fn(),
    deleteProduct: vi.fn(),
    runWarehouseAudit: vi.fn(),
    exportWarehouseAuditCsv: vi.fn(),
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
  };
}

describe("useBarcodeScanWorkflow", () => {
  it("exact barcode lookup + single location auto-navigate", async () => {
    const navigateTo = vi.fn();
    const onLocateStarted = vi.fn();
    const client = createClient(async () =>
      ok(product({ barcode: "8053630050015" })),
    );
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo,
        cancelNavigation: vi.fn(),
        onLocateStarted,
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("8053630050015");
    });

    expect(client.findProductByBarcode).toHaveBeenCalledWith("8053630050015");
    expect(client.searchProducts).not.toHaveBeenCalled();
    expect(onLocateStarted).toHaveBeenCalledWith("scanner");
    expect(navigateTo).toHaveBeenCalledTimes(1);
    expect(result.current.history[0]?.status).toBe("success");
  });

  it("shows multiple locations without auto-picking first", async () => {
    const navigateTo = vi.fn();
    const client = createClient(async () =>
      ok(
        product({
          barcode: "8053630050020",
          locations: [
            loc({ locationId: 1, locationCode: "Z-01-02-01", quantity: 1 }),
            loc({
              locationId: 2,
              locationCode: "AB-02-01-02",
              aisle: "AB",
              zone: 2,
              quantity: 4,
            }),
          ],
        }),
      ),
    );
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo,
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("8053630050020");
    });

    expect(result.current.state).toBe("multiple_locations");
    expect(navigateTo).not.toHaveBeenCalled();
    expect(result.current.activeProduct?.locationCount).toBe(2);
  });

  it("unassigned product is not an error", async () => {
    const client = createClient(async () =>
      ok(
        product({
          barcode: "8053630050050",
          locations: [],
          locationCount: 0,
          totalQuantity: 0,
        }),
      ),
    );
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo: vi.fn(),
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("8053630050050");
    });

    expect(result.current.state).toBe("unassigned");
    expect(result.current.message).toContain("未分配货位");
    expect(result.current.history[0]?.status).toBe("unassigned");
  });

  it("zero stock still navigates", async () => {
    const navigateTo = vi.fn();
    const client = createClient(async () =>
      ok(
        product({
          barcode: "8053630050060",
          locations: [loc({ quantity: 0, locationCode: "Z-01-01-04" })],
        }),
      ),
    );
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo,
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("8053630050060");
    });

    expect(navigateTo).toHaveBeenCalled();
    expect(result.current.history[0]?.status).toBe("success");
  });

  it("not found shows barcode and keeps listening path", async () => {
    const client = createClient(async () => ok(null));
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo: vi.fn(),
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("9999999999999");
    });

    expect(result.current.state).toBe("not_found");
    expect(result.current.message).toContain("9999999999999");
  });

  it("ignores stale slower response when a newer scan wins", async () => {
    let resolveA: (v: IpcResult<ProductSearchResult | null>) => void = () => undefined;
    let resolveB: (v: IpcResult<ProductSearchResult | null>) => void = () => undefined;
    const client = createClient((barcode) => {
      if (barcode === "AAAA1111") {
        return new Promise((r) => {
          resolveA = r;
        });
      }
      return new Promise((r) => {
        resolveB = r;
      });
    });
    const navigateTo = vi.fn();
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo,
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    let pA: Promise<void>;
    let pB: Promise<void>;
    await act(async () => {
      pA = result.current.handleScan("AAAA1111");
      pB = result.current.handleScan("BBBB2222");
    });

    await act(async () => {
      resolveB(
        ok(product({ barcode: "BBBB2222", reference: "B", locations: [loc({ locationId: 2 })] })),
      );
      await pB!;
    });

    await act(async () => {
      resolveA(
        ok(product({ barcode: "AAAA1111", reference: "A", locations: [loc({ locationId: 1 })] })),
      );
      await pA!;
    });

    expect(result.current.lastBarcode).toBe("BBBB2222");
    expect(navigateTo).toHaveBeenCalledTimes(1);
    expect(navigateTo.mock.calls[0]![0].locationId).toBe(2);
  });

  it("same barcode scanned twice still records feedback", async () => {
    const client = createClient(async () =>
      ok(product({ barcode: "8053630050015" })),
    );
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo: vi.fn(),
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("8053630050015");
      await result.current.handleScan("8053630050015");
    });

    expect(result.current.history.filter((h) => h.barcode === "8053630050015")).toHaveLength(
      2,
    );
  });

  it("new scan replaces previous multi-location result", async () => {
    const client = createClient(async (barcode) => {
      if (barcode === "MULTI") {
        return ok(
          product({
            barcode: "MULTI",
            locations: [loc({ locationId: 1 }), loc({ locationId: 2, locationCode: "X" })],
          }),
        );
      }
      return ok(product({ barcode: "SINGLE", locations: [loc({ locationId: 9 })] }));
    });
    const navigateTo = vi.fn();
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo,
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("MULTI");
    });
    expect(result.current.state).toBe("multiple_locations");

    await act(async () => {
      await result.current.handleScan("SINGLE");
    });
    expect(result.current.state).toBe("locating");
    expect(result.current.activeProduct?.barcode).toBe("SINGLE");
    expect(navigateTo).toHaveBeenCalled();
  });

  it("caps history at MAX_SCAN_HISTORY with newest first", async () => {
    const client = createClient(async () => ok(null));
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo: vi.fn(),
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      for (let i = 0; i < MAX_SCAN_HISTORY + 5; i += 1) {
        await result.current.handleScan(`CODE${String(i).padStart(4, "0")}`);
      }
    });

    expect(result.current.history).toHaveLength(MAX_SCAN_HISTORY);
    expect(result.current.history[0]?.barcode).toBe(
      `CODE${String(MAX_SCAN_HISTORY + 4).padStart(4, "0")}`,
    );
  });

  it("history relocate only works for success items", async () => {
    const navigateTo = vi.fn();
    const client = createClient(async () =>
      ok(product({ barcode: "8053630050015" })),
    );
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo,
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.relocateFromHistory({
        id: "x",
        barcode: "8053630050015",
        scannedAt: new Date().toISOString(),
        status: "not_found",
      });
    });
    expect(navigateTo).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.relocateFromHistory({
        id: "y",
        barcode: "8053630050015",
        scannedAt: new Date().toISOString(),
        status: "success",
        locationCode: "Z-01-02-01",
      });
    });
    await waitFor(() => expect(navigateTo).toHaveBeenCalled());
  });

  it("query failure shows generic error", async () => {
    const client = createClient(async () => ({
      ok: false as const,
      error: { code: "DATABASE_ERROR" as const, message: "SQLITE boom" },
    }));
    const { result } = renderHook(() =>
      useBarcodeScanWorkflow({
        client,
        scannerMode: "listening",
        capturing: false,
        navigateTo: vi.fn(),
        cancelNavigation: vi.fn(),
        onLocateStarted: vi.fn(),
        onCloseSearchDropdown: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleScan("8053630050015");
    });

    expect(result.current.state).toBe("error");
    expect(result.current.message).not.toContain("SQLITE");
  });
});
