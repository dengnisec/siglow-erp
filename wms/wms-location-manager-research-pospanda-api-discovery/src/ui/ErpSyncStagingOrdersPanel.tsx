import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import type {
  StagingOrderPage,
  StagingOrderStatus,
  StagingOutboundOrderDetail,
  StagingOutboundOrderLine,
} from "../services/integration/stagingOutboundTypes.js";
import type { KeysetCursor } from "../services/inventoryAudit/inventoryAuditTypes.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import type { IpcResult } from "../shared/ipc.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import { DetailDialog } from "./DetailDialog.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { formatOrderListTitle } from "./orderListLabel.js";
import { getWarehouseMapClient, userFacingError, type WarehouseMapClient } from "./wmsApiClient.js";

const ORDER_STATUSES: StagingOrderStatus[] = [
  "imported",
  "validating",
  "needs_review",
  "ready",
  "conflict",
  "cancelled",
  "rejected",
  "promoted",
];

function isLineMatchOk(matchStatus: StagingOutboundOrderLine["match_status"]): boolean {
  return matchStatus === "matched" || matchStatus === "manual_matched";
}

function lineNeedsAttention(line: StagingOutboundOrderLine): boolean {
  return line.line_status === "active" && !isLineMatchOk(line.match_status);
}

export interface ErpSyncStagingOrdersPanelProps {
  client?: WarehouseMapClient;
  /** When omitted, lists staging orders across all integration sources. */
  sourceId?: number;
  onPromoted?: (outboundOrderId: number) => void;
  showListHeader?: boolean;
  /** Increment to reload the current list page (e.g. after ERP scan). */
  refreshSignal?: number;
  autoRefresh?: boolean;
}

