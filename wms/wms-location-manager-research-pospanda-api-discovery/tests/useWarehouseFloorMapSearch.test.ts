/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { IpcResult } from "../src/shared/ipc.js";
import type { FloorMapSearchResult } from "../src/services/warehouseFloorMap/types.js";
import { useWarehouseFloorMapSearch } from "../src/ui/warehouseFloorMap/useWarehouseFloorMapSearch.js";
import type { WarehouseMapClient } from "../src/ui/wmsApiClient.js";

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function buildResult(overrides: Partial<FloorMapSearchResult> = {}): FloorMapSearchResult {
  return {
    locationId: 1,
    locationCode: "A-01-01-01",
    warehouseId: 1,
    aisle: "A",
    zone: 1,
    matchKind: "location_code",
    productId: null,
    reference: null,
    productName: null,
    barcode: null,
    quantity: null,
    ...overrides,
  };
}

describe("useWarehouseFloorMapSearch", () => {
  it("does not search for empty/blank input and debounces non-empty queries", async () => {
    const floorMapSearch = vi.fn(async () => ok([] as FloorMapSearchResult[]));
    const client = { floorMapSearch } as unknown as WarehouseMapClient;

    const { result } = renderHook(() => useWarehouseFloorMapSearch(client, 1));

    act(() => result.current.setQuery("   "));
    await new Promise((r) => setTimeout(r, 50));
    expect(floorMapSearch).not.toHaveBeenCalled();

    act(() => result.current.setQuery("A-01"));
    await waitFor(() => expect(floorMapSearch).toHaveBeenCalledWith(1, "A-01"), {
      timeout: 1000,
    });
  });

  it("ignores stale responses when the query changes quickly", async () => {
    let resolveFirst: (value: IpcResult<FloorMapSearchResult[]>) => void = () => undefined;
    const first = new Promise<IpcResult<FloorMapSearchResult[]>>((resolve) => {
      resolveFirst = resolve;
    });
    const floorMapSearch = vi
      .fn()
      .mockImplementationOnce(async () => first)
      .mockImplementationOnce(async () => ok([buildResult({ locationCode: "A-01-01-02" })]));

    const client = { floorMapSearch } as unknown as WarehouseMapClient;
    const { result } = renderHook(() => useWarehouseFloorMapSearch(client, 1));

    act(() => result.current.setQuery("A-01-01-01"));
    await waitFor(() => expect(floorMapSearch).toHaveBeenCalledTimes(1), { timeout: 1000 });
    act(() => result.current.setQuery("A-01-01-02"));
    await waitFor(() => expect(floorMapSearch).toHaveBeenCalledTimes(2), { timeout: 1000 });

    resolveFirst(ok([buildResult({ locationCode: "STALE" })]));

    await waitFor(() => {
      expect(result.current.results[0]?.locationCode).toBe("A-01-01-02");
    });
    expect(result.current.results.some((r) => r.locationCode === "STALE")).toBe(false);
  });

  it("clears results and error via clear()", async () => {
    const floorMapSearch = vi.fn(async () => ok([buildResult()]));
    const client = { floorMapSearch } as unknown as WarehouseMapClient;
    const { result } = renderHook(() => useWarehouseFloorMapSearch(client, null));

    act(() => result.current.setQuery("A-01"));
    await waitFor(() => expect(result.current.results.length).toBe(1), { timeout: 1000 });

    act(() => result.current.clear());
    expect(result.current.query).toBe("");
    expect(result.current.results).toEqual([]);
  });
});
