import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  BatchSelection,
  LocationLabelFilter,
  ProductLocationLabelItem,
} from "../services/printing/productLocationLabelTypes.js";
import type {
  QueueSortDirection,
  QueueSortField,
} from "../services/printing/queueSort.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";

const PAGE_SIZE = 100;

export interface ProductLocationLabelsPageProps {
  client?: WarehouseMapClient;
  /** From product DB: pre-filter these products. */
  initialProductIds?: number[];
}

type QueueRow = ProductLocationLabelItem & { labelQuantity: number };

export function ProductLocationLabelsPage({
  client,
  initialProductIds,
}: ProductLocationLabelsPageProps) {
  const { t, language } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [filter, setFilter] = useState<LocationLabelFilter>(() => {
    const base: LocationLabelFilter = {
      activeOnly: true,
      includeZeroQty: false,
    };
    if (initialProductIds && initialProductIds.length > 0) {
      base.productIds = initialProductIds;
    }
    return base;
  });
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<ProductLocationLabelItem[]>([]);
  const [totalRows, setTotalRows] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [warehouses, setWarehouses] = useState<
    Array<{ id: number; code: string; name: string }>
  >([]);
  const [selection, setSelection] = useState<BatchSelection>({
    mode: "explicit",
    includedKeys: [],
  });
  const [lockedFilter, setLockedFilter] = useState<LocationLabelFilter | null>(
    null,
  );
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [sortField, setSortField] = useState<QueueSortField>("added");
  const [sortDirection, setSortDirection] =
    useState<QueueSortDirection>("asc");
  const [widthMm, setWidthMm] = useState(100);
  const [heightMm, setHeightMm] = useState(50);
  const [pageMode, setPageMode] = useState<"single_label" | "a4_sheet">(
    "single_label",
  );
  const [startOffset, setStartOffset] = useState(0);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await api.plLabelsFilterOptions?.();
      if (!alive.current || !res?.ok) return;
      setWarehouses(res.data.warehouses);
    })();
  }, [api]);

  const loadPage = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const pageFilter: LocationLabelFilter = { ...filter };
      const q = query.trim();
      if (q) pageFilter.query = q;
      const res = await api.plLabelsItemsPage?.({
        filter: pageFilter,
        page,
        pageSize: PAGE_SIZE,
        sort: "location",
      });
      if (!alive.current) return;
      if (!res?.ok) {
        setError(userFacingError(res!) || res?.error.message || t("common.errors.operationFailed"));
        return;
      }
      setRows(res.data.rows);
      setTotalRows(res.data.totalRows);
      setPageCount(res.data.pageCount);
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [api, filter, query, page]);

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  const selectedCount = useMemo(() => {
    if (selection.mode === "explicit") return selection.includedKeys.length;
    return Math.max(0, totalRows - selection.excludedKeys.length);
  }, [selection, totalRows]);

  const toggleKey = (key: string) => {
    if (selection.mode === "allFiltered") {
      const excluded = new Set(selection.excludedKeys);
      if (excluded.has(key)) excluded.delete(key);
      else excluded.add(key);
      setSelection({
        mode: "allFiltered",
        filterSnapshot: selection.filterSnapshot,
        excludedKeys: [...excluded],
      });
      return;
    }
    const set = new Set(selection.includedKeys);
    if (set.has(key)) set.delete(key);
    else set.add(key);
    setSelection({ mode: "explicit", includedKeys: [...set] });
  };

  const selectPage = () => {
    if (selection.mode === "allFiltered") {
      const excluded = new Set(selection.excludedKeys);
      for (const r of rows) excluded.delete(r.key);
      setSelection({
        mode: "allFiltered",
        filterSnapshot: selection.filterSnapshot,
        excludedKeys: [...excluded],
      });
      return;
    }
    const set = new Set(selection.includedKeys);
    for (const r of rows) set.add(r.key);
    setSelection({ mode: "explicit", includedKeys: [...set] });
  };

  const selectAllFiltered = () => {
    const snapshot: LocationLabelFilter = { ...filter };
    const q = query.trim();
    if (q) snapshot.query = q;
    setLockedFilter(snapshot);
    setSelection({
      mode: "allFiltered",
      filterSnapshot: snapshot,
      excludedKeys: [],
    });
    setNotice(t("productLocationLabels.allFilteredLocked"));
  };

  const clearSelection = () => {
    setSelection({ mode: "explicit", includedKeys: [] });
    setLockedFilter(null);
  };

  const onFilterChange = (patch: Partial<LocationLabelFilter>) => {
    if (selection.mode === "allFiltered") {
      setNotice(t("productLocationLabels.filterChangedClearSelection"));
      clearSelection();
    }
    setPage(1);
    setFilter((f) => ({ ...f, ...patch }));
  };

  const addToQueue = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.plLabelsResolveSelection?.(selection);
      if (!res?.ok) {
        setError(userFacingError(res!) || t("common.errors.resolveFailed"));
        return;
      }
      setQueue((prev) => {
        const map = new Map(prev.map((q) => [q.key, q]));
        for (const item of res.data.items) {
          if (!map.has(item.key)) {
            map.set(item.key, { ...item, labelQuantity: 1 });
          }
        }
        return [...map.values()];
      });
      setNotice(
        t("productLocationLabels.addedToQueue", {
          count: res.data.selectionCount,
        }),
      );
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const totalLabels = queue.reduce((s, q) => s + q.labelQuantity, 0);

  const buildRequest = () => ({
    selection:
      queue.length > 0
        ? {
            mode: "explicit" as const,
            includedKeys: queue.map((q) => q.key),
          }
        : selection,
    queueOrder: queue.map((q) => q.key),
    quantities: Object.fromEntries(
      queue.map((q) => [q.key, q.labelQuantity]),
    ),
    sortField,
    sortDirection,
    templateId: `pl_${widthMm}x${heightMm}`,
    pageMode,
    widthMm,
    heightMm,
    orientation: "portrait" as const,
    a4: {
      paperId: "A4",
      paperOrientation: "portrait",
      leftMarginMm: 5,
      rightMarginMm: 5,
      topMarginMm: 10,
      bottomMarginMm: 10,
      gapXMm: 2,
      gapYMm: 2,
      cols: 2,
      rows: 6,
      startOffset,
    },
    layout: {
      showWarehouse: true,
      showMeta: true,
      showCode128: true,
      showQr: true,
      showProductName: true,
      showBarcodeText: true,
      showQtyBatch: true,
    },
    language,
  });

  const runPreview = async () => {
    if (queue.length === 0) {
      setError(t("productLocationLabels.queueEmpty"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.plLabelsPreview?.(buildRequest(), 0);
      if (!res?.ok) {
        setError(userFacingError(res!) || t("common.errors.previewFailed"));
        return;
      }
      setPreviewHtml(res.data.preview.pageHtml);
      setNotice(
        t("productLocationLabels.previewReady", {
          combinations: queue.length,
          labels: totalLabels,
          pages: res.data.estimate.pageCount,
        }),
      );
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const runExport = async () => {
    if (queue.length === 0) return;
    if (totalLabels > 10_000) {
      setError(
        t("productLocationLabels.totalExceeded", { total: totalLabels }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.plLabelsExportPdf?.(buildRequest());
      if (!res?.ok) {
        setError(userFacingError(res!) || t("common.errors.exportFailed"));
        return;
      }
      if (res.data.cancelled) {
        setNotice(t("productLocationLabels.saveCancelled"));
        return;
      }
      setNotice(t("productLocationLabels.exportOk"));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const runPrint = async () => {
    if (queue.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.plLabelsPrint?.(buildRequest());
      if (!res?.ok) {
        setError(userFacingError(res!) || t("common.errors.printFailed"));
        return;
      }
      if (res.data.cancelled) {
        setNotice(t("productLocationLabels.printCancelled"));
        return;
      }
      setNotice(t("productLocationLabels.printOk"));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const rowSelected = (key: string) => {
    if (selection.mode === "explicit") {
      return selection.includedKeys.includes(key);
    }
    return !selection.excludedKeys.includes(key);
  };

  return (
    <div className="pl-labels-page">
      <header className="pl-labels-page__header">
        <h1>{t("productLocationLabels.title")}</h1>
        <p className="pl-labels-page__hint">
          {t("productLocationLabels.printScaleHint")}
        </p>
      </header>

      {error ? <p className="pl-labels-page__error">{error}</p> : null}
      {notice ? <p className="pl-labels-page__notice">{notice}</p> : null}
      {lockedFilter ? (
        <p className="pl-labels-page__notice">
          {t("productLocationLabels.selectionLocked")}
        </p>
      ) : null}

      <section className="pl-labels-page__filters">
        <input
          value={query}
          onChange={(e) => {
            if (selection.mode === "allFiltered") {
              setNotice(t("productLocationLabels.filterChangedClearSelection"));
              clearSelection();
            }
            setQuery(e.target.value);
            setPage(1);
          }}
          placeholder={t("productLocationLabels.searchPlaceholder")}
        />
        <select
          value={filter.warehouseId ?? ""}
          onChange={(e) =>
            onFilterChange({
              warehouseId: e.target.value ? Number(e.target.value) : null,
            })
          }
        >
          <option value="">{t("productLocationLabels.allWarehouses")}</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={!!filter.includeZeroQty}
            onChange={(e) =>
              onFilterChange({ includeZeroQty: e.target.checked })
            }
          />
          {t("productLocationLabels.includeZeroQty")}
        </label>
        <button type="button" disabled={busy} onClick={() => void loadPage()}>
          {t("productLocationLabels.refresh")}
        </button>
      </section>

      <section className="pl-labels-page__selection-bar">
        <span>
          {t("productLocationLabels.selected", { count: selectedCount })}
        </span>
        <button type="button" onClick={selectPage}>
          {t("productLocationLabels.selectPage")}
        </button>
        <button type="button" onClick={selectAllFiltered}>
          {t("productLocationLabels.selectAllFiltered")}
        </button>
        <button type="button" onClick={clearSelection}>
          {t("productLocationLabels.clearSelection")}
        </button>
        <button type="button" disabled={busy} onClick={() => void addToQueue()}>
          {t("productLocationLabels.addToQueue")}
        </button>
      </section>

      <div className="pl-labels-page__body">
        <table className="pl-labels-page__table">
          <thead>
            <tr>
              <th />
              <th>{t("productLocationLabels.colReference")}</th>
              <th>{t("productLocationLabels.colBarcode")}</th>
              <th>{t("productLocationLabels.colName")}</th>
              <th>{t("productLocationLabels.colWarehouse")}</th>
              <th>{t("productLocationLabels.colLocation")}</th>
              <th>{t("productLocationLabels.colBatch")}</th>
              <th>{t("productLocationLabels.colQty")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td>
                  <input
                    type="checkbox"
                    checked={rowSelected(r.key)}
                    onChange={() => toggleKey(r.key)}
                    aria-label={r.key}
                  />
                </td>
                <td>{r.reference}</td>
                <td>{r.barcode ?? ""}</td>
                <td>{r.productName}</td>
                <td>{r.warehouseCode}</td>
                <td>{r.locationCode}</td>
                <td>{r.batchNo ?? "—"}</td>
                <td>{r.quantity}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <aside className="pl-labels-page__queue">
          <h2>
            {t("productLocationLabels.queue")} ({queue.length} / {totalLabels})
          </h2>
          <div className="pl-labels-page__queue-actions">
            <label>
              {t("productLocationLabels.sortBy")}
              <select
                value={sortField}
                onChange={(e) =>
                  setSortField(e.target.value as QueueSortField)
                }
              >
                <option value="added">
                  {t("productLocationLabels.sortAdded")}
                </option>
                <option value="product">
                  {t("productLocationLabels.sortProduct")}
                </option>
                <option value="productName">
                  {t("productLocationLabels.sortProductName")}
                </option>
                <option value="warehouse">
                  {t("productLocationLabels.sortWarehouse")}
                </option>
                <option value="location">
                  {t("productLocationLabels.sortLocation")}
                </option>
                <option value="batch">
                  {t("productLocationLabels.sortBatch")}
                </option>
              </select>
            </label>
            <label>
              <select
                value={sortDirection}
                onChange={(e) =>
                  setSortDirection(e.target.value as QueueSortDirection)
                }
                disabled={sortField === "added"}
              >
                <option value="asc">
                  {t("productLocationLabels.sortAsc")}
                </option>
                <option value="desc">
                  {t("productLocationLabels.sortDesc")}
                </option>
              </select>
            </label>
            <button
              type="button"
              onClick={() =>
                setQueue((q) => q.map((x) => ({ ...x, labelQuantity: 1 })))
              }
            >
              {t("productLocationLabels.setAllOne")}
            </button>
            <button
              type="button"
              onClick={() => {
                const n = Number(
                  window.prompt(t("productLocationLabels.bulkQtyPrompt"), "1"),
                );
                if (!Number.isInteger(n) || n < 1 || n > 999) return;
                setQueue((q) => q.map((x) => ({ ...x, labelQuantity: n })));
              }}
            >
              {t("productLocationLabels.setBulkQty")}
            </button>
            <button
              type="button"
              onClick={() =>
                setQueue((q) =>
                  q.map((x) => ({
                    ...x,
                    labelQuantity:
                      x.quantity > 0
                        ? Math.min(999, Math.floor(x.quantity))
                        : 1,
                  })),
                )
              }
            >
              {t("productLocationLabels.setFromStock")}
            </button>
            <button type="button" onClick={() => setQueue([])}>
              {t("productLocationLabels.clearQueue")}
            </button>
          </div>
          <ul>
            {queue.map((q) => (
              <li key={q.key}>
                <span>
                  {q.reference} · {q.locationCode} · {q.batchNo ?? "—"}
                </span>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={q.labelQuantity}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setQueue((list) =>
                      list.map((x) =>
                        x.key === q.key
                          ? {
                              ...x,
                              labelQuantity:
                                Number.isInteger(n) && n >= 1 && n <= 999
                                  ? n
                                  : x.labelQuantity,
                            }
                          : x,
                      ),
                    );
                  }}
                />
                <button
                  type="button"
                  onClick={() =>
                    setQueue((list) => list.filter((x) => x.key !== q.key))
                  }
                >
                  {t("productLocationLabels.remove")}
                </button>
              </li>
            ))}
          </ul>

          <div className="pl-labels-page__print-config">
            <label>
              {t("productLocationLabels.size")}
              <select
                value={`${widthMm}x${heightMm}`}
                onChange={(e) => {
                  const [w, h] = e.target.value.split("x").map(Number);
                  setWidthMm(w!);
                  setHeightMm(h!);
                }}
              >
                <option value="50x30">50 × 30</option>
                <option value="70x40">70 × 40</option>
                <option value="100x50">100 × 50</option>
                <option value="80x40">80 × 40</option>
                <option value="60x40">60 × 40</option>
              </select>
            </label>
            <label>
              {t("productLocationLabels.outputMode")}
              <select
                value={pageMode}
                onChange={(e) =>
                  setPageMode(e.target.value as "single_label" | "a4_sheet")
                }
              >
                <option value="single_label">
                  {t("productLocationLabels.roll")}
                </option>
                <option value="a4_sheet">
                  {t("productLocationLabels.a4")}
                </option>
              </select>
            </label>
            {pageMode === "a4_sheet" ? (
              <label>
                {t("productLocationLabels.startOffset")}
                <input
                  type="number"
                  min={0}
                  value={startOffset}
                  onChange={(e) => setStartOffset(Number(e.target.value) || 0)}
                />
              </label>
            ) : null}
            <button type="button" disabled={busy} onClick={() => void runPreview()}>
              {t("productLocationLabels.preview")}
            </button>
            <button type="button" disabled={busy} onClick={() => void runExport()}>
              {t("productLocationLabels.exportPdf")}
            </button>
            <button type="button" disabled={busy} onClick={() => void runPrint()}>
              {t("productLocationLabels.print")}
            </button>
          </div>
        </aside>
      </div>

      <footer className="pl-labels-page__pager">
        <button
          type="button"
          disabled={page <= 1 || busy}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          ‹
        </button>
        <span>
          {page} / {pageCount} ({totalRows})
        </span>
        <button
          type="button"
          disabled={page >= pageCount || busy}
          onClick={() => setPage((p) => p + 1)}
        >
          ›
        </button>
      </footer>

      {previewHtml ? (
        <iframe
          className="pl-labels-page__preview"
          title="preview"
          srcDoc={previewHtml}
        />
      ) : null}
    </div>
  );
}
