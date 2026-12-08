import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  WarehouseMapLocationDetail,
  WarehouseMapWarehouse,
  WarehouseMapZoneView,
} from "../services/warehouseMapTypes.js";
import type { ProductLocationSummary } from "../services/productSearchTypes.js";
import { LabelPrintDialog, type LabelPrintSource } from "./LabelPrintDialog";
import { LocationDetailPanel } from "./LocationDetailPanel";
import { ProductSearchBox } from "./ProductSearchBox";
import { ScanHistory } from "./ScanHistory";
import { ScanResultPanel } from "./ScanResultPanel";
import { ScannerModeToggle } from "./ScannerModeToggle";
import { ScannerStatus } from "./ScannerStatus";
import { WarehouseMapGrid } from "./WarehouseMapGrid";
import { useBarcodeScanWorkflow } from "./useBarcodeScanWorkflow";
import { useBarcodeScanner } from "./useBarcodeScanner";
import { useInventoryChanged } from "./useInventoryChanged";
import { useLocationNavigation } from "./useLocationNavigation";
import { useProductSearch } from "./useProductSearch";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";

type HighlightSource = "search" | "scanner" | "audit" | null;

interface WarehouseMapPageProps {
  /** Injectable client for component tests. */
  client?: WarehouseMapClient;
  pendingAuditNav?: PendingAuditNav | null;
  onAuditNavConsumed?: () => void;
}

type PendingAuditNav =
  | {
      type: "location";
      warehouseId: number;
      aisle: string;
      zone: number;
      locationId: number;
    }
  | {
      type: "product";
      productId: number;
      reference: string;
    };

