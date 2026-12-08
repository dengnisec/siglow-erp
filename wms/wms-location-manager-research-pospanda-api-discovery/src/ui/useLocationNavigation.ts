import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n/runtime.js";
import type { ProductLocationSummary } from "../services/productSearchTypes.js";
import type { WarehouseMapZoneView } from "../services/warehouseMapTypes.js";

export interface LocationNavigateTarget {
  requestId: number;
  warehouseId: number;
  aisle: string;
  zone: number;
  locationId: number;
  locationCode: string;
}

export type LocationNavigateStatus =
  | "idle"
  | "navigating"
  | "done"
  | "error";

export interface UseLocationNavigationArgs {
  warehouseId: number | null;
  setWarehouseId: (id: number | null) => void;
  aisle: string | null;
  setAisle: (aisle: string | null) => void;
  aisles: string[];
  aislesReady: boolean;
  zone: number | null;
  setZone: (zone: number | null) => void;
  zones: number[];
  zonesReady: boolean;
  view: WarehouseMapZoneView | null;
  mapReady: boolean;
  onArrived: (locationId: number) => void;
}

/**
 * Cascading warehouse → aisle → zone → map navigation without fixed delays.
 * Latest navigateTo() wins via requestId.
 */
export function useLocationNavigation({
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
}: UseLocationNavigationArgs) {
  const [target, setTarget] = useState<LocationNavigateTarget | null>(null);
  const [status, setStatus] = useState<LocationNavigateStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const arrivedForRef = useRef<number | null>(null);

  const navigateTo = useCallback((location: ProductLocationSummary) => {
    const requestId = ++requestIdRef.current;
    arrivedForRef.current = null;
    setMessage(null);
    setStatus("navigating");
    setTarget({
      requestId,
      warehouseId: location.warehouseId,
      aisle: location.aisle,
      zone: location.zone,
      locationId: location.locationId,
      locationCode: location.locationCode,
    });
  }, []);

  const cancel = useCallback(() => {
    requestIdRef.current += 1;
    setTarget(null);
    setStatus("idle");
    setMessage(null);
    arrivedForRef.current = null;
  }, []);

  const fail = useCallback((requestId: number, text: string) => {
    if (requestId !== requestIdRef.current) return;
    setStatus("error");
    setMessage(text);
    setTarget(null);
  }, []);

  // Step 1: warehouse
  useEffect(() => {
    if (!target || status !== "navigating") return;
    if (target.requestId !== requestIdRef.current) return;
    if (warehouseId !== target.warehouseId) {
      setWarehouseId(target.warehouseId);
    }
  }, [target, status, warehouseId, setWarehouseId]);

  // Step 2: aisle (wait until aisles for current warehouse are ready)
  useEffect(() => {
    if (!target || status !== "navigating") return;
    if (target.requestId !== requestIdRef.current) return;
    if (warehouseId !== target.warehouseId) return;
    if (!aislesReady) return;

    if (!aisles.includes(target.aisle)) {
      fail(target.requestId, t("errors.aisleMissing"));
      return;
    }
    if (aisle !== target.aisle) {
      setAisle(target.aisle);
    }
  }, [
    target,
    status,
    warehouseId,
    aislesReady,
    aisles,
    aisle,
    setAisle,
    fail,
  ]);

  // Step 3: zone
  useEffect(() => {
    if (!target || status !== "navigating") return;
    if (target.requestId !== requestIdRef.current) return;
    if (warehouseId !== target.warehouseId) return;
    if (aisle !== target.aisle) return;
    if (!zonesReady) return;

    if (!zones.includes(target.zone)) {
      fail(target.requestId, t("errors.zoneMissing"));
      return;
    }
    if (zone !== target.zone) {
      setZone(target.zone);
    }
  }, [
    target,
    status,
    warehouseId,
    aisle,
    zonesReady,
    zones,
    zone,
    setZone,
    fail,
  ]);

  // Step 4: map loaded → arrive
  useEffect(() => {
    if (!target || status !== "navigating") return;
    if (target.requestId !== requestIdRef.current) return;
    if (warehouseId !== target.warehouseId) return;
    if (aisle !== target.aisle) return;
    if (zone !== target.zone) return;
    if (!mapReady || !view) return;
    if (
      view.warehouse.id !== target.warehouseId ||
      view.aisle !== target.aisle ||
      view.zone !== target.zone
    ) {
      return;
    }

    const exists = view.levels.some((level) =>
      level.positions.some((p) => p.locationId === target.locationId),
    );
    if (!exists) {
      fail(target.requestId, t("errors.locationMissing"));
      return;
    }

    if (arrivedForRef.current === target.requestId) {
      return;
    }
    arrivedForRef.current = target.requestId;
    onArrived(target.locationId);
    setStatus("done");
    setMessage(null);
  }, [
    target,
    status,
    warehouseId,
    aisle,
    zone,
    mapReady,
    view,
    onArrived,
    fail,
  ]);

  return {
    target,
    status,
    message,
    navigating: status === "navigating",
    navigateTo,
    cancel,
  };
}
