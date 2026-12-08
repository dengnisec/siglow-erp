/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useProductSearch } from "../src/ui/useProductSearch.js";
import type { WarehouseMapClient } from "../src/ui/wmsApiClient.js";
import type { IpcResult } from "../src/shared/ipc.js";
import type { ProductSearchResult } from "../src/services/productSearchTypes.js";

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

describe("useProductSearch", () => {
  it("does not request for empty input and debounces non-empty queries", async () => {
    const searchProducts = vi.fn(async () => ok([] as ProductSearchResult[]));
    const client = { searchProducts } as unknown as WarehouseMapClient;

    const { result } = renderHook(() =>
      useProductSearch({ client, debounceMs: 50 }),
    );

    act(() => result.current.setQuery("   "));
    await new Promise((r) => setTimeout(r, 80));
    expect(searchProducts).not.toHaveBeenCalled();

    act(() => result.current.setQuery("90"));
    await waitFor(() => expect(searchProducts).toHaveBeenCalledWith("90"));
  });

  it("ignores stale responses when query changes quickly", async () => {
    let resolveFirst: (value: IpcResult<ProductSearchResult[]>) => void = () =>
      undefined;
    const first = new Promise<IpcResult<ProductSearchResult[]>>((resolve) => {
      resolveFirst = resolve;
    });

    const searchProducts = vi
      .fn()
      .mockImplementationOnce(async () => first)
      .mockImplementationOnce(async () =>
        ok([
          {
            productId: 2,
            reference: "905001",
            barcode: null,
            name: "New",
            totalQuantity: 0,
            locationCount: 0,
            locations: [],
          },
        ]),
      );

    const client = { searchProducts } as unknown as WarehouseMapClient;
    const { result } = renderHook(() =>
      useProductSearch({ client, debounceMs: 20 }),
    );

    act(() => result.current.setQuery("905"));
    await waitFor(() => expect(searchProducts).toHaveBeenCalledTimes(1));
    act(() => result.current.setQuery("905001"));
    await waitFor(() => expect(searchProducts).toHaveBeenCalledTimes(2));

    resolveFirst(
      ok([
        {
          productId: 1,
          reference: "OLD",
          barcode: null,
          name: "Stale",
          totalQuantity: 0,
          locationCount: 0,
          locations: [],
        },
      ]),
    );

    await waitFor(() => {
      expect(result.current.results[0]?.reference).toBe("905001");
    });
    expect(result.current.results.some((r) => r.reference === "OLD")).toBe(
      false,
    );
  });
});
