/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useLocationNavigation } from "../src/ui/useLocationNavigation.js";
import type { WarehouseMapZoneView } from "../src/services/warehouseMapTypes.js";
import { OccupancyStatus } from "../src/shared/occupancy.js";
import { useMemo, useState } from "react";

function buildView(
  warehouseId: number,
  aisle: string,
  zone: number,
  locationId: number,
): WarehouseMapZoneView {
  return {
    warehouse: { id: warehouseId, code: "W", name: "W" },
    aisle,
    zone,
    positionColumns: [1],
    levels: [
      {
        level: 1,
        positions: [
          {
            locationId,
            locationCode: `${aisle}-01-01-01`,
            aisle,
            zone,
            level: 1,
            position: 1,
            status: "active",
            structureKind: "none",
            totalQuantity: 1,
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
}

describe("useLocationNavigation", () => {
  it("cascades warehouse → aisle → zone without setTimeout and arrives once map ready", async () => {
    const onArrived = vi.fn();

    const { result } = renderHook(() => {
      const [warehouseId, setWarehouseId] = useState<number | null>(1);
      const [aisle, setAisle] = useState<string | null>("Z");
      const [zone, setZone] = useState<number | null>(1);
      const [aisles, setAisles] = useState(["Z"]);
      const [zones, setZones] = useState([1]);
      const [aislesSourceWarehouseId, setAislesSourceWarehouseId] = useState<
        number | null
      >(1);
      const [zonesSourceKey, setZonesSourceKey] = useState<string | null>(
        "1:Z",
      );
      const [view, setView] = useState<WarehouseMapZoneView | null>(
        buildView(1, "Z", 1, 10),
      );
      const [mapReady, setMapReady] = useState(true);

      const aislesReady = aislesSourceWarehouseId === warehouseId;
      const zonesReady = useMemo(
        () =>
          warehouseId !== null &&
          aisle !== null &&
          zonesSourceKey === `${warehouseId}:${aisle}`,
        [warehouseId, aisle, zonesSourceKey],
      );

      const nav = useLocationNavigation({
        warehouseId,
        setWarehouseId,
        aisle,
        setAisle,
        aisles,
        aislesReady,
        zone,
        setZone,
        zones,
        zonesReady,
        view,
        mapReady,
        onArrived,
      });

      return {
        nav,
        warehouseId,
        aisle,
        zone,
        setAisles,
        setAislesSourceWarehouseId,
        setZones,
        setZonesSourceKey,
        setView,
        setMapReady,
        setAisle,
        setZone,
      };
    });

    act(() => {
      result.current.nav.navigateTo({
        locationId: 99,
        warehouseId: 2,
        warehouseCode: "W2",
        warehouseName: "Two",
        locationCode: "AA-01-01-01",
        aisle: "AA",
        zone: 2,
        level: 1,
        position: 1,
        quantity: 1,
        batchCount: 1,
      });
    });

    await waitFor(() => expect(result.current.warehouseId).toBe(2));
    expect(result.current.nav.navigating).toBe(true);

    act(() => {
      result.current.setAisles(["AA", "AB"]);
      result.current.setAislesSourceWarehouseId(2);
      result.current.setAisle(null);
    });
    await waitFor(() => expect(result.current.aisle).toBe("AA"));

    act(() => {
      result.current.setZones([2]);
      result.current.setZonesSourceKey("2:AA");
      result.current.setZone(null);
    });
    await waitFor(() => expect(result.current.zone).toBe(2));

    act(() => {
      result.current.setView(buildView(2, "AA", 2, 99));
      result.current.setMapReady(true);
    });

    await waitFor(() => expect(onArrived).toHaveBeenCalledWith(99));
    expect(result.current.nav.status).toBe("done");
  });

  it("fails when target location missing from loaded map", async () => {
    const onArrived = vi.fn();
    const { result } = renderHook(() =>
      useLocationNavigation({
        warehouseId: 1,
        setWarehouseId: () => undefined,
        aisle: "Z",
        setAisle: () => undefined,
        aisles: ["Z"],
        aislesReady: true,
        zone: 1,
        setZone: () => undefined,
        zones: [1],
        zonesReady: true,
        view: buildView(1, "Z", 1, 10),
        mapReady: true,
        onArrived,
      }),
    );

    act(() => {
      result.current.navigateTo({
        locationId: 404,
        warehouseId: 1,
        warehouseCode: "W",
        warehouseName: "W",
        locationCode: "Z-01-01-02",
        aisle: "Z",
        zone: 1,
        level: 1,
        position: 2,
        quantity: 0,
        batchCount: 1,
      });
    });

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.message).toContain("目标货位已不存在");
    expect(onArrived).not.toHaveBeenCalled();
  });
});
