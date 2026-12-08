import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  OutboundOrder,
  OutboundOrderDetail,
  OutboundOrderStatus,
} from "../services/outbound/outboundTypes.js";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { FeedbackStack } from "./FeedbackBanner.js";

interface OutboundPageProps {
  client?: WarehouseMapClient;
}

export function OutboundPage({ client }: OutboundPageProps) {
  const { t } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [orders, setOrders] = useState<OutboundOrder[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<OutboundOrderDetail | null>(null);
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

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const translateErr = useCallback(
    (message: string) => {
      const key = `outbound.errors.${message}`;
      const translated = t(key);
      return translated.startsWith("outbound.errors.") ? message : translated;
    },
    [t],
  );

  const loadOrders = useCallback(async () => {
    const res = await api.outboundList!("all");
    if (!alive.current) return;
    if (!res.ok) {
      setError(userFacingError(res) || translateErr(res.error.message));
      return;
    }
    setOrders(res.data);
  }, [api, translateErr]);

  const loadDetail = useCallback(
    async (id: number) => {
      const res = await api.outboundGet!(id);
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
      const res = await api.outboundActiveLocations!(warehouseId);
      if (!alive.current) return;
      if (res.ok) {
        setLocations(res.data);
        setLocationId(res.data[0]?.id ?? null);
      }
    })();
  }, [api, warehouseId]);

  const editable =
    detail?.order.status === "draft" || detail?.order.status === "picking";
  const readOnly = detail?.order.status === "completed";
  const legacyCompleteAllowed = detail ? detail.order.order_no.startsWith("OB") : false;

  const statusLabel = (s: OutboundOrderStatus) => {
    switch (s) {
      case "draft":
        return t("outbound.statusDraft");
      case "picking":
        return t("outbound.statusPicking");
      case "completed":
        return t("outbound.statusCompleted");
      case "cancelled":
        return t("outbound.statusCancelled");
    }
  };

  const onCreate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundCreate!({ remark: remark || null });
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
      const res = await api.outboundUpdate!({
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
    if (!detail || detail.order.status !== "picking") return;
    if (!window.confirm(t("outbound.confirmComplete"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundComplete!(detail.order.id);
      if (!res.ok) {
        setError(translateErr(res.error.message));
        return;
      }
      setNotice(t("outbound.completeOk"));
      await loadOrders();
      await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onCancel = async () => {
    if (!detail || detail.order.status !== "draft") return;
    if (!window.confirm(t("outbound.confirmCancel"))) return;
    setBusy(true);
    try {
      const res = await api.outboundCancel!(detail.order.id);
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
    if (!window.confirm(t("outbound.confirmDelete"))) return;
    setBusy(true);
    try {
      const res = await api.outboundDeleteDraft!(detail.order.id);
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
      const res = await api.outboundStartPicking!(detail.order.id);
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
      setError(t("outbound.errors.UNKNOWN_PRODUCT"));
      return;
    }
    setSelectedProduct(res.data);
    setProductQuery(res.data.reference);
    setProductHits([res.data]);
    setBarcode("");
  };

  const onAddItem = async () => {
    if (!detail || !editable || !selectedProduct || locationId === null) return;
    const quantity = Number(qty);
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundUpsertItem!({
        orderId: detail.order.id,
        productId: selectedProduct.productId,
        locationId,
        batchNo: batchNo.trim() === "" ? null : batchNo,
        quantity,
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
      const res = await api.outboundRemoveItem!({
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
    <div className="outbound-page">
      <header className="outbound-page__toolbar">
        <h2>{t("outbound.title")}</h2>
        <div className="outbound-page__actions">
          <button type="button" disabled={busy} onClick={() => void onCreate()}>
            {t("outbound.newOrder")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onStart()}
          >
            {t("outbound.startPicking")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "picking" || !legacyCompleteAllowed}
            onClick={() => void onComplete()}
          >
            {t("outbound.complete")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onCancel()}
          >
            {t("outbound.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onDelete()}
          >
            {t("outbound.deleteDraft")}
          </button>
          <button
            type="button"
            disabled={!detail}
            onClick={() => window.alert(t("outbound.printSoon"))}
          >
            {t("outbound.print")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadOrders()}
          >
            {t("outbound.refresh")}
          </button>
        </div>
      </header>

      <FeedbackStack error={error} notice={notice} />

      <div className="outbound-page__body">
        <aside
          className="outbound-page__list"
          aria-label={t("outbound.orders")}
        >
          <h3>{t("outbound.orders")}</h3>
          {orders.length === 0 ? (
            <p>{t("outbound.emptyList")}</p>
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
                    <span>{statusLabel(o.status)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <main className="outbound-page__detail">
          {!detail ? (
            <p>{t("outbound.selectOrder")}</p>
          ) : (
            <>
              <section className="outbound-page__meta">
                <p>
                  {t("outbound.orderNo")}: <code>{detail.order.order_no}</code>
                </p>
                <p>
                  {t("outbound.status")}: {statusLabel(detail.order.status)}
                </p>
                {readOnly ? <p>{t("outbound.readOnly")}</p> : null}
                <label>
                  {t("outbound.remark")}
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
                  {t("outbound.saveRemark")}
                </button>
              </section>

              {editable ? (
                <section className="outbound-page__add">
                  <h3>{t("outbound.addItem")}</h3>
                  <label>
                    {t("outbound.productSearch")}
                    <div className="outbound-page__row">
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
                        {t("outbound.search")}
                      </button>
                    </div>
                  </label>
                  <label>
                    {t("outbound.barcode")}
                    <div className="outbound-page__row">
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
                        {t("outbound.search")}
                      </button>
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
                    {t("outbound.warehouse")}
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
                    {t("outbound.location")}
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
                      {locations.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.location_code}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t("outbound.batchNo")}
                    <input
                      value={batchNo}
                      onChange={(e) => setBatchNo(e.target.value)}
                    />
                  </label>
                  <label>
                    {t("outbound.qty")}
                    <input
                      value={qty}
                      onChange={(e) => setQty(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !selectedProduct || locationId === null}
                    onClick={() => void onAddItem()}
                  >
                    {t("outbound.add")}
                  </button>
                </section>
              ) : null}

              <section className="outbound-page__items">
                <h3>{t("outbound.items")}</h3>
                {detail.items.length === 0 ? (
                  <p>{t("outbound.noItems")}</p>
                ) : (
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>{t("outbound.productSearch")}</th>
                        <th>{t("outbound.location")}</th>
                        <th>{t("outbound.batchNo")}</th>
                        <th>{t("outbound.qty")}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {detail.items.map((item) => (
                        <tr key={item.id}>
                          <td>
                            {item.product_reference} — {item.product_name}
                          </td>
                          <td>
                            {item.warehouse_code} / {item.location_code}
                          </td>
                          <td>{item.batch_no ?? ""}</td>
                          <td>{item.quantity}</td>
                          <td>
                            {editable ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void onRemoveItem(item.id)}
                              >
                                {t("outbound.remove")}
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
