import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDateTime } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import type {
  StocktakeConflict,
  StocktakeCountMode,
  StocktakeItemFilter,
  StocktakeItemView,
  StocktakeItemsPage,
  StocktakeOrder,
  StocktakeOrderDetail,
  StocktakeOrderStatus,
  StocktakeScopeSummary,
  StocktakeScopeType,
} from "../services/stocktake/stocktakeTypes.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import { StocktakeQuickPanel } from "./StocktakeQuickPanel.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { FeedbackStack } from "./FeedbackBanner.js";
import { DetailDialog } from "./DetailDialog.js";

const PAGE_SIZE = 100;

type PdaClaimQrView = {
  orderNo: string;
  zoneName: string;
  jobUuid: string;
  serverUrl: string;
  dataUrl: string;
  json: string;
  expiresAt: string;
};

interface StocktakePageProps {
  client?: WarehouseMapClient;
}

type ScopeLocation = { id: number; location_code: string; aisle: string };

export function StocktakePage({ client }: StocktakePageProps) {
  const { t, language } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [orders, setOrders] = useState<StocktakeOrder[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<StocktakeOrderDetail | null>(null);
  const [itemsPage, setItemsPage] = useState<StocktakeItemsPage | null>(null);
  const [conflicts, setConflicts] = useState<StocktakeConflict[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [scopeOptions, setScopeOptions] = useState<{
    aisles: string[];
    locations: ScopeLocation[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pdaQr, setPdaQr] = useState<PdaClaimQrView | null>(null);

  const [createWarehouseId, setCreateWarehouseId] = useState<number | null>(null);
  const [scopeType, setScopeType] = useState<StocktakeScopeType>("warehouse");
  const [selectedAisles, setSelectedAisles] = useState<string[]>([]);
  const [selectedLocationIds, setSelectedLocationIds] = useState<number[]>([]);
  const [scopePreview, setScopePreview] = useState<StocktakeScopeSummary | null>(
    null,
  );
  const [remark, setRemark] = useState("");
  const [countMode, setCountMode] = useState<StocktakeCountMode>("detailed");

  const [itemFilter, setItemFilter] = useState<StocktakeItemFilter>("all");
  const [itemPageNum, setItemPageNum] = useState(1);
  const [countDrafts, setCountDrafts] = useState<Record<number, string>>({});
  const [highlightItemId, setHighlightItemId] = useState<number | null>(null);
  const [barcodeMatches, setBarcodeMatches] = useState<
    Array<{ item: StocktakeItemView; page: number }>
  >([]);

  const [productQuery, setProductQuery] = useState("");
  const [productHits, setProductHits] = useState<ProductSearchResult[]>([]);
  const [selectedProduct, setSelectedProduct] =
    useState<ProductSearchResult | null>(null);
  const [surplusLocationId, setSurplusLocationId] = useState<number | null>(null);
  const [surplusBatch, setSurplusBatch] = useState("");
  const [surplusQty, setSurplusQty] = useState("1");
  const [barcode, setBarcode] = useState("");
  const [scanBarcode, setScanBarcode] = useState("");

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const translateErr = useCallback(
    (message: string) => {
      const bare = message.replace(/^UNCOUNTED_ITEMS:\d+$/, "UNCOUNTED_ITEMS");
      const key = `stocktake.errors.${bare}`;
      const translated = t(key);
      return translated.startsWith("stocktake.errors.") ? message : translated;
    },
    [t],
  );

  const statusLabel = useCallback(
    (s: StocktakeOrderStatus) => {
      switch (s) {
        case "draft":
          return t("stocktake.statusDraft");
        case "counting":
          return t("stocktake.statusCounting");
        case "review":
          return t("stocktake.statusReview");
        case "completed":
          return t("stocktake.statusCompleted");
        case "cancelled":
          return t("stocktake.statusCancelled");
      }
    },
    [t],
  );

  const loadOrders = useCallback(async () => {
    const res = await api.stocktakeList!("all");
    if (!alive.current) return;
    if (!res.ok) {
      setError(userFacingError(res) || translateErr(res.error.message));
      return;
    }
    setOrders(res.data);
  }, [api, translateErr]);

  const loadItems = useCallback(
    async (orderId: number, page: number, filter: StocktakeItemFilter) => {
      const res = await api.stocktakeItemsPage!({
        orderId,
        page,
        pageSize: PAGE_SIZE,
        filter,
      });
      if (!alive.current) return;
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        setItemsPage(null);
        return;
      }
      setItemsPage(res.data);
      setCountDrafts((prev) => {
        const next = { ...prev };
        for (const row of res.data.rows) {
          if (next[row.id] === undefined) {
            next[row.id] =
              row.counted_quantity === null ? "" : String(row.counted_quantity);
          }
        }
        return next;
      });
    },
    [api, translateErr],
  );

  const loadDetail = useCallback(
    async (id: number) => {
      setConflicts([]);
      setBarcodeMatches([]);
      setHighlightItemId(null);
      const res = await api.stocktakeGet!(id);
      if (!alive.current) return;
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        setDetail(null);
        return;
      }
      setDetail(res.data);
      setRemark(res.data.order.remark ?? "");
      setSelectedId(id);
      setItemPageNum(1);
      if (res.data.order.status === "draft") setItemsPage(null);
    },
    [api, translateErr],
  );

  const refreshAll = useCallback(async () => {
    await loadOrders();
    if (selectedId !== null) await loadDetail(selectedId);
  }, [loadOrders, loadDetail, selectedId]);

  useEffect(() => {
    void (async () => {
      const wh = await api.listWarehouses();
      if (!alive.current) return;
      if (wh.ok) {
        setWarehouses(wh.data);
        if (wh.data[0]) setCreateWarehouseId(wh.data[0].id);
      }
      await loadOrders();
    })();
  }, [api, loadOrders]);

  const activeWarehouseId =
    detail?.order.warehouse_id ?? createWarehouseId;

  useEffect(() => {
    if (activeWarehouseId === null) {
      setScopeOptions(null);
      return;
    }
    void (async () => {
      const res = await api.stocktakeScopeOptions!(activeWarehouseId);
      if (!alive.current) return;
      if (res.ok) setScopeOptions(res.data);
    })();
  }, [api, activeWarehouseId]);

  useEffect(() => {
    if (createWarehouseId === null || detail) {
      if (!detail) setScopePreview(null);
      return;
    }
    void (async () => {
      const res = await api.stocktakeScopePreview!({
        warehouseId: createWarehouseId,
        scopeType,
        ...(scopeType === "aisle" ? { aisles: selectedAisles } : {}),
        ...(scopeType === "locations" ? { locationIds: selectedLocationIds } : {}),
      });
      if (!alive.current) return;
      if (res.ok) setScopePreview(res.data);
      else setScopePreview(null);
    })();
  }, [
    api,
    createWarehouseId,
    detail,
    scopeType,
    selectedAisles,
    selectedLocationIds,
  ]);

  useEffect(() => {
    if (!detail || detail.order.status === "draft") return;
    if (detail.order.count_mode === "quick") return;
    void loadItems(detail.order.id, itemPageNum, itemFilter);
  }, [detail, itemPageNum, itemFilter, loadItems]);

  const counting = detail?.order.status === "counting";
  const review = detail?.order.status === "review";
  const draft = detail?.order.status === "draft";
  const isQuick = detail?.order.count_mode === "quick";
  const readOnly =
    detail?.order.status === "completed" ||
    detail?.order.status === "cancelled";

  const modeLabel = useCallback(
    (mode: StocktakeCountMode) =>
      mode === "quick" ? t("stocktake.modeQuick") : t("stocktake.modeDetailed"),
    [t],
  );

  const surplusLocations = useMemo(() => {
    if (!detail || !scopeOptions) return [];
    const { parsedScope, order } = detail;
    if (order.scope_type === "warehouse") return scopeOptions.locations;
    if (order.scope_type === "aisle") {
      return scopeOptions.locations.filter((l) =>
        parsedScope.aisles.includes(l.aisle),
      );
    }
    return scopeOptions.locations.filter((l) =>
      parsedScope.locationIds.includes(l.id),
    );
  }, [detail, scopeOptions]);

  useEffect(() => {
    if (surplusLocations[0]) setSurplusLocationId(surplusLocations[0].id);
  }, [surplusLocations]);

  const toggleAisle = (aisle: string) => {
    setSelectedAisles((prev) =>
      prev.includes(aisle)
        ? prev.filter((a) => a !== aisle)
        : [...prev, aisle],
    );
  };

  const toggleLocation = (id: number) => {
    setSelectedLocationIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const onNew = async () => {
    if (createWarehouseId === null) return;
    setBusy(true);
    setError(null);
    setConflicts([]);
    try {
      const res = await api.stocktakeCreate!({
        warehouseId: createWarehouseId,
        scopeType,
        ...(scopeType === "aisle" ? { aisles: selectedAisles } : {}),
        ...(scopeType === "locations" ? { locationIds: selectedLocationIds } : {}),
        remark: remark.trim() === "" ? null : remark,
        countMode,
      });
      if (!res.ok) {
        setError(translateErr(res.error.message));
        return;
      }
      await loadOrders();
      await loadDetail(res.data.id);
      setNotice(null);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onSaveRemark = async () => {
    if (!detail || !draft) return;
    setBusy(true);
    try {
      const res = await api.stocktakeUpdate!({ id: detail.order.id, remark });
      if (!res.ok) setError(translateErr(res.error.message));
      else await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const fetchPdaClaimQr = async (order: StocktakeOrder): Promise<boolean> => {
    if (!api.stocktakePdaClaimQr) {
      setError(t("stocktake.pdaQrNeedRestart"));
      return false;
    }
    setError(null);
    try {
      const res = await api.stocktakePdaClaimQr({ orderId: order.id });
      if (!res.ok) {
        setError(
          userFacingError(res) ||
            translateErr(res.error.message) ||
            t("stocktake.pdaQrFailed"),
        );
        return false;
      }
      const zone =
        res.data.zoneName === "ALL"
          ? t("stocktake.scopeWarehouse")
          : res.data.zoneName;
      setPdaQr({
        orderNo: order.order_no,
        zoneName: zone,
        jobUuid: res.data.jobUuid,
        serverUrl: res.data.serverUrl,
        dataUrl: res.data.dataUrl,
        json: res.data.json,
        expiresAt: res.data.expiresAt,
      });
      setNotice(t("stocktake.pdaQrReady"));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? "");
      setError(msg || t("stocktake.pdaQrFailed"));
      return false;
    }
  };

  const onShowPdaQr = async () => {
    if (!detail || detail.order.status === "draft") return;
    setBusy(true);
    try {
      await fetchPdaClaimQr(detail.order);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onStart = async () => {
    if (!detail || !draft) return;
    setBusy(true);
    try {
      if (detail.order.count_mode === "quick") {
        const res = await api.stocktakeQuickStart!(detail.order.id);
        if (!res.ok) {
          setError(translateErr(res.error.message));
          return;
        }
        const started = res.data as StocktakeOrderDetail;
        setDetail(started);
        await loadOrders();
        await fetchPdaClaimQr(started.order);
        return;
      }
      const res = await api.stocktakeStart!(detail.order.id);
      if (!res.ok) {
        setError(translateErr(res.error.message));
        return;
      }
      setDetail(res.data);
      setItemPageNum(1);
      await loadItems(res.data.order.id, 1, itemFilter);
      await loadOrders();
      await fetchPdaClaimQr(res.data.order);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onEnterReview = async () => {
    if (!detail || !counting) return;
    setBusy(true);
    try {
      if (detail.order.count_mode === "quick") {
        const res = await api.stocktakeQuickEnterReview!(detail.order.id);
        if (!res.ok) setError(translateErr(res.error.message));
        else {
          setDetail(res.data as StocktakeOrderDetail);
          await loadOrders();
        }
        return;
      }
      const res = await api.stocktakeEnterReview!(detail.order.id);
      if (!res.ok) setError(translateErr(res.error.message));
      else {
        setDetail(res.data);
        await loadOrders();
        await loadItems(res.data.order.id, itemPageNum, itemFilter);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onComplete = async () => {
    if (!detail || !review) return;
    const confirmMsg =
      detail.order.count_mode === "quick"
        ? t("stocktake.quick.confirmComplete")
        : t("stocktake.confirmComplete");
    if (!window.confirm(confirmMsg)) return;
    setBusy(true);
    setError(null);
    setConflicts([]);
    try {
      if (detail.order.count_mode === "quick") {
        const res = await api.stocktakeQuickComplete!(detail.order.id);
        if (!res.ok) {
          setError(translateErr(res.error.message));
          return;
        }
        setDetail(res.data as StocktakeOrderDetail);
        setNotice(t("stocktake.completeOk"));
        await loadOrders();
        return;
      }
      const res = await api.stocktakeComplete!(detail.order.id);
      if (!res.ok) {
        setError(translateErr(res.error.message));
        return;
      }
      setDetail(res.data.detail);
      if (res.data.outcome === "conflict") {
        setConflicts(res.data.conflicts ?? []);
        setError(t("stocktake.conflictDetected"));
      } else {
        setNotice(t("stocktake.completeOk"));
        await loadOrders();
        await loadItems(res.data.detail.order.id, itemPageNum, itemFilter);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onCancel = async () => {
    if (!detail || (!draft && !counting)) return;
    if (!window.confirm(t("stocktake.confirmCancel"))) return;
    setBusy(true);
    try {
      const res = await api.stocktakeCancel!(detail.order.id);
      if (!res.ok) setError(translateErr(res.error.message));
      else {
        await loadOrders();
        await loadDetail(detail.order.id);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onDelete = async () => {
    if (!detail || !draft) return;
    if (!window.confirm(t("stocktake.confirmDelete"))) return;
    setBusy(true);
    try {
      const res = await api.stocktakeDeleteDraft!(detail.order.id);
      if (!res.ok) setError(translateErr(res.error.message));
      else {
        setDetail(null);
        setSelectedId(null);
        setItemsPage(null);
        await loadOrders();
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onExport = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await api.stocktakeExportDifferences!({
        orderId: detail.order.id,
      });
      if (!res.ok) setError(translateErr(res.error.message));
      else if (!res.data.cancelled) {
        setNotice(t("stocktake.exportOk"));
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const saveCount = async (itemId: number) => {
    if (!detail || !counting) return;
    const raw = countDrafts[itemId] ?? "";
    if (raw.trim() === "") return;
    const countedQuantity = Number(raw);
    if (!Number.isFinite(countedQuantity) || countedQuantity < 0) return;
    setBusy(true);
    try {
      const res = await api.stocktakeUpdateCount!({
        orderId: detail.order.id,
        itemId,
        countedQuantity,
      });
      if (!res.ok) setError(translateErr(res.error.message));
      else {
        await loadDetail(detail.order.id);
        await loadItems(detail.order.id, itemPageNum, itemFilter);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onSearchProduct = async () => {
    const q = productQuery.trim();
    if (!q) return;
    const res = await api.searchProducts(q);
    if (!res.ok) {
      setError(userFacingError(res));
      return;
    }
    setProductHits(res.data);
    if (res.data[0]) setSelectedProduct(res.data[0]);
  };

  const onAddSurplus = async () => {
    if (!detail || !counting || !selectedProduct || surplusLocationId === null)
      return;
    const countedQuantity = Number(surplusQty);
    if (!Number.isFinite(countedQuantity) || countedQuantity <= 0) return;
    setBusy(true);
    try {
      const res = await api.stocktakeAddSurplus!({
        orderId: detail.order.id,
        productId: selectedProduct.productId,
        locationId: surplusLocationId,
        batchNo: surplusBatch.trim() === "" ? null : surplusBatch,
        countedQuantity,
      });
      if (!res.ok) setError(translateErr(res.error.message));
      else {
        setSurplusQty("1");
        setSurplusBatch("");
        await loadDetail(detail.order.id);
        await loadItems(detail.order.id, itemPageNum, itemFilter);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const applyBarcodeToItems = async (product: ProductSearchResult) => {
    if (!detail || detail.order.status === "draft") return;
    setBarcodeMatches([]);
    setHighlightItemId(null);
    const matches: Array<{ item: StocktakeItemView; page: number }> = [];
    let page = 1;
    let pageCount = 1;
    while (page <= pageCount) {
      const res = await api.stocktakeItemsPage!({
        orderId: detail.order.id,
        page,
        pageSize: PAGE_SIZE,
        filter: "all",
      });
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        return;
      }
      pageCount = res.data.pageCount;
      for (const row of res.data.rows) {
        if (
          row.product_id === product.productId ||
          (product.barcode && row.product_barcode === product.barcode)
        ) {
          matches.push({ item: row, page });
        }
      }
      page += 1;
    }
    if (matches.length === 0) {
      setError(t("stocktake.errors.NO_BARCODE_MATCH"));
      return;
    }
    setItemFilter("all");
    if (matches.length === 1) {
      setHighlightItemId(matches[0]!.item.id);
      setItemPageNum(matches[0]!.page);
    } else {
      setBarcodeMatches(matches);
    }
  };

  const onBarcodeMatchPick = (id: number | null) => {
    setHighlightItemId(id);
    const match = barcodeMatches.find((m) => m.item.id === id);
    if (match) setItemPageNum(match.page);
  };

  const onScanBarcode = async () => {
    const code = scanBarcode.trim();
    if (!code) return;
    const res = await api.findProductByBarcode(code);
    if (!res.ok) {
      setError(userFacingError(res));
      return;
    }
    if (!res.data) {
      setError(t("stocktake.errors.UNKNOWN_PRODUCT"));
      return;
    }
    setScanBarcode("");
    await applyBarcodeToItems(res.data);
  };

  const scopeSummaryText = () => {
    if (!detail) return "";
    const { parsedScope, order } = detail;
    if (order.scope_type === "warehouse") return t("stocktake.scopeWarehouse");
    if (order.scope_type === "aisle") {
      return `${t("stocktake.scopeAisle")}: ${parsedScope.aisles.join(", ")}`;
    }
    const codes = scopeOptions?.locations
      .filter((l) => parsedScope.locationIds.includes(l.id))
      .map((l) => l.location_code)
      .join(", ");
    return `${t("stocktake.scopeLocations")}: ${codes ?? parsedScope.locationIds.join(", ")}`;
  };

  return (
    <div className="stocktake-page">
      <header className="stocktake-page__toolbar">
        <h2>{t("stocktake.title")}</h2>
        <div className="stocktake-page__actions">
          <button
            type="button"
            disabled={busy || createWarehouseId === null}
            onClick={() => void onNew()}
          >
            {t("stocktake.newOrder")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || !draft}
            onClick={() => void onStart()}
          >
            {t("stocktake.start")}
          </button>
          <button
            type="button"
            disabled={
              busy ||
              !detail ||
              detail.order.status === "draft" ||
              detail.order.status === "completed" ||
              detail.order.status === "cancelled"
            }
            onClick={() => void onShowPdaQr()}
          >
            {t("stocktake.showPdaQr")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || !counting}
            onClick={() => void onEnterReview()}
          >
            {t("stocktake.enterReview")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || !review}
            onClick={() => void onComplete()}
          >
            {t("stocktake.complete")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || (!draft && !counting)}
            onClick={() => void onCancel()}
          >
            {t("stocktake.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || !draft}
            onClick={() => void onDelete()}
          >
            {t("stocktake.deleteDraft")}
          </button>
          <button
            type="button"
            disabled={
              busy ||
              !detail ||
              detail.order.status === "draft" ||
              detail.order.count_mode === "quick"
            }
            onClick={() => void onExport()}
          >
            {t("stocktake.exportCsv")}
          </button>
          <button type="button" disabled={busy} onClick={() => void refreshAll()}>
            {t("stocktake.refresh")}
          </button>
        </div>
      </header>

      <FeedbackStack error={error} notice={notice} />

      {pdaQr ? (
        <DetailDialog
          open
          title={t("stocktake.pdaQrTitle")}
          onClose={() => setPdaQr(null)}
        >
          <p className="muted">{t("stocktake.pdaQrHint")}</p>
          <p>
            <strong>{pdaQr.orderNo}</strong>
            {" · "}
            {t("stocktake.pdaQrZone", { zone: pdaQr.zoneName })}
          </p>
          <div style={{ textAlign: "center", margin: "0.75rem 0" }}>
            <img
              src={pdaQr.dataUrl}
              alt={t("stocktake.pdaQrTitle")}
              width={280}
              height={280}
            />
          </div>
          <p className="muted">
            {t("stocktake.pdaQrExpires", {
              expires: formatDateTime(pdaQr.expiresAt, language) || pdaQr.expiresAt,
            })}
          </p>
          <p className="muted" style={{ wordBreak: "break-all", fontSize: 12 }}>
            {pdaQr.serverUrl}
          </p>
          <div className="stocktake-page__actions">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(pdaQr.json);
                setNotice(t("stocktake.pdaQrCopied"));
              }}
            >
              {t("mobileCount.qrCopyJson")}
            </button>
            <button
              type="button"
              onClick={() => {
                const w = window.open("", "_blank");
                if (!w) return;
                w.document.write(
                  `<html><head><title>${pdaQr.orderNo}</title></head><body style="text-align:center;font-family:sans-serif">
                   <h2>${pdaQr.orderNo}</h2>
                   <p>${pdaQr.zoneName}</p>
                   <img src="${pdaQr.dataUrl}" style="width:280px;height:280px" />
                   <p style="font-size:12px;word-break:break-all">${pdaQr.serverUrl}</p>
                   </body></html>`,
                );
                w.document.close();
                w.focus();
                w.print();
              }}
            >
              {t("mobileCount.qrPrint")}
            </button>
            <button type="button" onClick={() => setPdaQr(null)}>
              {t("common.close")}
            </button>
          </div>
        </DetailDialog>
      ) : null}

      <div className="stocktake-page__body">
        <aside className="stocktake-page__list" aria-label={t("stocktake.orders")}>
          <h3>{t("stocktake.orders")}</h3>
          {orders.length === 0 ? (
            <p>{t("stocktake.emptyList")}</p>
          ) : (
            <ul>
              {orders.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    className={selectedId === o.id ? "is-active" : undefined}
                    onClick={() => void loadDetail(o.id)}
                  >
                    <strong>{o.order_no}</strong>
                    <span>
                      {statusLabel(o.status)} · {modeLabel(o.count_mode)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <main className="stocktake-page__detail">
          {!detail ? (
            <>
              <p>{t("stocktake.selectOrder")}</p>
              <section className="stocktake-page__meta">
                <h3>{t("stocktake.createDraft")}</h3>
                <label>
                  {t("stocktake.warehouse")}
                  <select
                    value={createWarehouseId ?? ""}
                    onChange={(e) =>
                      setCreateWarehouseId(
                        e.target.value === "" ? null : Number(e.target.value),
                      )
                    }
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} — {w.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("stocktake.scopeType")}
                  <select
                    value={scopeType}
                    onChange={(e) =>
                      setScopeType(e.target.value as StocktakeScopeType)
                    }
                  >
                    <option value="warehouse">{t("stocktake.scopeWarehouse")}</option>
                    <option value="aisle">{t("stocktake.scopeAisle")}</option>
                    <option value="locations">{t("stocktake.scopeLocations")}</option>
                  </select>
                </label>
                {scopeType === "aisle" && scopeOptions ? (
                  <fieldset>
                    <legend>{t("stocktake.aisles")}</legend>
                    {scopeOptions.aisles.map((a) => (
                      <label key={a} className="stocktake-page__row">
                        <input
                          type="checkbox"
                          checked={selectedAisles.includes(a)}
                          onChange={() => toggleAisle(a)}
                        />
                        {a}
                      </label>
                    ))}
                  </fieldset>
                ) : null}
                {scopeType === "locations" && scopeOptions ? (
                  <fieldset>
                    <legend>{t("stocktake.locations")}</legend>
                    {scopeOptions.locations.map((l) => (
                      <label key={l.id} className="stocktake-page__row">
                        <input
                          type="checkbox"
                          checked={selectedLocationIds.includes(l.id)}
                          onChange={() => toggleLocation(l.id)}
                        />
                        {l.location_code}
                      </label>
                    ))}
                  </fieldset>
                ) : null}
                <label>
                  {t("stocktake.countMode")}
                  <select
                    value={countMode}
                    onChange={(e) =>
                      setCountMode(e.target.value as StocktakeCountMode)
                    }
                  >
                    <option value="detailed">{t("stocktake.modeDetailed")}</option>
                    <option value="quick">{t("stocktake.modeQuick")}</option>
                  </select>
                </label>
                <label>
                  {t("stocktake.remark")}
                  <input value={remark} onChange={(e) => setRemark(e.target.value)} />
                </label>
                {scopePreview ? (
                  <p>
                    {t("stocktake.scopePreview")}:{" "}
                    {t("stocktake.locationCount")}={scopePreview.locationCount},{" "}
                    {t("stocktake.relationCount")}={scopePreview.relationCount},{" "}
                    {t("stocktake.batchCount")}={scopePreview.batchCount},{" "}
                    {t("stocktake.totalQuantity")}={scopePreview.totalQuantity}
                  </p>
                ) : null}
              </section>
            </>
          ) : (
            <>
              <section className="stocktake-page__meta">
                <dl className="stocktake-page__meta-grid">
                  <div>
                    <dt>{t("stocktake.orderNo")}</dt>
                    <dd>
                      <code>{detail.order.order_no}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>{t("stocktake.status")}</dt>
                    <dd>
                      <span
                        className={`stocktake-page__status stocktake-page__status--${detail.order.status}`}
                      >
                        {statusLabel(detail.order.status)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>{t("stocktake.countMode")}</dt>
                    <dd>{modeLabel(detail.order.count_mode)}</dd>
                  </div>
                  <div>
                    <dt>{t("stocktake.warehouse")}</dt>
                    <dd>
                      {detail.warehouse_code} — {detail.warehouse_name}
                    </dd>
                  </div>
                  <div className="stocktake-page__meta-span">
                    <dt>{t("stocktake.scopeType")}</dt>
                    <dd>{scopeSummaryText()}</dd>
                  </div>
                </dl>
                {readOnly ? (
                  <p className="stocktake-page__readonly">{t("stocktake.readOnly")}</p>
                ) : null}
                {draft ? (
                  <div className="stocktake-page__row stocktake-page__remark-row">
                    <label>
                      {t("stocktake.remark")}
                      <input
                        value={remark}
                        disabled={busy}
                        onChange={(e) => setRemark(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onSaveRemark()}
                    >
                      {t("stocktake.saveRemark")}
                    </button>
                  </div>
                ) : null}
              </section>

              <section className="stocktake-page__summary">
                <header className="stocktake-page__section-head">
                  <h3>{t("stocktake.summary")}</h3>
                </header>
                <div className="stocktake-page__metrics" role="group">
                  <div className="stocktake-page__metric">
                    <span className="stocktake-page__metric-label">
                      {t("stocktake.locationCount")}
                    </span>
                    <span className="stocktake-page__metric-value">
                      {detail.scopeSummary.locationCount}
                    </span>
                  </div>
                  <div className="stocktake-page__metric">
                    <span className="stocktake-page__metric-label">
                      {t("stocktake.relationCount")}
                    </span>
                    <span className="stocktake-page__metric-value">
                      {detail.scopeSummary.relationCount}
                    </span>
                  </div>
                  <div className="stocktake-page__metric">
                    <span className="stocktake-page__metric-label">
                      {t("stocktake.batchCount")}
                    </span>
                    <span className="stocktake-page__metric-value">
                      {detail.scopeSummary.batchCount}
                    </span>
                  </div>
                  <div className="stocktake-page__metric">
                    <span className="stocktake-page__metric-label">
                      {t("stocktake.totalQuantity")}
                    </span>
                    <span className="stocktake-page__metric-value">
                      {detail.scopeSummary.totalQuantity}
                    </span>
                  </div>
                  {!isQuick ? (
                    <>
                      <div className="stocktake-page__metric">
                        <span className="stocktake-page__metric-label">
                          {t("stocktake.totalItems")}
                        </span>
                        <span className="stocktake-page__metric-value">
                          {detail.summary.totalItems}
                        </span>
                      </div>
                      <div className="stocktake-page__metric stocktake-page__metric--warn">
                        <span className="stocktake-page__metric-label">
                          {t("stocktake.uncountedItems")}
                        </span>
                        <span className="stocktake-page__metric-value">
                          {detail.summary.uncountedItems}
                        </span>
                      </div>
                      <div className="stocktake-page__metric stocktake-page__metric--ok">
                        <span className="stocktake-page__metric-label">
                          {t("stocktake.countedItems")}
                        </span>
                        <span className="stocktake-page__metric-value">
                          {detail.summary.countedItems}
                        </span>
                      </div>
                      <div className="stocktake-page__metric">
                        <span className="stocktake-page__metric-label">
                          {t("stocktake.matchItems")}
                        </span>
                        <span className="stocktake-page__metric-value">
                          {detail.summary.matchItems}
                        </span>
                      </div>
                      <div className="stocktake-page__metric stocktake-page__metric--info">
                        <span className="stocktake-page__metric-label">
                          {t("stocktake.surplusItems")}
                        </span>
                        <span className="stocktake-page__metric-value">
                          {detail.summary.surplusItems}
                        </span>
                      </div>
                      <div className="stocktake-page__metric stocktake-page__metric--bad">
                        <span className="stocktake-page__metric-label">
                          {t("stocktake.shortageItems")}
                        </span>
                        <span className="stocktake-page__metric-value">
                          {detail.summary.shortageItems}
                        </span>
                      </div>
                      <div className="stocktake-page__metric">
                        <span className="stocktake-page__metric-label">
                          {t("stocktake.netDifference")}
                        </span>
                        <span className="stocktake-page__metric-value">
                          {detail.summary.netDifference}
                        </span>
                      </div>
                    </>
                  ) : null}
                </div>
              </section>

              {isQuick && detail.order.status !== "draft" ? (
                <StocktakeQuickPanel
                  orderId={detail.order.id}
                  status={detail.order.status}
                  api={api}
                  t={t}
                  language={language}
                  busy={busy}
                  setBusy={setBusy}
                  setError={setError}
                  setNotice={setNotice}
                  onRefresh={refreshAll}
                />
              ) : null}

              {conflicts.length > 0 ? (
                <section className="stocktake-page__items">
                  <h3>{t("stocktake.conflicts")}</h3>
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>{t("stocktake.product")}</th>
                        <th>{t("stocktake.location")}</th>
                        <th>{t("stocktake.batchNo")}</th>
                        <th>{t("stocktake.snapshotQty")}</th>
                        <th>{t("stocktake.currentQty")}</th>
                        <th>{t("stocktake.snapshotRev")}</th>
                        <th>{t("stocktake.currentRev")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {conflicts.map((c) => (
                        <tr key={c.itemId}>
                          <td>
                            {c.productReference} — {c.productName}
                          </td>
                          <td>{c.locationCode}</td>
                          <td>{c.batchNo ?? ""}</td>
                          <td>{c.snapshotQuantity}</td>
                          <td>{c.currentQuantity}</td>
                          <td>{c.snapshotRevision}</td>
                          <td>{c.currentRevision}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ) : null}

              {!isQuick && counting ? (
                <>
                  <section className="stocktake-page__add">
                    <h3>{t("stocktake.barcodeScan")}</h3>
                    <div className="stocktake-page__row">
                      <input
                        value={scanBarcode}
                        onChange={(e) => setScanBarcode(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void onScanBarcode();
                        }}
                      />
                      <button type="button" disabled={busy} onClick={() => void onScanBarcode()}>
                        {t("stocktake.search")}
                      </button>
                    </div>
                    {barcodeMatches.length > 1 ? (
                      <label>
                        {t("stocktake.selectBarcodeMatch")}
                        <select
                          value={highlightItemId ?? ""}
                          onChange={(e) =>
                            onBarcodeMatchPick(
                              e.target.value === "" ? null : Number(e.target.value),
                            )
                          }
                        >
                          <option value="">{t("stocktake.choose")}</option>
                          {barcodeMatches.map(({ item: m }) => (
                            <option key={m.id} value={m.id}>
                              {m.product_reference} — {m.location_code} —{" "}
                              {m.batch_no ?? ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </section>

                  <section className="stocktake-page__add">
                    <h3>{t("stocktake.addSurplus")}</h3>
                    <label>
                      {t("stocktake.productSearch")}
                      <div className="stocktake-page__row">
                        <input
                          value={productQuery}
                          onChange={(e) => setProductQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void onSearchProduct();
                          }}
                        />
                        <button type="button" disabled={busy} onClick={() => void onSearchProduct()}>
                          {t("stocktake.search")}
                        </button>
                      </div>
                    </label>
                    <label>
                      {t("stocktake.barcode")}
                      <div className="stocktake-page__row">
                        <input
                          value={barcode}
                          onChange={(e) => setBarcode(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key !== "Enter") return;
                            const code = barcode.trim();
                            if (!code) return;
                            const res = await api.findProductByBarcode(code);
                            if (res.ok && res.data) {
                              setSelectedProduct(res.data);
                              setProductQuery(res.data.reference);
                              setProductHits([res.data]);
                              setBarcode("");
                            }
                          }}
                        />
                      </div>
                    </label>
                    {productHits.length > 0 ? (
                      <select
                        value={selectedProduct?.productId ?? ""}
                        onChange={(e) => {
                          const id = Number(e.target.value);
                          setSelectedProduct(
                            productHits.find((p) => p.productId === id) ?? null,
                          );
                        }}
                      >
                        {productHits.map((p) => (
                          <option key={p.productId} value={p.productId}>
                            {p.reference} — {p.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <label>
                      {t("stocktake.location")}
                      <select
                        value={surplusLocationId ?? ""}
                        onChange={(e) =>
                          setSurplusLocationId(
                            e.target.value === "" ? null : Number(e.target.value),
                          )
                        }
                      >
                        {surplusLocations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.location_code}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t("stocktake.batchNo")}
                      <input
                        value={surplusBatch}
                        onChange={(e) => setSurplusBatch(e.target.value)}
                      />
                    </label>
                    <label>
                      {t("stocktake.qty")}
                      <input
                        value={surplusQty}
                        onChange={(e) => setSurplusQty(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy || !selectedProduct || surplusLocationId === null}
                      onClick={() => void onAddSurplus()}
                    >
                      {t("stocktake.add")}
                    </button>
                  </section>
                </>
              ) : null}

              {!isQuick && detail.order.status !== "draft" ? (
                <section className="stocktake-page__items">
                  <h3>{t("stocktake.items")}</h3>
                  <label>
                    {t("stocktake.filter")}
                    <select
                      value={itemFilter}
                      onChange={(e) => {
                        setItemFilter(e.target.value as StocktakeItemFilter);
                        setItemPageNum(1);
                      }}
                    >
                      <option value="all">{t("stocktake.filterAll")}</option>
                      <option value="uncounted">{t("stocktake.filterUncounted")}</option>
                      <option value="counted">{t("stocktake.filterCounted")}</option>
                      <option value="match">{t("stocktake.filterMatch")}</option>
                      <option value="surplus">{t("stocktake.filterSurplus")}</option>
                      <option value="shortage">{t("stocktake.filterShortage")}</option>
                      <option value="conflict">{t("stocktake.filterConflict")}</option>
                    </select>
                  </label>
                  {!itemsPage || itemsPage.rows.length === 0 ? (
                    <p>{t("stocktake.noItems")}</p>
                  ) : (
                    <>
                      <table className="import-page__table">
                        <thead>
                          <tr>
                            <th>{t("stocktake.reference")}</th>
                            <th>{t("stocktake.ean")}</th>
                            <th>{t("stocktake.productName")}</th>
                            <th>{t("stocktake.location")}</th>
                            <th>{t("stocktake.batchNo")}</th>
                            <th>{t("stocktake.snapshotQty")}</th>
                            <th>{t("stocktake.countedQty")}</th>
                            <th>{t("stocktake.differenceQty")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {itemsPage.rows.map((item) => (
                            <tr
                              key={item.id}
                              className={
                                highlightItemId === item.id ? "is-highlighted" : undefined
                              }
                            >
                              <td>{item.product_reference}</td>
                              <td>{item.product_barcode ?? ""}</td>
                              <td>{item.product_name}</td>
                              <td>{item.warehouse_code} / {item.location_code}</td>
                              <td>{item.batch_no ?? ""}</td>
                              <td>{item.snapshot_quantity}</td>
                              <td>
                                {counting ? (
                                  <input
                                    size={6}
                                    value={countDrafts[item.id] ?? ""}
                                    onChange={(e) =>
                                      setCountDrafts((prev) => ({
                                        ...prev,
                                        [item.id]: e.target.value,
                                      }))
                                    }
                                    onBlur={() => void saveCount(item.id)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") void saveCount(item.id);
                                    }}
                                  />
                                ) : (
                                  (item.counted_quantity ?? "")
                                )}
                              </td>
                              <td>{item.difference_quantity ?? ""}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div className="stocktake-page__row">
                        <button
                          type="button"
                          disabled={busy || itemPageNum <= 1}
                          onClick={() => setItemPageNum((p) => Math.max(1, p - 1))}
                        >
                          {t("stocktake.prevPage")}
                        </button>
                        <span>
                          {t("stocktake.page")} {itemsPage.page} / {itemsPage.pageCount}
                        </span>
                        <button
                          type="button"
                          disabled={busy || itemPageNum >= itemsPage.pageCount}
                          onClick={() =>
                            setItemPageNum((p) => Math.min(itemsPage.pageCount, p + 1))
                          }
                        >
                          {t("stocktake.nextPage")}
                        </button>
                      </div>
                    </>
                  )}
                </section>
              ) : null}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