export function ErpSyncStagingOrdersPanel({
  client,
  sourceId,
  onPromoted,
  showListHeader = true,
  refreshSignal,
  autoRefresh = false,
}: ErpSyncStagingOrdersPanelProps) {
  const { t, language } = useTranslation();
  const { actor } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [orders, setOrders] = useState<StagingOrderPage | null>(null);
  const [statusFilter, setStatusFilter] = useState<StagingOrderStatus | "">("");
  const [warehouseFilter, setWarehouseFilter] = useState<number | "">("");
  const [search, setSearch] = useState("");
  const [ordersCursor, setOrdersCursor] = useState<KeysetCursor | null>(null);
  const [ordersCursorStack, setOrdersCursorStack] = useState<Array<KeysetCursor | null>>([]);
  const [orderDetail, setOrderDetail] = useState<StagingOutboundOrderDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [reviewWarehouseId, setReviewWarehouseId] = useState<number | "">("");
  const [reviewLineProducts, setReviewLineProducts] = useState<Record<number, number | null>>({});
  const [reviewReason, setReviewReason] = useState("");
  const [lineProductQuery, setLineProductQuery] = useState<Record<number, string>>({});
  const [lineProductHits, setLineProductHits] = useState<Record<number, ProductSearchResult[]>>({});

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await api.listWarehouses();
      if (alive.current && res.ok) setWarehouses(res.data);
    })();
  }, [api]);

  const showError = useCallback((result: Extract<IpcResult<unknown>, { ok: false }>) => {
    setError(userFacingError(result) || result.error.message);
  }, []);

  const loadOrders = useCallback(
    async (cursor: KeysetCursor | null) => {
      const res = await api.erpSyncStagingOrdersList?.({
        ...(sourceId != null ? { sourceId } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(warehouseFilter ? { warehouseId: warehouseFilter } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
        cursor,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setOrders(res.data);
    },
    [api, sourceId, statusFilter, warehouseFilter, search, showError],
  );

  useEffect(() => {
    setOrdersCursor(null);
    setOrdersCursorStack([]);
    void loadOrders(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceId, statusFilter, warehouseFilter, search]);

  useEffect(() => {
    if (refreshSignal == null) return;
    void loadOrders(ordersCursor);
  }, [refreshSignal, loadOrders, ordersCursor]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void loadOrders(ordersCursor);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadOrders, ordersCursor]);

  const loadOrderDetail = useCallback(
    async (id: number) => {
      const res = await api.erpSyncStagingOrderDetail?.(id);
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setOrderDetail(res.data);
      setReviewWarehouseId(res.data.warehouse_id ?? "");
      setReviewLineProducts(Object.fromEntries(res.data.lines.map((line) => [line.id, line.product_id])));
      setReviewReason("");
      setLineProductQuery({});
      setLineProductHits({});
    },
    [api, showError],
  );

  const handleSearchLineProduct = useCallback(
    async (lineId: number) => {
      const query = lineProductQuery[lineId]?.trim();
      if (!query) return;
      const res = await api.searchProducts(query);
      if (!alive.current) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setLineProductHits((prev) => ({ ...prev, [lineId]: res.data }));
    },
    [api, lineProductQuery, showError],
  );

  const handleManualReviewSubmit = useCallback(async () => {
    if (!orderDetail) return;
    if (!actor.trim()) {
      setError(t("auth.loginRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.erpSyncStagingOrderManualReview?.({
        orderId: orderDetail.id,
        warehouseId: reviewWarehouseId === "" ? null : reviewWarehouseId,
        lineMatches: Object.entries(reviewLineProducts).map(([lineId, productId]) => ({
          lineId: Number(lineId),
          productId,
        })),
        reviewedBy: actor.trim(),
        reason: reviewReason.trim() || null,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setOrderDetail(res.data);
      setNotice(t("inventoryAudit.erpSync.reviewSaved"));
      await loadOrders(ordersCursor);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [
    api,
    orderDetail,
    actor,
    reviewWarehouseId,
    reviewLineProducts,
    reviewReason,
    loadOrders,
    ordersCursor,
    showError,
    t,
  ]);

  const handleCancelLine = useCallback(
    async (lineId: number) => {
      if (!orderDetail) return;
      if (!actor.trim()) {
        setError(t("auth.loginRequired"));
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const res = await api.erpSyncStagingOrderCancelLine?.({
          orderId: orderDetail.id,
          lineId,
          cancelledBy: actor.trim(),
        });
        if (!res) return;
        if (!res.ok) {
          showError(res);
          return;
        }
        setOrderDetail(res.data);
        await loadOrders(ordersCursor);
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [api, orderDetail, actor, loadOrders, ordersCursor, showError, t],
  );

  const handlePromote = useCallback(async () => {
    if (!orderDetail) return;
    const actorName = actor.trim();
    if (!actorName) {
      setError(t("auth.loginRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const preview = await api.erpSyncStagingOrderPromotionPreview?.(orderDetail.id);
      if (!preview) return;
      if (!preview.ok) {
        showError(preview);
        return;
      }
      if (!preview.data.valid) {
        setError(`${t("inventoryAudit.erpSync.promotePreviewIssues")} ${preview.data.issues.join("; ")}`);
        return;
      }
      if (!window.confirm(t("inventoryAudit.erpSync.promoteConfirm"))) return;
      const res = await api.erpSyncStagingOrderPromote?.({
        stagingOrderId: orderDetail.id,
        actor: actorName,
        expectedUpdatedAt: orderDetail.updated_at,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("inventoryAudit.erpSync.promoteSuccess", { orderNo: res.data.order.order_no }));
      setOrderDetail(null);
      await loadOrders(ordersCursor);
      onPromoted?.(res.data.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [api, orderDetail, actor, loadOrders, ordersCursor, onPromoted, showError, t]);

  const ordersNext = useCallback(() => {
    if (!orders?.nextCursor) return;
    setOrdersCursorStack((stack) => [...stack, ordersCursor]);
    setOrdersCursor(orders.nextCursor);
    void loadOrders(orders.nextCursor);
  }, [orders, ordersCursor, loadOrders]);

  const ordersBack = useCallback(() => {
    setOrdersCursorStack((stack) => {
      if (stack.length === 0) return stack;
      const prev = stack[stack.length - 1] ?? null;
      setOrdersCursor(prev);
      void loadOrders(prev);
      return stack.slice(0, -1);
    });
  }, [loadOrders]);

  const sortedOrderLines = useMemo(() => {
    if (!orderDetail) return [];
    return [...orderDetail.lines].sort((a, b) => {
      const aNeed = lineNeedsAttention(a) ? 0 : 1;
      const bNeed = lineNeedsAttention(b) ? 0 : 1;
      if (aNeed !== bNeed) return aNeed - bNeed;
      return a.line_no - b.line_no;
    });
  }, [orderDetail]);

  const linesNeedingAttention = useMemo(
    () => sortedOrderLines.filter((line) => lineNeedsAttention(line)).length,
    [sortedOrderLines],
  );

  const stagingReviewFooter =
    orderDetail && orderDetail.status !== "promoted" ? (
      <div className="erp-sync-order-detail__review erp-sync-order-detail__review--footer">
        <h4>{t("inventoryAudit.erpSync.manualReview")}</h4>
        <div className="erp-sync-review-form">
          <label>
            {t("inventoryAudit.erpSync.assignWarehouse")}
            <select
              value={reviewWarehouseId}
              onChange={(e) => setReviewWarehouseId(e.target.value ? Number(e.target.value) : "")}
            >
              <option value="">{t("inventoryAudit.erpSync.noDefaultWarehouse")}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} - {w.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("inventoryAudit.erpSync.reviewedByLabel")}
            <span className="auth-current-operator">{actor || "—"}</span>
          </label>
          <label className="erp-sync-review-form__reason">
            {t("inventoryAudit.erpSync.reasonLabel")}
            <input
              type="text"
              value={reviewReason}
              onChange={(e) => setReviewReason(e.target.value)}
              autoComplete="off"
            />
          </label>
          <button type="button" onClick={() => void handleManualReviewSubmit()} disabled={busy}>
            {t("inventoryAudit.erpSync.submitReview")}
          </button>
        </div>
      </div>
    ) : null;

  const orderListTitle = (o: StagingOutboundOrderDetail | StagingOrderPage["rows"][number]) =>
    formatOrderListTitle(
      o.customer_name,
      o.required_ship_date ?? o.order_date,
      o.order_no,
      language,
    );

  return (
    <>
      <FeedbackStack error={error} notice={notice} />

      <section className="erp-sync-panel erp-sync-panel--list">
        {showListHeader ? (
          <div className="erp-sync-panel__head">
            <h3>{t("inventoryAudit.erpSync.tabOrders")}</h3>
            <p className="muted">{t("inventoryAudit.erpSync.openOrderHint")}</p>
          </div>
        ) : null}
        <div className="erp-sync-filters">
          <label>
            {t("inventoryAudit.erpSync.filterStatus")}
            <select
              value={statusFilter}
              disabled={busy}
              onChange={(e) => setStatusFilter(e.target.value as StagingOrderStatus | "")}
            >
              <option value="">{t("inventoryAudit.erpSync.allStatuses")}</option>
              {ORDER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`inventoryAudit.erpSync.orderStatusValues.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("inventoryAudit.erpSync.filterWarehouse")}
            <select
              value={warehouseFilter}
              disabled={busy}
              onChange={(e) => setWarehouseFilter(e.target.value ? Number(e.target.value) : "")}
            >
              <option value="">{t("inventoryAudit.erpSync.allWarehouses")}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code}
                </option>
              ))}
            </select>
          </label>
          <label className="erp-sync-search">
            {t("inventoryAudit.erpSync.search")}
            <input value={search} disabled={busy} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <button type="button" disabled={busy} onClick={() => void loadOrders(ordersCursor)}>
            {t("common.refresh")}
          </button>
        </div>
        <div className="erp-sync-table-wrap">
          <table className="erp-sync-table erp-sync-table--interactive">
            <thead>
              <tr>
                <th>{t("inventoryAudit.erpSync.orderNo")}</th>
                <th>{t("inventoryAudit.erpSync.externalOrderNo")}</th>
                <th>{t("inventoryAudit.erpSync.orderStatus")}</th>
                <th>{t("inventoryAudit.erpSync.customerName")}</th>
              </tr>
            </thead>
            <tbody>
              {(orders?.rows ?? []).map((o) => {
                const title = orderListTitle(o);
                return (
                  <tr
                    key={o.id}
                    className={orderDetail?.id === o.id ? "is-selected" : ""}
                    onClick={() => void loadOrderDetail(o.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void loadOrderDetail(o.id);
                      }
                    }}
                    tabIndex={0}
                    role="button"
                  >
                    <td>
                      <strong>{title}</strong>
                      {title !== o.order_no ? <div className="muted">{o.order_no}</div> : null}
                    </td>
                    <td>{o.external_order_no ?? "-"}</td>
                    <td>
                      <span className={`erp-sync-order-status erp-sync-order-status--${o.status}`}>
                        {t(`inventoryAudit.erpSync.orderStatusValues.${o.status}`)}
                      </span>
                    </td>
                    <td>{o.customer_name ?? "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!orders || orders.rows.length === 0 ? (
          <p className="erp-sync-msg">{t("inventoryAudit.erpSync.noOrders")}</p>
        ) : null}
        <div className="erp-sync-pager">
          <button type="button" disabled={ordersCursorStack.length === 0} onClick={ordersBack}>
            {t("inventoryAudit.erpSync.back")}
          </button>
          <button type="button" disabled={!orders?.hasMore} onClick={ordersNext}>
            {t("inventoryAudit.erpSync.next")}
          </button>
        </div>
      </section>

      <DetailDialog
        open={!!orderDetail}
        title={t("inventoryAudit.erpSync.orderDetailTitle")}
        onClose={() => setOrderDetail(null)}
        wide
        footer={stagingReviewFooter}
      >
        {orderDetail ? (
          <div className="erp-sync-order-detail erp-sync-order-detail--dialog">
            <header className="erp-sync-order-detail__header">
              <div>
                <p className="erp-sync-order-detail__subtitle">{orderListTitle(orderDetail)}</p>
                {orderListTitle(orderDetail) !== orderDetail.order_no ? (
                  <p className="muted">{orderDetail.order_no}</p>
                ) : null}
              </div>
              <span className={`erp-sync-order-detail__badge erp-sync-order-detail__badge--${orderDetail.status}`}>
                {t(`inventoryAudit.erpSync.orderStatusValues.${orderDetail.status}`)}
              </span>
            </header>

            <section className="erp-sync-order-detail__summary">
              <dl className="erp-sync-overview__facts">
                <dt>{t("inventoryAudit.erpSync.externalOrderNo")}</dt>
                <dd>{orderDetail.external_order_no ?? "-"}</dd>
                <dt>{t("inventoryAudit.erpSync.customerName")}</dt>
                <dd>{orderDetail.customer_name ?? "-"}</dd>
              </dl>
              {orderDetail.status === "promoted" ? (
                <p className="erp-sync-msg erp-sync-msg--ok">
                  {t("inventoryAudit.erpSync.alreadyPromoted", {
                    orderId: orderDetail.promoted_outbound_order_id ?? "",
                  })}
                </p>
              ) : orderDetail.status === "ready" ? (
                <button
                  type="button"
                  className="erp-sync-order-detail__promote"
                  onClick={() => void handlePromote()}
                  disabled={busy}
                >
                  {t("inventoryAudit.erpSync.promote")}
                </button>
              ) : null}
            </section>

            <section className="erp-sync-order-detail__lines">
              <div className="erp-sync-order-detail__lines-head">
                <h4>{t("inventoryAudit.erpSync.orderLinesTitle")}</h4>
                {linesNeedingAttention > 0 ? (
                  <span className="erp-sync-lines-attention-badge">
                    {t("inventoryAudit.erpSync.linesNeedReview", { count: linesNeedingAttention })}
                  </span>
                ) : null}
              </div>
              <div className="erp-sync-table-wrap erp-sync-lines-table-wrap">
                <table className="erp-sync-table erp-sync-lines-table">
                  <thead>
                    <tr>
                      <th>{t("inventoryAudit.erpSync.lineNo")}</th>
                      <th>{t("inventoryAudit.erpSync.productReference")}</th>
                      <th>{t("inventoryAudit.erpSync.orderedQuantity")}</th>
                      <th>{t("inventoryAudit.erpSync.matchStatus")}</th>
                      <th>{t("inventoryAudit.erpSync.assignProduct")}</th>
                      <th>{t("inventoryAudit.erpSync.lineActions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedOrderLines.map((line) => {
                      const matched = isLineMatchOk(line.match_status);
                      const needsAttention = lineNeedsAttention(line);
                      const assignedProductId = reviewLineProducts[line.id] ?? line.product_id;
                      return (
                        <tr
                          key={line.id}
                          className={needsAttention ? "is-match-issue" : matched ? "is-match-ok" : ""}
                        >
                          <td>{line.line_no}</td>
                          <td>{line.product_reference_snapshot ?? "-"}</td>
                          <td>{line.ordered_quantity}</td>
                          <td>
                            {matched ? (
                              <span className="erp-sync-match-ok">
                                {t("inventoryAudit.erpSync.matchedProduct", {
                                  productId: assignedProductId ?? "-",
                                })}
                              </span>
                            ) : (
                              <span className="erp-sync-match-issue">
                                {t(`inventoryAudit.erpSync.matchStatusValues.${line.match_status}`)}
                              </span>
                            )}
                          </td>
                          <td>
                            {needsAttention ? (
                              <div className="erp-sync-line-table__assign">
                                <div className="erp-sync-line-table__search">
                                  <input
                                    type="text"
                                    placeholder={t("inventoryAudit.erpSync.searchProductPlaceholder")}
                                    value={lineProductQuery[line.id] ?? ""}
                                    onChange={(e) =>
                                      setLineProductQuery((prev) => ({ ...prev, [line.id]: e.target.value }))
                                    }
                                    onKeyDown={(e) => e.stopPropagation()}
                                  />
                                  <button type="button" onClick={() => void handleSearchLineProduct(line.id)}>
                                    {t("inventoryAudit.erpSync.search")}
                                  </button>
                                </div>
                                {(lineProductHits[line.id] ?? []).length > 0 ? (
                                  <div className="erp-sync-line-table__hits">
                                    {(lineProductHits[line.id] ?? []).map((hit) => (
                                      <button
                                        key={hit.productId}
                                        type="button"
                                        className={
                                          reviewLineProducts[line.id] === hit.productId ? "is-selected" : undefined
                                        }
                                        onClick={() =>
                                          setReviewLineProducts((prev) => ({
                                            ...prev,
                                            [line.id]: hit.productId,
                                          }))
                                        }
                                      >
                                        {hit.reference} — {hit.name}
                                      </button>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          <td>
                            {needsAttention ? (
                              <button type="button" onClick={() => void handleCancelLine(line.id)} disabled={busy}>
                                {t("inventoryAudit.erpSync.cancelLine")}
                              </button>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : null}
      </DetailDialog>
    </>
  );
}