export function WarehouseMapPage({
  client,
  pendingAuditNav = null,
  onAuditNavConsumed,
}: WarehouseMapPageProps) {
  const { t } = useTranslation();
  const api = useMemo(() => client ?? null, [client]);

  const resolveClient = useCallback((): WarehouseMapClient => {
    if (api) return api;
    return getWarehouseMapClient();
  }, [api]);

  const stableClient = useMemo(() => resolveClient(), [resolveClient]);

  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [aisles, setAisles] = useState<string[]>([]);
  const [aisle, setAisle] = useState<string | null>(null);
  const [aislesSourceWarehouseId, setAislesSourceWarehouseId] = useState<
    number | null
  >(null);
  const [zones, setZones] = useState<number[]>([]);
  const [zone, setZone] = useState<number | null>(null);
  const [zonesSourceKey, setZonesSourceKey] = useState<string | null>(null);
  const [view, setView] = useState<WarehouseMapZoneView | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [detail, setDetail] = useState<WarehouseMapLocationDetail | null>(null);
  const [selectedLocationId, setSelectedLocationId] = useState<number | null>(
    null,
  );
  const [highlightedLocationId, setHighlightedLocationId] = useState<
    number | null
  >(null);
  const [highlightSource, setHighlightSource] = useState<HighlightSource>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [printSource, setPrintSource] = useState<LabelPrintSource | null>(null);
  const [printKind, setPrintKind] = useState<"location" | "product_location">(
    "location",
  );
  const highlightedRef = useRef<number | null>(null);
  const highlightSourceRef = useRef<HighlightSource>(null);
  const navigatingRef = useRef(false);
  const zoneViewRequestRef = useRef(0);

  useEffect(() => {
    highlightedRef.current = highlightedLocationId;
  }, [highlightedLocationId]);

  useEffect(() => {
    highlightSourceRef.current = highlightSource;
  }, [highlightSource]);

  const aislesReady =
    warehouseId !== null && aislesSourceWarehouseId === warehouseId;
  const zonesReady =
    warehouseId !== null &&
    aisle !== null &&
    zonesSourceKey === `${warehouseId}:${aisle}`;

  const search = useProductSearch({ client: stableClient });

  const openDetail = useCallback(
    async (locationId: number) => {
      setSelectedLocationId(locationId);
      setDetailLoading(true);
      setError(null);
      try {
        const result = await stableClient.getLocationDetail(locationId);
        if (!result.ok) {
          setError(userFacingError(result));
          setDetail(null);
          return;
        }
        setDetail(result.data);
      } finally {
        setDetailLoading(false);
      }
    },
    [stableClient],
  );

  const onArrived = useCallback(
    (locationId: number) => {
      setNotice(null);
      setHighlightedLocationId(locationId);
      setSelectedLocationId(locationId);
      void openDetail(locationId);
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(
          `[data-location-id="${locationId}"]`,
        );
        el?.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: "smooth",
        });
      });
    },
    [openDetail],
  );

  const navigation = useLocationNavigation({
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

  useEffect(() => {
    navigatingRef.current = navigation.navigating;
  }, [navigation.navigating]);

  const onCloseSearchDropdown = useCallback(() => {
    search.setOpen(false);
  }, [search]);

  const onLocateStarted = useCallback((_source: "scanner") => {
    setHighlightSource("scanner");
    setNotice(null);
  }, []);

  const scanHandlersRef = useRef<{
    handleScan: (barcode: string) => Promise<void>;
    handleReject: (reason: "too_long" | "too_short", buffer: string) => void;
  }>({
    handleScan: async () => undefined,
    handleReject: () => undefined,
  });

  const scanner = useBarcodeScanner({
    onScan: (barcode) => {
      void scanHandlersRef.current.handleScan(barcode);
    },
    onReject: (reason, buffer) => {
      scanHandlersRef.current.handleReject(reason, buffer);
    },
  });

  const scan = useBarcodeScanWorkflow({
    client: stableClient,
    scannerMode: scanner.mode,
    capturing: scanner.capturing,
    navigateTo: navigation.navigateTo,
    cancelNavigation: navigation.cancel,
    onLocateStarted,
    onCloseSearchDropdown,
  });

  useEffect(() => {
    scanHandlersRef.current = {
      handleScan: scan.handleScan,
      handleReject: scan.handleReject,
    };
  }, [scan.handleScan, scan.handleReject]);

  useEffect(() => {
    if (!pendingAuditNav) return;

    if (pendingAuditNav.type === "product") {
      search.setQuery(pendingAuditNav.reference);
      search.setOpen(true);
      setNotice(
        t("errors.productNav", { reference: pendingAuditNav.reference }),
      );
      onAuditNavConsumed?.();
      return;
    }

    setHighlightSource("audit");
    setNotice(null);
    navigation.navigateTo({
      locationId: pendingAuditNav.locationId,
      warehouseId: pendingAuditNav.warehouseId,
      warehouseCode: "",
      warehouseName: "",
      locationCode: "",
      aisle: pendingAuditNav.aisle,
      zone: pendingAuditNav.zone,
      level: 1,
      position: 1,
      quantity: 0,
      batchCount: 0,
    });
    onAuditNavConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- consume once per pending payload
  }, [pendingAuditNav]);

  useEffect(() => {
    if (highlightSourceRef.current === "audit" && navigation.status === "error") {
      setNotice(t("errors.auditTargetChanged"));
    }
  }, [navigation.status, navigation.message, t]);

  useEffect(() => {
    if (highlightSourceRef.current !== "scanner") {
      return;
    }
    if (navigation.status === "done" && navigation.target) {
      scan.markSuccess(navigation.target.locationCode);
    } else if (navigation.status === "error" && navigation.message) {
      scan.markLocateError(navigation.message);
    }
    // Intentionally depend on navigation outcome + stable mark* callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- avoid re-binding on whole scan object
  }, [
    navigation.status,
    navigation.target,
    navigation.message,
    scan.markSuccess,
    scan.markLocateError,
  ]);

  const loadWarehouses = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await stableClient.listWarehouses();
      if (!result.ok) {
        setError(userFacingError(result));
        setWarehouses([]);
        return;
      }
      setWarehouses(result.data);
      setWarehouseId((prev) => {
        if (prev && result.data.some((w) => w.id === prev)) return prev;
        return result.data[0]?.id ?? null;
      });
    } catch {
      setError(t("warehouse.loadFailedElectron"));
    } finally {
      setLoading(false);
    }
  }, [stableClient, t]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    if (warehouseId === null) {
      setAisles([]);
      setAisle(null);
      setAislesSourceWarehouseId(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      setError(null);
      const result = await stableClient.listAisles(warehouseId);
      if (cancelled) return;
      if (!result.ok) {
        setError(userFacingError(result));
        setAisles([]);
        setAisle(null);
        setAislesSourceWarehouseId(warehouseId);
        return;
      }
      setAisles(result.data);
      setAislesSourceWarehouseId(warehouseId);
      // Keep current aisle when still valid (e.g. after locate). Only default
      // when missing — do not re-run on navigating toggles or we snap back to A.
      setAisle((prev) =>
        prev && result.data.includes(prev) ? prev : (result.data[0] ?? null),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [warehouseId, stableClient]);

  useEffect(() => {
    if (warehouseId === null || aisle === null) {
      setZones([]);
      setZone(null);
      setZonesSourceKey(null);
      return;
    }
    let cancelled = false;
    const sourceKey = `${warehouseId}:${aisle}`;
    void (async () => {
      setError(null);
      const result = await stableClient.listZones(warehouseId, aisle);
      if (cancelled) return;
      if (!result.ok) {
        setError(userFacingError(result));
        setZones([]);
        setZone(null);
        setZonesSourceKey(sourceKey);
        return;
      }
      setZones(result.data);
      setZonesSourceKey(sourceKey);
      setZone((prev) =>
        prev != null && result.data.includes(prev)
          ? prev
          : (result.data[0] ?? null),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [warehouseId, aisle, stableClient]);

  const loadZoneView = useCallback(async () => {
    if (warehouseId === null || aisle === null || zone === null) {
      setView(null);
      setMapReady(false);
      return;
    }
    const requestId = ++zoneViewRequestRef.current;
    setLoading(true);
    setMapReady(false);
    setError(null);
    if (!navigatingRef.current) {
      setDetail(null);
      setSelectedLocationId(null);
    }
    try {
      const result = await stableClient.getZoneView(warehouseId, aisle, zone);
      if (requestId !== zoneViewRequestRef.current) return;
      if (!result.ok) {
        setError(userFacingError(result));
        setView(null);
        setMapReady(true);
        return;
      }
      setView(result.data);

      const highlightId = highlightedRef.current;
      // While cascading to another zone, the old highlight is expected to
      // disappear — do not treat that as "location gone".
      if (highlightId != null && !navigatingRef.current) {
        const stillThere = result.data.levels.some((level) =>
          level.positions.some((p) => p.locationId === highlightId),
        );
        if (!stillThere) {
          setHighlightedLocationId(null);
          setHighlightSource(null);
          setNotice(t("errors.locationGone"));
        }
      }
    } finally {
      if (requestId === zoneViewRequestRef.current) {
        setLoading(false);
        setMapReady(true);
      }
    }
  }, [warehouseId, aisle, zone, stableClient, t]);

  useEffect(() => {
    void loadZoneView();
  }, [loadZoneView]);

  useEffect(() => {
    const onLayoutChanged = () => {
      void loadWarehouses();
      void loadZoneView();
    };
    window.addEventListener("wms-layout-changed", onLayoutChanged);
    return () => {
      window.removeEventListener("wms-layout-changed", onLayoutChanged);
    };
  }, [loadWarehouses, loadZoneView]);

  useInventoryChanged(() => {
    void loadZoneView();
    search.markInventoryStale();
    scan.markInventoryStale();
    setNotice(t("inventory.staleNotice"));
    if (selectedLocationId !== null) {
      void openDetail(selectedLocationId);
    } else {
      setDetail(null);
    }
    if (printOpen) {
      setPrintOpen(false);
      setPrintSource(null);
    }
  });

  // Invalidate in-flight scans on unmount.
  useEffect(() => {
    return () => {
      scan.invalidate();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only
  }, []);

  const onSelectLocation = async (locationId: number) => {
    await openDetail(locationId);
  };

  const onLocateFromSearch = (location: ProductLocationSummary) => {
    setNotice(null);
    setHighlightSource("search");
    navigation.navigateTo(location);
  };

  /** Clear search UI only; do not clear an active scanner highlight. */
  const clearSearchOnly = () => {
    search.clear();
    if (highlightSource === "search") {
      setHighlightedLocationId(null);
      navigation.cancel();
      setHighlightSource(null);
      setNotice(null);
    }
  };

  /** Cancel current locate highlight regardless of source. */
  const cancelLocate = () => {
    const source = highlightSourceRef.current;
    setHighlightedLocationId(null);
    navigation.cancel();
    setHighlightSource(null);
    setNotice(null);
    if (source === "scanner") {
      scan.clearResult();
    }
  };

  const stats = view?.stats;

  return (
    <div className="map-page">
      <header className="map-toolbar">
        <div className="map-toolbar__search-row">
          <ProductSearchBox
            query={search.query}
            onQueryChange={search.setQuery}
            results={search.results}
            loading={search.loading}
            error={search.error}
            open={search.open}
            setOpen={search.setOpen}
            activeIndex={search.activeIndex}
            setActiveIndex={search.setActiveIndex}
            moveActive={search.moveActive}
            onClear={clearSearchOnly}
            onLocate={onLocateFromSearch}
            onCancelHighlight={cancelLocate}
            highlightedLocationId={highlightedLocationId}
            t={t}
          />
          <ScannerModeToggle mode={scanner.mode} onChange={scanner.setMode} t={t} />
        </div>
        <div className="map-toolbar__filters">
          <label>
            {t("warehouse.warehouse")}
            <select
              value={warehouseId ?? ""}
              onChange={(e) =>
                setWarehouseId(e.target.value ? Number(e.target.value) : null)
              }
              disabled={warehouses.length === 0 || navigation.navigating}
            >
              {warehouses.length === 0 ? (
                <option value="">{t("warehouse.noWarehouse")}</option>
              ) : (
                warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))
              )}
            </select>
          </label>
          <label>
            {t("warehouse.aisle")}
            <select
              value={aisle ?? ""}
              onChange={(e) => setAisle(e.target.value || null)}
              disabled={aisles.length === 0 || navigation.navigating}
            >
              {aisles.length === 0 ? (
                <option value="">{t("warehouse.noAisle")}</option>
              ) : (
                aisles.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))
              )}
            </select>
          </label>
          <label>
            {t("warehouse.zone")}
            <select
              value={zone ?? ""}
              onChange={(e) =>
                setZone(e.target.value ? Number(e.target.value) : null)
              }
              disabled={zones.length === 0 || navigation.navigating}
            >
              {zones.length === 0 ? (
                <option value="">{t("warehouse.noZone")}</option>
              ) : (
                zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))
              )}
            </select>
          </label>
          <div className="map-toolbar__actions">
            <button
              type="button"
              onClick={() => void loadZoneView()}
              disabled={navigation.navigating}
            >
              {t("warehouse.refresh")}
            </button>
            <button
              type="button"
              disabled={
                navigation.navigating ||
                warehouseId === null ||
                aisle === null ||
                zone === null
              }
              onClick={() => {
                if (warehouseId === null || aisle === null || zone === null) return;
                setPrintKind("location");
                setPrintSource({
                  mode: "range",
                  warehouseId,
                  aisleStart: aisle,
                  aisleEnd: aisle,
                  zoneStart: zone,
                  zoneEnd: zone,
                });
                setPrintOpen(true);
              }}
            >
              {t("warehouse.printZoneLabels")}
            </button>
            <button
              type="button"
              disabled={
                navigation.navigating ||
                warehouseId === null ||
                aisle === null ||
                zone === null
              }
              onClick={() => {
                if (warehouseId === null || aisle === null || zone === null) return;
                setPrintKind("product_location");
                setPrintSource({
                  mode: "range",
                  warehouseId,
                  aisleStart: aisle,
                  aisleEnd: aisle,
                  zoneStart: zone,
                  zoneEnd: zone,
                });
                setPrintOpen(true);
              }}
            >
              {t("warehouse.printZoneProducts")}
            </button>
          </div>
        </div>
        {stats ? (
          <div className="map-stats" role="group" aria-label={t("warehouse.statsAria")}>
            <div className="map-stats__item">
              <span className="map-stats__label">{t("warehouse.totalLocations")}</span>
              <span className="map-stats__value">{stats.totalLocations}</span>
            </div>
            <div className="map-stats__item map-stats__item--empty">
              <span className="map-stats__label">{t("warehouse.empty")}</span>
              <span className="map-stats__value">{stats.emptyLocations}</span>
            </div>
            <div className="map-stats__item map-stats__item--stock">
              <span className="map-stats__label">{t("warehouse.withStock")}</span>
              <span className="map-stats__value">{stats.occupiedLocations}</span>
            </div>
            <div className="map-stats__item map-stats__item--bad">
              <span className="map-stats__label">{t("warehouse.abnormal")}</span>
              <span className="map-stats__value">{stats.exceptionLocations}</span>
            </div>
          </div>
        ) : null}
      </header>

      <ScannerStatus
        state={scan.state}
        message={scan.message}
        lastBarcode={scan.lastBarcode}
        bufferPreview={scanner.capturing ? scanner.bufferPreview : undefined}
        t={t}
      />

      {navigation.navigating ? (
        <div className="map-notice" role="status">
          {t("warehouse.locating")}
        </div>
      ) : null}
      {navigation.message && highlightSource !== "scanner" && highlightSource !== "audit" ? (
        <div className="map-error" role="alert">
          {navigation.message}
        </div>
      ) : null}
      {notice ? (
        <div className="map-error" role="alert">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="map-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="map-body">
        <section className="map-main" aria-label={t("warehouse.mapAria")}>
          {loading && !navigation.navigating ? (
            <div className="map-empty" role="status">
              {t("common.loading")}
            </div>
          ) : warehouses.length === 0 ? (
            <div className="map-empty" role="status">
              {t("warehouse.emptyWarehouseHint")}
            </div>
          ) : view ? (
            <WarehouseMapGrid
              view={view}
              selectedLocationId={selectedLocationId}
              highlightedLocationId={highlightedLocationId}
              onSelectLocation={(id) => void onSelectLocation(id)}
              t={t}
            />
          ) : (
            <div className="map-empty" role="status">
              {t("warehouse.selectWarehouseAisleZone")}
            </div>
          )}
        </section>
        <aside className="scanner-sidebar" aria-label={t("warehouse.scannerPanelAria")}>
          <ScanResultPanel
            state={scan.state}
            product={scan.activeProduct}
            message={scan.message}
            lastBarcode={scan.lastBarcode}
            onChooseLocation={scan.chooseLocation}
            t={t}
          />
          <ScanHistory
            items={scan.history}
            onSelect={(item) => {
              void scan.relocateFromHistory(item);
            }}
            t={t}
          />
        </aside>
        <LocationDetailPanel
          detail={detail}
          loading={detailLoading}
          t={t}
          onPrintLocation={(locationId) => {
            setPrintKind("location");
            setPrintSource({ mode: "location_ids", locationIds: [locationId] });
            setPrintOpen(true);
          }}
          onPrintProductLocation={(locationId) => {
            setPrintKind("product_location");
            setPrintSource({ mode: "location_ids", locationIds: [locationId] });
            setPrintOpen(true);
          }}
        />
      </div>
      {printOpen && printSource ? (
        <LabelPrintDialog
          open={printOpen}
          source={printSource}
          defaultKind={printKind}
          client={stableClient}
          onClose={() => {
            setPrintOpen(false);
            setPrintSource(null);
          }}
        />
      ) : null}
    </div>
  );
}
