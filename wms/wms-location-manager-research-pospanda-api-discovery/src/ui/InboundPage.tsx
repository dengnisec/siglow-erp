import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  InboundImportPreview,
} from "../services/inboundImport/index.js";
import type {
  InboundOrder,
  InboundOrderDetail,
  InboundOrderStatus,
} from "../services/inbound/inboundTypes.js";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { FeedbackStack } from "./FeedbackBanner.js";

interface InboundPageProps {
  client?: WarehouseMapClient;
  onViewInventoryHistory?: (sourceRef: string) => void;
  onGoSmartPutaway?: () => void;
}

export function InboundPage({
  client,
  onViewInventoryHistory,
  onGoSmartPutaway,
}: InboundPageProps) {
  const { t } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [orders, setOrders] = useState<InboundOrder[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<InboundOrderDetail | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [locations, setLocations] = useState<
    Array<{ id: number; location_code: string }>
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [remark, setRemark] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [productHits, setProductHits] = useState<ProductSearchResult[]>([]);
  const [selectedProduct, setSelectedProduct] =
    useState<ProductSearchResult | null>(null);
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [locationId, setLocationId] = useState<number | null>(null);
  const [batchNo, setBatchNo] = useState("");
  const [qty, setQty] = useState("1");
  const [barcode, setBarcode] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importId, setImportId] = useState<string | null>(null);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<InboundImportPreview | null>(
    null,
  );
  const [importWarehouseId, setImportWarehouseId] = useState<number | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const translateErr = useCallback(
    (message: string) => {
      const key = `inbound.errors.${message}`;
      const translated = t(key);
      return translated.startsWith("inbound.errors.") ? message : translated;
    },
    [t],
  );

  const loadOrders = useCallback(async () => {
    const res = await api.inboundList!("all");
    if (!alive.current) return;
    if (!res.ok) {
      setError(userFacingError(res) || translateErr(res.error.message));
      return;
    }
    setOrders(res.data);
  }, [api, translateErr]);

  const loadDetail = useCallback(
    async (id: number) => {
      const res = await api.inboundGet!(id);
      if (!alive.current) return;
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        setDetail(null);
        return;
      }
      setDetail(res.data);
      setRemark(res.data.order.remark ?? "");
      setSelectedId(id);
    },
    [api, translateErr],
  );

  useEffect(() => {
    void (async () => {
      const wh = await api.listWarehouses();
      if (!alive.current) return;
      if (wh.ok) {
        setWarehouses(wh.data);
        if (wh.data[0]) setWarehouseId(wh.data[0].id);
      }
      await loadOrders();
    })();
  }, [api, loadOrders]);

  useEffect(() => {
    if (warehouseId === null) {
      setLocations([]);
      return;
    }
    void (async () => {
      const res = await api.inboundActiveLocations!(warehouseId);
      if (!alive.current) return;
      if (res.ok) {
        setLocations(res.data);
        setLocationId(res.data[0]?.id ?? null);
      }
    })();
  }, [api, warehouseId]);

  const editable =
    detail?.order.status === "draft" || detail?.order.status === "receiving";
  const readOnly = detail?.order.status === "completed";

  useEffect(() => {
    if (warehouseId != null) setImportWarehouseId(warehouseId);
    else if (warehouses[0]) setImportWarehouseId(warehouses[0].id);
  }, [warehouseId, warehouses]);

  const closeImport = useCallback(async () => {
    if (importId && api.inboundImportCancel) {
      await api.inboundImportCancel(importId);
    }
    setImportOpen(false);
    setImportId(null);
    setImportFileName(null);
    setImportPreview(null);
  }, [api, importId]);

  const onImportPick = useCallback(async () => {
    if (!detail || !editable) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const pick = await api.inboundImportPick?.();
      if (!pick || !pick.ok) {
        setError(pick ? userFacingError(pick) : t("inbound.import.unavailable"));
        return;
      }
      if (pick.data.cancelled) return;
      const parsed = await api.inboundImportParse?.(pick.data.filePath);
      if (!parsed || !parsed.ok) {
        setError(
          parsed
            ? userFacingError(parsed) || translateErr(parsed.error.message)
            : t("inbound.import.unavailable"),
        );
        return;
      }
      setImportId(parsed.data.importId);
      setImportFileName(parsed.data.fileName);
      setImportOpen(true);
      const whId = importWarehouseId ?? warehouseId;
      if (whId == null) {
        setError(t("inbound.import.needWarehouse"));
        return;
      }
      const preview = await api.inboundImportPreview?.({
        importId: parsed.data.importId,
        orderId: detail.order.id,
        warehouseId: whId,
      });
      if (!preview || !preview.ok) {
        setError(
          preview
            ? userFacingError(preview) || translateErr(preview.error.message)
            : t("inbound.import.unavailable"),
        );
        return;
      }
      setImportPreview(preview.data);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [
    api,
    detail,
    editable,
    importWarehouseId,
    warehouseId,
    t,
    translateErr,
  ]);

  const onImportPreviewRefresh = useCallback(async () => {
    if (!detail || !importId || importWarehouseId == null) return;
    setBusy(true);
    setError(null);
    try {
      const preview = await api.inboundImportPreview?.({
        importId,
        orderId: detail.order.id,
        warehouseId: importWarehouseId,
      });
      if (!preview || !preview.ok) {
        setError(
          preview
            ? userFacingError(preview) || translateErr(preview.error.message)
            : t("inbound.import.unavailable"),
        );
        return;
      }
      setImportPreview(preview.data);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [api, detail, importId, importWarehouseId, t, translateErr]);

  const onImportCommit = useCallback(async () => {
    if (!detail || !importId || importWarehouseId == null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.inboundImportCommit?.({
        importId,
        orderId: detail.order.id,
        warehouseId: importWarehouseId,
      });
      if (!res || !res.ok) {
        setError(
          res
            ? userFacingError(res) || translateErr(res.error.message)
            : t("inbound.import.unavailable"),
        );
        return;
      }
      setNotice(
        t("inbound.import.commitOk", {
          lines: res.data.linesApplied,
          qty: res.data.quantityApplied,
        }),
      );
      setImportOpen(false);
      setImportId(null);
      setImportFileName(null);
      setImportPreview(null);
      await loadDetail(detail.order.id);
      await loadOrders();
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [
    api,
    detail,
    importId,
    importWarehouseId,
    loadDetail,
    loadOrders,
    t,
    translateErr,
  ]);

  const onImportTemplate = useCallback(async () => {
    const res = await api.inboundImportTemplate?.();
    if (!res || !res.ok) {
      setError(res ? userFacingError(res) : t("inbound.import.unavailable"));
      return;
    }
    if (!res.data.cancelled) {
      setNotice(t("inbound.import.templateSaved"));
    }
  }, [api, t]);

  const statusLabel = (s: InboundOrderStatus) => {
    switch (s) {
      case "draft":
        return t("inbound.statusDraft");
      case "receiving":
        return t("inbound.statusReceiving");
      case "completed":
        return t("inbound.statusCompleted");
      case "cancelled":
        return t("inbound.statusCancelled");
    }
  };

  const onCreate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.inboundCreate!({ remark: remark || null });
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
    if (!detail || !editable) return;
    setBusy(true);
    try {
      const res = await api.inboundUpdate!({
        id: detail.order.id,
        remark,
      });
      if (!res.ok) setError(translateErr(res.error.message));
      else await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onComplete = async () => {
    if (!detail || detail.order.status !== "receiving") return;
    if (!window.confirm(t("inbound.confirmComplete"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.inboundComplete!(detail.order.id);
      if (!res.ok) {
        setError(translateErr(res.error.message));
        return;
      }
      setNotice(
        t("inbound.completeOk", {
          tasks: String(res.data.putawayTasks?.length ?? 0),
        }),
      );
      await loadOrders();
      await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onCancel = async () => {
    if (!detail || detail.order.status !== "draft") return;
    if (!window.confirm(t("inbound.confirmCancel"))) return;
    setBusy(true);
    try {
      const res = await api.inboundCancel!(detail.order.id);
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
    if (!detail || detail.order.status !== "draft") return;
    if (!window.confirm(t("inbound.confirmDelete"))) return;
    setBusy(true);
    try {
      const res = await api.inboundDeleteDraft!(detail.order.id);
      if (!res.ok) setError(translateErr(res.error.message));
      else {
        setDetail(null);
        setSelectedId(null);
        await loadOrders();
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onStart = async () => {
    if (!detail || detail.order.status !== "draft") return;
    setBusy(true);
    try {
      const res = await api.inboundStartReceiving!(detail.order.id);
      if (!res.ok) setError(translateErr(res.error.message));
      else await loadDetail(detail.order.id);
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

  const onBarcode = async () => {
    const code = barcode.trim();
    if (!code) return;
    const res = await api.findProductByBarcode(code);
    if (!res.ok) {
      setError(userFacingError(res));
      return;
    }
    if (!res.data) {
      setError(t("inbound.errors.UNKNOWN_PRODUCT"));
      return;
    }
    setSelectedProduct(res.data);
    setProductQuery(res.data.reference);
    setProductHits([res.data]);
    setBarcode("");
  };

  const onAddItem = async () => {
    if (!detail || !editable || !selectedProduct || locationId === null) return;
    const receivedQty = Number(qty);
    setBusy(true);
    setError(null);
    try {
      const res = await api.inboundUpsertItem!({
        orderId: detail.order.id,
        productId: selectedProduct.productId,
        locationId,
        batchNo: batchNo.trim() === "" ? null : batchNo,
        receivedQty,
      });
      if (!res.ok) {
        setError(translateErr(res.error.message));
        return;
      }
      setQty("1");
      setBatchNo("");
      await loadDetail(detail.order.id);
      await loadOrders();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onRemoveItem = async (itemId: number) => {
    if (!detail || !editable) return;
    setBusy(true);
    try {
      const res = await api.inboundRemoveItem!({
        orderId: detail.order.id,
        itemId,
      });
      if (!res.ok) setError(translateErr(res.error.message));
      else await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <div className="inbound-page">
      <header className="inbound-page__toolbar">
        <h2>{t("inbound.title")}</h2>
        <div className="inbound-page__actions">
          <button type="button" disabled={busy} onClick={() => void onCreate()}>
            {t("inbound.newOrder")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || !editable}
            onClick={() => void onImportPick()}
          >
            {t("inbound.import.batchImport")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onImportTemplate()}
          >
            {t("inbound.import.downloadTemplate")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onStart()}
          >
            {t("inbound.startReceiving")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "receiving"}
            onClick={() => void onComplete()}
          >
            {t("inbound.complete")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onCancel()}
          >
            {t("inbound.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onDelete()}
          >
            {t("inbound.deleteDraft")}
          </button>
          <button
            type="button"
            disabled={!detail}
            onClick={() => window.alert(t("inbound.printSoon"))}
          >
            {t("inbound.print")}
          </button>
          <button
            type="button"
            disabled={!detail}
            onClick={() => {
              if (detail) onViewInventoryHistory?.(detail.order.order_no);
            }}
          >
            {t("inventoryAudit.viewInventoryHistory")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadOrders()}
          >
            {t("inbound.refresh")}
          </button>
        </div>
      </header>

      <FeedbackStack error={error} notice={notice} />

      {importOpen ? (
        <section className="inbound-page__import" aria-label={t("inbound.import.title")}>
          <header className="inbound-page__import-head">
            <h3>{t("inbound.import.title")}</h3>
            <p>{t("inbound.import.hint")}</p>
            {importFileName ? (
              <p>
                {t("inbound.import.file")}: {importFileName}
              </p>
            ) : null}
          </header>
          <div className="inbound-page__row">
            <label>
              {t("inbound.warehouse")}
              <select
                value={importWarehouseId ?? ""}
                disabled={busy}
                onChange={(e) => {
                  const id =
                    e.target.value === "" ? null : Number(e.target.value);
                  setImportWarehouseId(id);
                }}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy || !importId || importWarehouseId == null}
              onClick={() => void onImportPreviewRefresh()}
            >
              {t("inbound.import.refreshPreview")}
            </button>
            <button
              type="button"
              disabled={busy || !importPreview?.canCommit}
              onClick={() => void onImportCommit()}
            >
              {t("inbound.import.commit")}
            </button>
            <button type="button" disabled={busy} onClick={() => void closeImport()}>
              {t("inbound.import.close")}
            </button>
          </div>
          {importPreview ? (
            <>
              <p>
                {t("inbound.import.summary", {
                  total: importPreview.totalRows,
                  ok: importPreview.okCount,
                  error: importPreview.errorCount,
                })}
              </p>
              <div className="inbound-page__import-table-wrap">
                <table className="inbound-page__import-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>{t("inbound.import.colReference")}</th>
                      <th>{t("inbound.import.colBarcode")}</th>
                      <th>{t("inbound.import.colLocation")}</th>
                      <th>{t("inbound.import.colQty")}</th>
                      <th>{t("inbound.import.colBatch")}</th>
                      <th>{t("inbound.import.colStatus")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importPreview.rows.slice(0, 200).map((row) => (
                      <tr
                        key={`${row.rowNumber}-${row.reference}-${row.locationCode}`}
                        className={
                          row.status === "error"
                            ? "inbound-page__import-row--error"
                            : undefined
                        }
                      >
                        <td>{row.rowNumber}</td>
                        <td>{row.reference}</td>
                        <td>{row.barcode}</td>
                        <td>{row.locationCode}</td>
                        <td>{row.qty}</td>
                        <td>{row.batchNo ?? ""}</td>
                        <td>
                          {row.status === "ok"
                            ? [
                                t("inbound.import.rowOk"),
                                ...(row.warnings ?? []).map((code) =>
                                  translateErr(code),
                                ),
                              ].join(" · ")
                            : row.errors
                                .map((code) => translateErr(code))
                                .join("; ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      <div className="inbound-page__body">
        <aside className="inbound-page__list" aria-label={t("inbound.orders")}>
          <h3>{t("inbound.orders")}</h3>
          {orders.length === 0 ? (
            <p>{t("inbound.emptyList")}</p>
          ) : (
            <ul>
              {orders.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    className={
                      selectedId === o.id ? "is-active" : undefined
                    }
                    onClick={() => void loadDetail(o.id)}
                  >
                    <strong>{o.order_no}</strong>
                    <span>{statusLabel(o.status)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <main className="inbound-page__detail">
          {!detail ? (
            <p>{t("inbound.selectOrder")}</p>
          ) : (
            <>
              <section className="inbound-page__meta">
                <dl className="inbound-page__meta-grid">
                  <div>
                    <dt>{t("inbound.orderNo")}</dt>
                    <dd>
                      <code>{detail.order.order_no}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>{t("inbound.status")}</dt>
                    <dd>
                      <span
                        className={`inbound-page__status inbound-page__status--${detail.order.status}`}
                      >
                        {statusLabel(detail.order.status)}
                      </span>
                    </dd>
                  </div>
                </dl>
                <p className="inbound-page__hint">{t("inbound.twoStageHint")}</p>
                {readOnly ? (
                  <p className="inbound-page__readonly">{t("inbound.readOnly")}</p>
                ) : null}
                {detail.putawayTasks?.length ? (
                  <div className="inbound-page__putaway">
                    <header className="inbound-page__section-head">
                      <h3>{t("inbound.putawayTasks")}</h3>
                      {onGoSmartPutaway ? (
                        <button
                          type="button"
                          className="inbound-page__primary"
                          onClick={onGoSmartPutaway}
                        >
                          {t("inbound.goSmartPutaway")}
                        </button>
                      ) : null}
                    </header>
                    <ul className="inbound-page__putaway-list">
                      {detail.putawayTasks.map((task) => (
                        <li key={task.id}>
                          <code>{task.taskNo}</code>
                          <span
                            className={`inbound-page__badge inbound-page__badge--${task.status}`}
                          >
                            {task.status}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <div className="inbound-page__row inbound-page__remark-row">
                  <label>
                    {t("inbound.remark")}
                    <input
                      value={remark}
                      disabled={!editable || busy}
                      onChange={(e) => setRemark(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={!editable || busy}
                    onClick={() => void onSaveRemark()}
                  >
                    {t("inbound.saveRemark")}
                  </button>
                </div>
              </section>

              {editable ? (
                <section className="inbound-page__add">
                  <header className="inbound-page__section-head">
                    <h3>{t("inbound.addItem")}</h3>
                  </header>
                  <div className="inbound-page__form-grid">
                    <label className="inbound-page__form-span">
                      {t("inbound.productSearch")}
                      <div className="inbound-page__row">
                        <input
                          value={productQuery}
                          onChange={(e) => setProductQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void onSearchProduct();
                          }}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onSearchProduct()}
                        >
                          {t("inbound.search")}
                        </button>
                      </div>
                    </label>
                    <label className="inbound-page__form-span">
                      {t("inbound.barcode")}
                      <div className="inbound-page__row">
                        <input
                          value={barcode}
                          onChange={(e) => setBarcode(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void onBarcode();
                          }}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onBarcode()}
                        >
                          {t("inbound.search")}
                        </button>
                      </div>
                    </label>
                    {productHits.length > 0 ? (
                      <div className="inbound-page__form-span">
                        <select
                          value={selectedProduct?.productId ?? ""}
                          onChange={(e) => {
                            const id = Number(e.target.value);
                            setSelectedProduct(
                              productHits.find((p) => p.productId === id) ?? null,
                            );
                          }}
                          aria-label={t("inbound.productSearch")}
                        >
                          {productHits.map((p) => (
                            <option key={p.productId} value={p.productId}>
                              {p.reference} — {p.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                    <label>
                      {t("inbound.warehouse")}
                      <select
                        value={warehouseId ?? ""}
                        onChange={(e) =>
                          setWarehouseId(
                            e.target.value === ""
                              ? null
                              : Number(e.target.value),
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
                      {t("inbound.location")}
                      <select
                        value={locationId ?? ""}
                        onChange={(e) =>
                          setLocationId(
                            e.target.value === ""
                              ? null
                              : Number(e.target.value),
                          )
                        }
                      >
                        {locations.length === 0 ? (
                          <option value="">
                            {t("inbound.errors.NO_RECEIVING_LOCATION")}
                          </option>
                        ) : null}
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.location_code}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t("inbound.batchNo")}
                      <input
                        value={batchNo}
                        onChange={(e) => setBatchNo(e.target.value)}
                      />
                    </label>
                    <label>
                      {t("inbound.qty")}
                      <input
                        value={qty}
                        onChange={(e) => setQty(e.target.value)}
                      />
                    </label>
                    <div className="inbound-page__form-actions">
                      <button
                        type="button"
                        className="inbound-page__primary"
                        disabled={
                          busy ||
                          !selectedProduct ||
                          locationId === null
                        }
                        onClick={() => void onAddItem()}
                      >
                        {t("inbound.add")}
                      </button>
                    </div>
                  </div>
                </section>
              ) : null}

              <section className="inbound-page__items">
                <header className="inbound-page__section-head">
                  <h3>{t("inbound.items")}</h3>
                </header>
                {detail.items.length > 0 ? (
                  <div className="inbound-page__metrics" role="group">
                    <div className="inbound-page__metric">
                      <span className="inbound-page__metric-label">
                        {t("inbound.lineCount")}
                      </span>
                      <span className="inbound-page__metric-value">
                        {detail.items.length}
                      </span>
                    </div>
                    <div className="inbound-page__metric inbound-page__metric--accent">
                      <span className="inbound-page__metric-label">
                        {t("inbound.totalQty")}
                      </span>
                      <span className="inbound-page__metric-value">
                        {detail.items.reduce(
                          (sum, item) => sum + Number(item.received_qty || 0),
                          0,
                        )}
                      </span>
                    </div>
                  </div>
                ) : null}
                {detail.items.length === 0 ? (
                  <p className="inbound-page__empty">{t("inbound.noItems")}</p>
                ) : (
                  <div className="inbound-page__table-wrap">
                    <table className="import-page__table inbound-page__table">
                      <thead>
                        <tr>
                          <th>{t("inbound.reference")}</th>
                          <th>{t("inbound.ean")}</th>
                          <th>{t("inbound.productName")}</th>
                          <th>{t("inbound.location")}</th>
                          <th>{t("inbound.batchNo")}</th>
                          <th className="inbound-page__num">{t("inbound.qty")}</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {detail.items.map((item) => (
                          <tr key={item.id}>
                            <td className="inbound-page__ref">
                              {item.product_reference}
                            </td>
                            <td className="inbound-page__ean">
                              {item.product_barcode ?? ""}
                            </td>
                            <td>{item.product_name}</td>
                            <td>
                              {item.warehouse_code} / {item.location_code}
                            </td>
                            <td>{item.batch_no ?? ""}</td>
                            <td className="inbound-page__num">
                              {item.received_qty}
                            </td>
                            <td>
                              {editable ? (
                                <button
                                  type="button"
                                  className="inbound-page__danger"
                                  disabled={busy}
                                  onClick={() => void onRemoveItem(item.id)}
                                >
                                  {t("inbound.remove")}
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
