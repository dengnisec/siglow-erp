import { useCallback, useEffect, useRef, useState } from "react";
import type { TFunction } from "../i18n/provider.js";
import type { LanguageCode } from "../i18n/types.js";
import { formatDateTime } from "../i18n/translateCode.js";
import type {
  CreateDetailedReviewResult,
  QuickEntriesPage,
  QuickOverview,
  QuickScanResult,
  QuickSummaryFilter,
  QuickSummaryPage,
  QuickSummaryStatus,
} from "../services/stocktake/stocktakeQuickTypes.js";
import type { StocktakeOrderStatus } from "../services/stocktake/stocktakeTypes.js";
import { userFacingError, type WarehouseMapClient } from "./wmsApiClient";

const PAGE_SIZE = 100;

const SUMMARY_FILTERS: QuickSummaryFilter[] = [
  "all",
  "scanned",
  "unscanned",
  "match",
  "surplus",
  "shortage",
  "unexpected",
  "changed_during_count",
  "needs_review",
];

export interface StocktakeQuickPanelProps {
  orderId: number;
  status: StocktakeOrderStatus;
  api: WarehouseMapClient;
  t: TFunction;
  language: LanguageCode;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  setNotice: (notice: string | null) => void;
  onRefresh: () => void | Promise<void>;
}

