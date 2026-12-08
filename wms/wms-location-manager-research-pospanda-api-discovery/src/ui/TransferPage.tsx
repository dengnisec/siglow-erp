import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  TransferOrder,
  TransferOrderDetail,
  TransferOrderStatus,
} from "../services/transfer/transferTypes.js";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { FeedbackStack } from "./FeedbackBanner.js";

interface TransferPageProps {
  client?: WarehouseMapClient;
}

export function TransferPage({ client }: TransferPageProps) {
  const { t } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [orders, setOrders] = useState<TransferOrder[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<TransferOrderDetail | null>(null);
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
  const [sourceLocationId, setSourceLocationId] = useState<number | null>(null);
  const [targetLocationId, setTargetLocationId] = useState<number | null>(null);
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
      const key = `transfer.errors.${message}`;
      const translated = t(key);
      return translated.startsWith("transfer.errors.") ? message : translated;
    },
    [t],
  );

  const loadOrders = useCallback(async () => {
    const res = await api.transferList!("all");
    if (!alive.current) return;
    if (!res.ok) {
      setError(userFacingError(res) || translateErr(res.error.message));
      return;
    }
    setOrders(res.data);
  }, [api, translateErr]);

  const loadDetail = useCallback(
    async (id: number) => {
      const res = await api.transferGet!(id);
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
      const res = await api.transferActiveLocations!(warehouseId);
      if (!alive.current) return;
      if (res.ok) {
        setLocations(res.data);
        setSourceLocationId(res.data[0]?.id ?? null);
        setTargetLocationId(res.data[1]?.id ?? res.data[0]?.id ?? null);
      }
    })();
  }, [api, warehouseId]);

  const editable =
    detail?.order.status === "draft" ||
    detail?.order.status === "transferring";
  const readOnly = detail?.order.status === "completed";

  const statusLabel = (s: TransferOrderStatus) => {
    switch (s) {
      case "draft":
        return t("transfer.statusDraft");
      case "transferring":
        return t("transfer.statusTransferring");
      case "completed":
        return t("transfer.statusCompleted");
      case "cancelled":
        return t("transfer.statusCancelled");
    }
  };

  const onCreate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.transferCreate!({ remark: remark || null });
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
      const res = await api.transferUpdate!({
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
    if (!detail || detail.order.status !== "transferring") return;
    if (!window.confirm(t("transfer.confirmComplete"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.transferComplete!(detail.order.id);
      if (!res.ok) {
        setError(translateErr(res.error.message));
        return;
      }
      setNotice(t("transfer.completeOk"));
      await loadOrders();
      await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onCancel = async () => {
    if (!detail || detail.order.status !== "draft") return;
    if (!window.confirm(t("transfer.confirmCancel"))) return;
    setBusy(true);
    try {
      const res = await api.transferCancel!(detail.order.id);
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
    if (!window.confirm(t("transfer.confirmDelete"))) return;
    setBusy(true);
    try {
      const res = await api.transferDeleteDraft!(detail.order.id);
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
      const res = await api.transferStart!(detail.order.id);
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
      setError(t("transfer.errors.UNKNOWN_PRODUCT"));
      return;
    }
    setSelectedProduct(res.data);
    setProductQuery(res.data.reference);
    setProductHits([res.data]);
    setBarcode("");
  };

  const onAddItem = async () => {
    if (
      !detail ||
      !editable ||
      !selectedProduct ||
      sourceLocationId === null ||
      targetLocationId === null
    ) {
      return;
    }
    const quantity = Number(qty);
    setBusy(true);
    setError(null);
    try {
      const res = await api.transferUpsertItem!({
        orderId: detail.order.id,
        productId: selectedProduct.productId,
        sourceLocationId,
        targetLocationId,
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
      const res = await api.transferRemoveItem!({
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
    <div className="transfer-page">
      <header className="transfer-page__toolbar">
        <h2>{t("transfer.title")}</h2>
        <div className="transfer-page__actions">
          <button type="button" disabled={busy} onClick={() => void onCreate()}>
            {t("transfer.newOrder")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onStart()}
          >
            {t("transfer.startTransfer")}
          </button>
          <button
            type="button"
            disabled={
              busy || !detail || detail.order.status !== "transferring"
            }
            onClick={() => void onComplete()}
          >
            {t("transfer.complete")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onCancel()}
          >
            {t("transfer.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !detail || detail.order.status !== "draft"}
            onClick={() => void onDelete()}
          >
            {t("transfer.deleteDraft")}
          </button>
          <button
            type="button"
            disabled={!detail}
            onClick={() => window.alert(t("transfer.printSoon"))}
          >
            {t("transfer.print")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadOrders()}
          >
            {t("transfer.refresh")}
          </button>
        </div>
      </header>

      <FeedbackStack error={error} notice={notice} />

      <div className="transfer-page__body">
        <aside
          className="transfer-page__list"
          aria-label={t("transfer.orders")}
        >
          <h3>{t("transfer.orders")}</h3>
          {orders.length === 0 ? (
            <p>{t("transfer.emptyList")}</p>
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

        <main className="transfer-page__detail">
          {!detail ? (
            <p>{t("transfer.selectOrder")}</p>
          ) : (
            <>
              <section className="transfer-page__meta">
                <p>
                  {t("transfer.orderNo")}: <code>{detail.order.order_no}</code>
                </p>
                <p>
                  {t("transfer.status")}: {statusLabel(detail.order.status)}
                </p>
                {readOnly ? <p>{t("transfer.readOnly")}</p> : null}
                <label>
                  {t("transfer.remark")}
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
                  {t("transfer.saveRemark")}
                </button>
              </section>

              {editable ? (
                <section className="transfer-page__add">
                  <h3>{t("transfer.addItem")}</h3>
                  <label>
                    {t("transfer.productSearch")}
                    <div className="transfer-page__row">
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
                        {t("transfer.search")}
                      </button>
                    </div>
                  </label>
                  <label>
                    {t("transfer.barcode")}
                    <div className="transfer-page__row">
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
                        {t("transfer.search")}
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
                    {t("transfer.warehouse")}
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
                    {t("transfer.sourceLocation")}
                    <select
                      value={sourceLocationId ?? ""}
                      onChange={(e) =>
                        setSourceLocationId(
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
                    {t("transfer.targetLocation")}
                    <select
                      value={targetLocationId ?? ""}
                      onChange={(e) =>
                        setTargetLocationId(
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
                    {t("transfer.batchNo")}
                    <input
                      value={batchNo}
                      onChange={(e) => setBatchNo(e.target.value)}
                    />
                  </label>
                  <label>
                    {t("transfer.qty")}
                    <input
                      value={qty}
                      onChange={(e) => setQty(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !selectedProduct ||
                      sourceLocationId === null ||
                      targetLocationId === null
                    }
                    onClick={() => void onAddItem()}
                  >
                    {t("transfer.add")}
                  </button>
                </section>
              ) : null}

              <section className="transfer-page__items">
                <h3>{t("transfer.items")}</h3>
                {detail.items.length === 0 ? (
                  <p>{t("transfer.noItems")}</p>
                ) : (
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>{t("transfer.productSearch")}</th>
                        <th>{t("transfer.sourceLocation")}</th>
                        <th>{t("transfer.targetLocation")}</th>
                        <th>{t("transfer.batchNo")}</th>
                        <th>{t("transfer.qty")}</th>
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
                            {item.source_warehouse_code} /{" "}
                            {item.source_location_code}
                          </td>
                          <td>
                            {item.target_warehouse_code} /{" "}
                            {item.target_location_code}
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
                                {t("transfer.remove")}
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