export function StocktakeQuickPanel({
  orderId,
  status,
  api,
  t,
  language,
  busy,
  setBusy,
  setError,
  setNotice,
  onRefresh,
}: StocktakeQuickPanelProps) {
  const alive = useRef(true);
  const barcodeRef = useRef<HTMLInputElement>(null);

  const [barcode, setBarcode] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [lastScan, setLastScan] = useState<QuickScanResult | null>(null);

  const [overview, setOverview] = useState<QuickOverview | null>(null);
  const [entriesPage, setEntriesPage] = useState<QuickEntriesPage | null>(null);
  const [entriesPageNum, setEntriesPageNum] = useState(1);

  const [summaryFilter, setSummaryFilter] =
    useState<QuickSummaryFilter>("all");
  const [summaryQuery, setSummaryQuery] = useState("");
  const [summarySearch, setSummarySearch] = useState("");
  const [summaryPage, setSummaryPage] = useState<QuickSummaryPage | null>(null);
  const [summaryPageNum, setSummaryPageNum] = useState(1);

  const [selectedProductIds, setSelectedProductIds] = useState<Set<number>>(
    () => new Set(),
  );

  const counting = status === "counting";
  const canExport = status === "review" || status === "completed";
  const canReviewSelect = status === "review" || status === "completed";

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (counting) {
      barcodeRef.current?.focus();
    }
  }, [counting, orderId]);

  const translateErr = useCallback(
    (message: string) => {
      const key = `stocktake.errors.${message}`;
      const translated = t(key);
      return translated.startsWith("stocktake.errors.") ? message : translated;
    },
    [t],
  );

  const statusLabel = useCallback(
    (s: QuickSummaryStatus) => {
      switch (s) {
        case "match":
          return t("stocktake.quick.statusMatch");
        case "surplus":
          return t("stocktake.quick.statusSurplus");
        case "shortage":
          return t("stocktake.quick.statusShortage");
        case "unscanned":
          return t("stocktake.quick.statusUnscanned");
        case "unexpected":
          return t("stocktake.quick.statusUnexpected");
        case "changed_during_count":
          return t("stocktake.quick.statusChanged");
      }
    },
    [t],
  );

  const filterLabel = useCallback(
    (f: QuickSummaryFilter) => {
      switch (f) {
        case "all":
          return t("stocktake.quick.filterAll");
        case "scanned":
          return t("stocktake.quick.filterScanned");
        case "unscanned":
          return t("stocktake.quick.filterUnscanned");
        case "match":
          return t("stocktake.quick.filterMatch");
        case "surplus":
          return t("stocktake.quick.filterSurplus");
        case "shortage":
          return t("stocktake.quick.filterShortage");
        case "unexpected":
          return t("stocktake.quick.filterUnexpected");
        case "changed_during_count":
          return t("stocktake.quick.filterChanged");
        case "needs_review":
          return t("stocktake.quick.filterNeedsReview");
      }
    },
    [t],
  );

  const loadOverview = useCallback(async () => {
    const res = await api.stocktakeQuickSummary!(orderId);
    if (!alive.current) return;
    if (!res.ok) {
      setError(userFacingError(res) || translateErr(res.error.message));
      return;
    }
    setOverview(res.data as QuickOverview);
  }, [api, orderId, setError, translateErr]);

  const loadEntries = useCallback(
    async (page: number) => {
      const res = await api.stocktakeQuickEntriesPage!({
        orderId,
        page,
        pageSize: PAGE_SIZE,
      });
      if (!alive.current) return;
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        setEntriesPage(null);
        return;
      }
      setEntriesPage(res.data as QuickEntriesPage);
    },
    [api, orderId, setError, translateErr],
  );

  const loadSummary = useCallback(
    async (page: number, filter: QuickSummaryFilter, query: string) => {
      const res = await api.stocktakeQuickSummaryPage!({
        orderId,
        page,
        pageSize: PAGE_SIZE,
        filter,
        query,
      });
      if (!alive.current) return;
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        setSummaryPage(null);
        return;
      }
      setSummaryPage(res.data as QuickSummaryPage);
    },
    [api, orderId, setError, translateErr],
  );

  const reloadAll = useCallback(async () => {
    await Promise.all([
      loadOverview(),
      loadEntries(entriesPageNum),
      loadSummary(summaryPageNum, summaryFilter, summarySearch),
    ]);
  }, [
    loadOverview,
    loadEntries,
    loadSummary,
    entriesPageNum,
    summaryPageNum,
    summaryFilter,
    summarySearch,
  ]);

  useEffect(() => {
    void reloadAll();
  }, [reloadAll]);

  useEffect(() => {
    setSelectedProductIds(new Set());
    setLastScan(null);
    setEntriesPageNum(1);
    setSummaryPageNum(1);
    setSummaryFilter("all");
    setSummaryQuery("");
    setSummarySearch("");
  }, [orderId]);

  const onScan = async () => {
    if (!counting) return;
    const code = barcode.trim();
    if (!code) {
      setError(t("stocktake.errors.BARCODE_REQUIRED"));
      return;
    }
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || !Number.isInteger(qty) || qty <= 0) {
      setError(translateErr("INVALID_QUANTITY"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.stocktakeQuickScan!({
        orderId,
        barcode: code,
        quantity: qty,
      });
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        barcodeRef.current?.focus();
        return;
      }
      const data = res.data as QuickScanResult;
      setLastScan(data);
      setBarcode("");
      setQuantity("1");
      setNotice(
        t("stocktake.quick.scanOk", {
          reference: data.reference,
          entryQty: data.entryQuantity,
          accumQty: data.accumulatedQuantity,
        }),
      );
      await reloadAll();
      await onRefresh();
      requestAnimationFrame(() => barcodeRef.current?.focus());
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onVoid = async (entryId: number) => {
    if (!counting) return;
    if (!window.confirm(t("stocktake.quick.confirmVoid"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.stocktakeQuickVoidEntry!({
        orderId,
        entryId,
      });
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        return;
      }
      setNotice(t("stocktake.quick.voidOk"));
      await reloadAll();
      await onRefresh();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const toggleProduct = (productId: number) => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  };

  const onCreateDetailedReview = async () => {
    if (!canReviewSelect) return;
    const productIds = [...selectedProductIds];
    if (productIds.length === 0) {
      setError(translateErr("PRODUCTS_REQUIRED"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.stocktakeQuickCreateDetailedReview!({
        quickOrderId: orderId,
        productIds,
      });
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        return;
      }
      const data = res.data as CreateDetailedReviewResult;
      setNotice(
        t("stocktake.quick.createDetailedReviewOk", {
          orderNo: data.detailedOrder.order_no,
          itemCount: data.itemCount,
        }),
      );
      setSelectedProductIds(new Set());
      await onRefresh();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onExportEntries = async () => {
    if (!canExport) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.stocktakeQuickExportEntries!(orderId, language);
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        return;
      }
      if (!res.data.cancelled) {
        setNotice(t("stocktake.quick.exportEntriesOk"));
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onExportSummary = async () => {
    if (!canExport) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.stocktakeQuickExportSummary!(orderId, language);
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        return;
      }
      if (!res.data.cancelled) {
        setNotice(t("stocktake.quick.exportSummaryOk"));
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <div className="stocktake-quick">
      {overview ? (
        <section className="stocktake-quick__overview">
          <header className="stocktake-quick__section-head">
            <h3>{t("stocktake.quick.overview")}</h3>
          </header>
          <div className="stocktake-quick__metrics" role="group">
            <div className="stocktake-quick__metric">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.productCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.productCount}
              </span>
            </div>
            <div className="stocktake-quick__metric stocktake-quick__metric--ok">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.scannedProductCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.scannedProductCount}
              </span>
            </div>
            <div className="stocktake-quick__metric stocktake-quick__metric--warn">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.unscannedProductCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.unscannedProductCount}
              </span>
            </div>
            <div className="stocktake-quick__metric stocktake-quick__metric--ok">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.matchCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.matchCount}
              </span>
            </div>
            <div className="stocktake-quick__metric stocktake-quick__metric--info">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.surplusCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.surplusCount}
              </span>
            </div>
            <div className="stocktake-quick__metric stocktake-quick__metric--bad">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.shortageCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.shortageCount}
              </span>
            </div>
            <div className="stocktake-quick__metric">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.unexpectedCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.unexpectedCount}
              </span>
            </div>
            <div className="stocktake-quick__metric">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.changedCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.changedCount}
              </span>
            </div>
            <div className="stocktake-quick__metric stocktake-quick__metric--warn">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.needsReviewCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.needsReviewCount}
              </span>
            </div>
            <div className="stocktake-quick__metric">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.entryCount")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.entryCount}
              </span>
            </div>
            <div className="stocktake-quick__metric stocktake-quick__metric--accent">
              <span className="stocktake-quick__metric-label">
                {t("stocktake.quick.countedTotalQty")}
              </span>
              <span className="stocktake-quick__metric-value">
                {overview.countedTotalQty}
              </span>
            </div>
          </div>
        </section>
      ) : null}

      {counting ? (
        <section className="stocktake-quick__scan">
          <header className="stocktake-quick__section-head">
            <h3>{t("stocktake.quick.scanForm")}</h3>
          </header>
          <div className="stocktake-page__row stocktake-quick__scan-row">
            <label className="stocktake-quick__scan-barcode">
              {t("stocktake.quick.barcode")}
              <input
                ref={barcodeRef}
                value={barcode}
                disabled={busy}
                autoFocus
                onChange={(e) => setBarcode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void onScan();
                  }
                }}
              />
            </label>
            <label className="stocktake-quick__scan-qty">
              {t("stocktake.quick.entryQty")}
              <input
                value={quantity}
                disabled={busy}
                size={6}
                onChange={(e) => setQuantity(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void onScan();
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="stocktake-quick__primary"
              disabled={busy}
              onClick={() => void onScan()}
            >
              {t("stocktake.quick.confirm")}
            </button>
          </div>
          {lastScan ? (
            <div className="stocktake-quick__last-scan" role="status">
              <span className="stocktake-quick__last-scan-kicker">
                {t("stocktake.quick.lastScan")}
              </span>
              <strong>{lastScan.reference}</strong>
              <span className="stocktake-quick__muted">{lastScan.productName}</span>
              <span>
                {t("stocktake.quick.entryQty")}{" "}
                <strong>{lastScan.entryQuantity}</strong>
              </span>
              <span>
                {t("stocktake.quick.accumQty")}{" "}
                <strong>{lastScan.accumulatedQuantity}</strong>
              </span>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="stocktake-quick__entries">
        <header className="stocktake-quick__section-head">
          <h3>{t("stocktake.quick.entries")}</h3>
          {entriesPage && entriesPage.rows.length > 0 ? (
            <div className="stocktake-quick__pager">
              <button
                type="button"
                disabled={busy || entriesPageNum <= 1}
                onClick={() => setEntriesPageNum((p) => Math.max(1, p - 1))}
              >
                {t("stocktake.quick.prevPage")}
              </button>
              <span>
                {t("stocktake.quick.page")} {entriesPage.page} /{" "}
                {entriesPage.pageCount}
              </span>
              <button
                type="button"
                disabled={busy || entriesPageNum >= entriesPage.pageCount}
                onClick={() =>
                  setEntriesPageNum((p) =>
                    Math.min(entriesPage.pageCount, p + 1),
                  )
                }
              >
                {t("stocktake.quick.nextPage")}
              </button>
            </div>
          ) : null}
        </header>
        {!entriesPage || entriesPage.rows.length === 0 ? (
          <p className="stocktake-quick__empty">{t("stocktake.quick.noEntries")}</p>
        ) : (
          <div className="stocktake-quick__table-wrap">
            <table className="import-page__table stocktake-quick__table">
              <thead>
                <tr>
                  <th>{t("stocktake.quick.scannedAt")}</th>
                  <th>{t("stocktake.quick.reference")}</th>
                  <th>{t("stocktake.quick.barcode")}</th>
                  <th>{t("stocktake.quick.productName")}</th>
                  <th className="stocktake-quick__num">
                    {t("stocktake.quick.entryQty")}
                  </th>
                  <th className="stocktake-quick__num">
                    {t("stocktake.quick.accumQty")}
                  </th>
                  <th>{t("stocktake.quick.voided")}</th>
                  {counting ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {entriesPage.rows.map((row) => (
                  <tr
                    key={row.id}
                    className={row.voided_at ? "is-voided" : undefined}
                  >
                    <td className="stocktake-quick__time">
                      {formatDateTime(row.scanned_at, language) ||
                        row.scanned_at}
                    </td>
                    <td className="stocktake-quick__ref">
                      {row.product_reference}
                    </td>
                    <td className="stocktake-quick__ean">{row.barcode}</td>
                    <td>{row.product_name}</td>
                    <td className="stocktake-quick__num">{row.quantity}</td>
                    <td className="stocktake-quick__num">
                      {row.accumulated_quantity}
                    </td>
                    <td>
                      {row.voided_at
                        ? t("stocktake.quick.yes")
                        : t("stocktake.quick.no")}
                    </td>
                    {counting ? (
                      <td>
                        {!row.voided_at ? (
                          <button
                            type="button"
                            className="stocktake-quick__danger"
                            disabled={busy}
                            onClick={() => void onVoid(row.id)}
                          >
                            {t("stocktake.quick.void")}
                          </button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="stocktake-quick__summary">
        <header className="stocktake-quick__section-head">
          <h3>{t("stocktake.quick.summary")}</h3>
          <div className="stocktake-quick__toolbar">
            {canReviewSelect ? (
              <button
                type="button"
                className="stocktake-quick__primary"
                disabled={busy || selectedProductIds.size === 0}
                onClick={() => void onCreateDetailedReview()}
              >
                {t("stocktake.quick.createDetailedReview")} (
                {selectedProductIds.size})
              </button>
            ) : null}
            {canExport ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onExportEntries()}
                >
                  {t("stocktake.quick.exportEntries")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onExportSummary()}
                >
                  {t("stocktake.quick.exportSummary")}
                </button>
              </>
            ) : null}
          </div>
        </header>

        <div className="stocktake-page__row stocktake-quick__summary-filters">
          <label>
            {t("stocktake.quick.filter")}
            <select
              value={summaryFilter}
              disabled={busy}
              onChange={(e) => {
                setSummaryFilter(e.target.value as QuickSummaryFilter);
                setSummaryPageNum(1);
              }}
            >
              {SUMMARY_FILTERS.map((f) => (
                <option key={f} value={f}>
                  {filterLabel(f)}
                </option>
              ))}
            </select>
          </label>
          <label className="stocktake-quick__search">
            {t("stocktake.quick.search")}
            <div className="stocktake-page__row stocktake-quick__search-row">
              <input
                value={summaryQuery}
                disabled={busy}
                onChange={(e) => setSummaryQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    setSummarySearch(summaryQuery.trim());
                    setSummaryPageNum(1);
                  }
                }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setSummarySearch(summaryQuery.trim());
                  setSummaryPageNum(1);
                }}
              >
                {t("stocktake.quick.search")}
              </button>
            </div>
          </label>
        </div>

        {!summaryPage || summaryPage.rows.length === 0 ? (
          <p className="stocktake-quick__empty">{t("stocktake.quick.noSummary")}</p>
        ) : (
          <>
            <div className="stocktake-quick__table-wrap">
              <table className="import-page__table stocktake-quick__table">
                <thead>
                  <tr>
                    {canReviewSelect ? (
                      <th>{t("stocktake.quick.selectForReview")}</th>
                    ) : null}
                    <th>{t("stocktake.quick.reference")}</th>
                    <th>{t("stocktake.quick.barcode")}</th>
                    <th>{t("stocktake.quick.productName")}</th>
                    <th className="stocktake-quick__num">
                      {t("stocktake.quick.snapshotQty")}
                    </th>
                    <th className="stocktake-quick__num">
                      {t("stocktake.quick.currentQty")}
                    </th>
                    <th className="stocktake-quick__num">
                      {t("stocktake.quick.countedQty")}
                    </th>
                    <th className="stocktake-quick__num">
                      {t("stocktake.quick.difference")}
                    </th>
                    <th className="stocktake-quick__num">
                      {t("stocktake.quick.scanCount")}
                    </th>
                    <th>{t("stocktake.quick.lastScanTime")}</th>
                    <th>{t("stocktake.quick.status")}</th>
                    <th>{t("stocktake.quick.reviewRequired")}</th>
                  </tr>
                </thead>
                <tbody>
                  {summaryPage.rows.map((row) => (
                    <tr
                      key={row.productId}
                      className={
                        row.reviewRequired
                          ? "stocktake-quick__row--review"
                          : undefined
                      }
                    >
                      {canReviewSelect ? (
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedProductIds.has(row.productId)}
                            disabled={busy}
                            onChange={() => toggleProduct(row.productId)}
                            aria-label={t("stocktake.quick.selectForReview")}
                          />
                        </td>
                      ) : null}
                      <td className="stocktake-quick__ref">{row.reference}</td>
                      <td className="stocktake-quick__ean">
                        {row.barcode ?? ""}
                      </td>
                      <td>{row.productName}</td>
                      <td className="stocktake-quick__num">
                        {row.snapshotQuantity}
                      </td>
                      <td className="stocktake-quick__num">
                        {row.currentQuantity}
                      </td>
                      <td className="stocktake-quick__num">
                        {row.countedQuantity}
                      </td>
                      <td
                        className={`stocktake-quick__num stocktake-quick__diff--${
                          row.difference > 0
                            ? "up"
                            : row.difference < 0
                              ? "down"
                              : "flat"
                        }`}
                      >
                        {row.difference}
                      </td>
                      <td className="stocktake-quick__num">{row.scanCount}</td>
                      <td className="stocktake-quick__time">
                        {row.lastScanTime
                          ? formatDateTime(row.lastScanTime, language) ||
                            row.lastScanTime
                          : ""}
                      </td>
                      <td>
                        <span
                          className={`stocktake-quick__badge stocktake-quick__badge--${row.status}`}
                        >
                          {statusLabel(row.status)}
                        </span>
                      </td>
                      <td>
                        {row.reviewRequired
                          ? t("stocktake.quick.yes")
                          : t("stocktake.quick.no")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="stocktake-quick__pager stocktake-quick__pager--footer">
              <button
                type="button"
                disabled={busy || summaryPageNum <= 1}
                onClick={() => setSummaryPageNum((p) => Math.max(1, p - 1))}
              >
                {t("stocktake.quick.prevPage")}
              </button>
              <span>
                {t("stocktake.quick.page")} {summaryPage.page} /{" "}
                {summaryPage.pageCount}
              </span>
              <button
                type="button"
                disabled={busy || summaryPageNum >= summaryPage.pageCount}
                onClick={() =>
                  setSummaryPageNum((p) =>
                    Math.min(summaryPage.pageCount, p + 1),
                  )
                }
              >
                {t("stocktake.quick.nextPage")}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
