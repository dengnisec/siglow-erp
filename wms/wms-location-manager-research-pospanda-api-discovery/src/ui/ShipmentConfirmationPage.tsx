import { useCallback, useEffect, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { formatOrderListTitle } from "./orderListLabel.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import { getWarehouseMapClient, userFacingError, type WarehouseMapClient } from "./wmsApiClient.js";
import type { IpcResult } from "../shared/ipc.js";

interface ShipmentConfirmationPageProps {
  client?: WarehouseMapClient;
  initialOutboundOrderId?: number | null;
  onInitialOutboundOrderIdConsumed?: () => void;
}

export function ShipmentConfirmationPage({
  client,
  initialOutboundOrderId = null,
  onInitialOutboundOrderIdConsumed,
}: ShipmentConfirmationPageProps) {
  const { t, language } = useTranslation();
  const { actor, operatorId, permissionRole } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const [eligibleRows, setEligibleRows] = useState<Array<Record<string, unknown>>>([]);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [orderIdInput, setOrderIdInput] = useState("");
  const [partialPolicy, setPartialPolicy] = useState<"FULL_ONLY" | "ALLOW_PARTIAL">("FULL_ONLY");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [txRows, setTxRows] = useState<Array<Record<string, unknown>>>([]);
  const [backorder, setBackorder] = useState<{
    outboundOrderId: number;
    warehouseId: number;
    shipmentId: number;
    missingTotal: number;
    items: Array<{
      productId: number;
      productReference: string;
      missingQuantity: number;
      onHand: number;
      available: number;
    }>;
  } | null>(null);

  const formatError = useCallback(
    (err: unknown): string => {
      if (err && typeof err === "object" && "ok" in err && (err as IpcResult<unknown>).ok === false) {
        return userFacingError(err as IpcResult<unknown>);
      }
      const msg = err instanceof Error ? err.message : String(err);
      const key = `shipment.errors.${msg}`;
      const labeled = t(key);
      return labeled !== key ? labeled : msg;
    },
    [t],
  );

  const showError = useCallback(
    (err: unknown) => {
      setError(formatError(err));
    },
    [formatError],
  );

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const [eligibleRes, shipmentRes] = await Promise.all([
        api.shipmentEligibleOrdersPage?.({}),
        api.shipmentPage?.({}),
      ]);
      if (!eligibleRes?.ok) throw new Error(eligibleRes?.error?.message ?? t("common.errors.loadFailed"));
      if (!shipmentRes?.ok) throw new Error(shipmentRes?.error?.message ?? t("common.errors.loadFailed"));
      setEligibleRows(eligibleRes.data.rows);
      setRows(shipmentRes.data.rows);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }, [api, showError]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (initialOutboundOrderId == null) return;
    setOrderIdInput(String(initialOutboundOrderId));
    setNotice(t("shipment.jumpOrderFilled", { orderId: initialOutboundOrderId }));
    onInitialOutboundOrderIdConsumed?.();
  }, [initialOutboundOrderId, onInitialOutboundOrderIdConsumed, t]);

  const loadDetail = useCallback(
    async (shipmentId: number, options?: { keepPreview?: boolean; skipPreview?: boolean }) => {
      setSelectedId(shipmentId);
      if (!options?.keepPreview && !options?.skipPreview) setPreview(null);
      setBusy(true);
      setError(null);
      try {
        const res = await api.shipmentDetail?.(shipmentId);
        if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.detailFailed"));
        setDetail(res.data);
        const tx = await api.shipmentTransactionsPage?.({ shipmentId });
        if (tx?.ok) setTxRows(tx.data.rows);
        else setTxRows([]);
        const status = String(
          (res.data.shipment as Record<string, unknown> | undefined)?.status ?? "",
        );
        if (!options?.keepPreview && !options?.skipPreview && ["draft", "ready"].includes(status)) {
          const prev = await api.shipmentPreview?.({
            shipmentId,
            actor: actor.trim() || operatorId,
            role: permissionRole,
          });
          if (prev?.ok) setPreview(prev.data);
        }
      } catch (err) {
        showError(err);
      } finally {
        setBusy(false);
      }
    },
    [actor, api, operatorId, permissionRole, showError],
  );

  const onUseOrder = async (row: Record<string, unknown>) => {
    const orderId = Number(row.id);
    const draftId = row.draft_shipment_id == null ? null : Number(row.draft_shipment_id);
    if (draftId != null) {
      await loadDetail(draftId);
      setOrderIdInput(String(orderId));
      return;
    }
    setOrderIdInput(String(orderId));
    setBusy(true);
    setError(null);
    try {
      const res = await api.shipmentCreate?.({
        outboundOrderId: orderId,
        partialPolicy,
        actor: actor.trim() || operatorId,
        role: permissionRole,
      });
      if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.createFailed"));
      setNotice(t("shipment.createOk", { shipmentNo: res.data.shipmentNo }));
      await refresh();
      await loadDetail(res.data.shipmentId);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onCreate = async () => {
    const orderId = Number(orderIdInput.trim());
    if (!Number.isInteger(orderId) || orderId <= 0) {
      setError(t("shipment.invalidOrderId"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.shipmentCreate?.({
        outboundOrderId: orderId,
        partialPolicy,
        actor: actor.trim() || operatorId,
        role: permissionRole,
      });
      if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.createFailed"));
      setNotice(t("shipment.createOk", { shipmentNo: res.data.shipmentNo }));
      await refresh();
      await loadDetail(res.data.shipmentId);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onPreview = async () => {
    if (selectedId == null) {
      setError(t("shipment.selectFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.shipmentPreview?.({
        shipmentId: selectedId,
        actor: actor.trim() || operatorId,
        role: permissionRole,
      });
      if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.previewFailed"));
      setPreview(res.data);
      setNotice(
        t("shipment.previewOk", {
          qty: String(res.data.confirmableQuantityTotal ?? ""),
        }),
      );
      await loadDetail(selectedId, { keepPreview: true });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onConfirm = async (partial: boolean) => {
    if (selectedId == null) {
      setError(t("shipment.selectFirst"));
      return;
    }
    const token = preview?.snapshotToken != null ? String(preview.snapshotToken) : null;
    if (!token) {
      setError(t("shipment.previewRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const key = `ui-${selectedId}-${Date.now()}`;
      const res = partial
        ? await api.shipmentConfirmPartial?.({
            shipmentId: selectedId,
            idempotencyKey: key,
            snapshotToken: token,
            actor: actor.trim() || operatorId,
            role: permissionRole,
          })
        : await api.shipmentConfirm?.({
            shipmentId: selectedId,
            idempotencyKey: key,
            snapshotToken: token,
            actor: actor.trim() || operatorId,
            role: permissionRole,
          });
      if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.confirmFailed"));
      setNotice(
        t("shipment.confirmOk", {
          qty: String(res.data.confirmedQuantity),
          status: res.data.shipmentStatus,
        }),
      );
      setPreview(null);
      await refresh();
      await loadDetail(selectedId);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onCancel = async () => {
    if (selectedId == null) {
      setError(t("shipment.selectFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.shipmentCancel?.({
        shipmentId: selectedId,
        actor: actor.trim() || operatorId,
        role: permissionRole,
        reason: "ui_cancel",
      });
      if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.cancelFailed"));
      setNotice(t("shipment.cancelOk"));
      setPreview(null);
      await refresh();
      await loadDetail(selectedId);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onBackorderPreview = async () => {
    if (selectedId == null) return;
    setBusy(true);
    setError(null);
    setBackorder(null);
    try {
      const res = await api.shipmentBackorderPreview?.({
        shipmentId: selectedId,
        actor: actor.trim() || operatorId,
      });
      if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.previewFailed"));
      setBackorder(res.data);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onBackorderCreate = async () => {
    if (selectedId == null) return;
    if (!backorder) return;
    if (!window.confirm(t("shipment.backorderConfirm"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.shipmentBackorderCreate?.({
        shipmentId: selectedId,
        actor: actor.trim() || operatorId,
      });
      if (!res?.ok) throw new Error(res?.error?.message ?? t("common.errors.createFailed"));
      setNotice(t("shipment.backorderCreateOk", { backorderNo: res.data.backorderOrderNo }));
      setBackorder(null);
      await refresh();
      await loadDetail(selectedId);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onExportShippable = async () => {
    if (selectedId == null) {
      setError(t("shipment.selectFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.shipmentExportShippable?.({
        shipmentId: selectedId,
        role: permissionRole,
      });
      if (!res?.ok) throw res ?? new Error(t("common.errors.exportFailed"));
      if (res.data.cancelled) return;
      setNotice(
        t("shipment.exportOk", {
          count: String(res.data.rowCount),
          path: res.data.path,
        }),
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const shipment = detail?.shipment as Record<string, unknown> | undefined;
  const items = (detail?.items as Array<Record<string, unknown>> | undefined) ?? [];
  const itemsScope = String(detail?.itemsScope ?? "shipment_items");
  const isOrderLineView = itemsScope === "order_lines";
  const shipmentStatus = shipment ? String(shipment.status) : "";
  const afterConfirmShip =
    shipmentStatus === "partially_confirmed" ||
    shipmentStatus === "confirmed" ||
    shipmentStatus === "confirming";

  const shipItemRows = useMemo(() => {
    const rows = items.map((item) => {
      const requested = isOrderLineView
        ? Math.max(0, Number(item.ordered_quantity ?? 0) - Number(item.cancelled_quantity ?? 0))
        : Number(item.requested_ship_quantity ?? 0);
      const confirmed = Number(item.confirmed_ship_quantity ?? 0);
      const shippedOnOrder = Number(item.shipped_quantity ?? 0);
      const shipQty = isOrderLineView
        ? Math.max(shippedOnOrder, confirmed)
        : afterConfirmShip
          ? confirmed
          : requested;
      let rowClass: string | undefined;
      if (requested > 0 && afterConfirmShip) {
        if (shipQty === 0) rowClass = "data-table__row--ship-missing";
        else if (shipQty < requested) rowClass = "data-table__row--ship-short";
      }
      let shipCellClass = "num";
      if (afterConfirmShip && requested > 0) {
        if (shipQty === 0) shipCellClass += " data-table__cell--warn";
        else if (shipQty < requested) shipCellClass += " data-table__cell--short";
      }
      const statusRank = rowClass === "data-table__row--ship-missing" ? 0 : rowClass === "data-table__row--ship-short" ? 1 : 2;
      return { item, requested, shipQty, rowClass, shipCellClass, statusRank };
    });
    return rows.sort((a, b) => {
      if (a.statusRank !== b.statusRank) return a.statusRank - b.statusRank;
      return String(a.item.product_reference ?? "").localeCompare(String(b.item.product_reference ?? ""), undefined, {
        numeric: true,
      });
    });
  }, [afterConfirmShip, isOrderLineView, items]);

  const hasShipIssues = shipItemRows.some((row) => row.rowClass != null);
  const canConfirmFull = String(preview?.canConfirmFull ?? "") === "true";
  const hasPreviewToken = Boolean(preview?.snapshotToken);
  const draftOpen = shipmentStatus === "draft" || shipmentStatus === "ready";
  const shipmentAllowsPartial = String(shipment?.partial_policy ?? "") === "ALLOW_PARTIAL";

  const partialPolicyLabel =
    String(shipment?.partial_policy ?? "") === "ALLOW_PARTIAL"
      ? t("shipment.partialPolicyAllowPartial")
      : t("shipment.partialPolicyFullOnly");

  return (
    <section className="outbound-page shipment-page">
      <div className="shipment-page__top">
        <h2>{t("shipment.title")}</h2>
        <div className="shipment-page__top-tools">
          <label>
            {t("shipment.orderId")}
            <input value={orderIdInput} onChange={(e) => setOrderIdInput(e.target.value)} />
          </label>
          <label>
            {t("shipment.partialPolicy")}
            <select
              value={partialPolicy}
              onChange={(e) => setPartialPolicy(e.target.value as "FULL_ONLY" | "ALLOW_PARTIAL")}
            >
              <option value="FULL_ONLY">{t("shipment.partialPolicyFullOnly")}</option>
              <option value="ALLOW_PARTIAL">{t("shipment.partialPolicyAllowPartial")}</option>
            </select>
          </label>
          <button type="button" disabled={busy} onClick={() => void onCreate()}>
            {t("shipment.createDraft")}
          </button>
          <button type="button" disabled={busy} onClick={() => void refresh()}>
            {t("shipment.refresh")}
          </button>
        </div>
      </div>

      {error ? <p className="error">{error}</p> : null}
      {notice ? <p className="notice">{notice}</p> : null}

      <div className="outbound-page__body shipment-page__body">
        <aside className="outbound-page__list" aria-label={t("shipment.list")}>
          <h3>{t("shipment.eligibleOrders")}</h3>
          {eligibleRows.length === 0 ? (
            <>
              <p className="muted">{t("shipment.eligibleNone")}</p>
              <p className="muted shipment-page__eligible-hint">{t("shipment.eligibleNoneHint")}</p>
            </>
          ) : (
            <ul className="shipment-page__order-list">
              {eligibleRows.map((row) => {
                const title = formatOrderListTitle(
                  row.customer_name as string | null,
                  (row.required_ship_date ?? row.order_date) as string | null,
                  String(row.order_no ?? row.id),
                  language,
                );
                return (
                  <li key={`eligible-${String(row.id)}`}>
                    <button
                      type="button"
                      className="shipment-page__list-title"
                      disabled={busy}
                      onClick={() => void onUseOrder(row)}
                    >
                      <strong>{title}</strong>
                      <span>
                        {translateCode(t, "common.status", row.status)} · {t("shipment.remainingToShip")}{" "}
                        {String(row.remaining_to_ship ?? 0)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <h3>{t("shipment.drafts")}</h3>
          {rows.length === 0 ? (
            <p className="muted">{t("shipment.none")}</p>
          ) : (
            <ul>
              {rows.map((row) => {
                const shipmentNo = String(row.shipment_no ?? row.id);
                const title = formatOrderListTitle(
                  row.customer_name as string | null,
                  (row.required_ship_date ?? row.order_date) as string | null,
                  shipmentNo,
                  language,
                );
                return (
                  <li key={String(row.id)}>
                    <button
                      type="button"
                      className={selectedId === Number(row.id) ? "is-active" : undefined}
                      onClick={() => void loadDetail(Number(row.id))}
                    >
                      <strong>{title}</strong>
                      <span>
                        {translateCode(t, "common.status", row.status)}
                        {title !== shipmentNo ? ` · ${shipmentNo}` : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <main className="outbound-page__detail shipment-page__detail">
          {shipment ? (
            <>
              <div className="shipment-page__head">
                <div className="shipment-page__head-text">
                  <h3>{String(shipment.shipment_no ?? t("shipment.detailTitle"))}</h3>
                  <span className="muted">
                    {t("shipment.orderId")} {String(shipment.outbound_order_id)} · {partialPolicyLabel}
                  </span>
                </div>
                <span className="shipment-page__status-badge">
                  {translateCode(t, "common.status", shipment.status)}
                </span>
                <div className="outbound-page__actions shipment-page__actions">
                  {draftOpen ? (
                    <>
                      <button
                        type="button"
                        className="shipment-page__btn-primary"
                        disabled={busy || !hasPreviewToken || (!canConfirmFull && !shipmentAllowsPartial)}
                        onClick={() => void onConfirm(!canConfirmFull)}
                      >
                        {t("shipment.confirmShip")}
                      </button>
                      <button type="button" disabled={busy} onClick={() => void onPreview()}>
                        {t("shipment.preview")}
                      </button>
                      <button type="button" disabled={busy} onClick={() => void onCancel()}>
                        {t("shipment.cancelDraft")}
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    className="shipment-page__btn-export-invoice"
                    disabled={busy}
                    onClick={() => void onExportShippable()}
                  >
                    {t("shipment.exportShippable")}
                  </button>
                  {shipmentStatus === "partially_confirmed" ? (
                    <button
                      type="button"
                      className="shipment-page__btn-backorder"
                      disabled={busy}
                      onClick={() => void onBackorderPreview()}
                    >
                      {t("shipment.backorderAudit")}
                    </button>
                  ) : null}
                </div>
              </div>

              <dl className="shipment-page__metrics">
                <div>
                  <dt>{t("shipment.pickedQty")}</dt>
                  <dd>{String(shipment.picked_quantity)}</dd>
                </div>
                <div>
                  <dt>{t("shipment.shippedQty")}</dt>
                  <dd>{String(shipment.shipped_quantity)}</dd>
                </div>
                <div>
                  <dt>{t("shipment.shortQty")}</dt>
                  <dd>{String(shipment.short_quantity)}</dd>
                </div>
                {preview ? (
                  <>
                    <div>
                      <dt>{t("shipment.confirmable")}</dt>
                      <dd>{String(preview.confirmableQuantityTotal)}</dd>
                    </div>
                    <div>
                      <dt>{t("shipment.remaining")}</dt>
                      <dd>{String(preview.remainingQuantityTotal)}</dd>
                    </div>
                    <div>
                      <dt>{t("shipment.canConfirmFull")}</dt>
                      <dd>{canConfirmFull ? t("common.yes") : t("common.no")}</dd>
                    </div>
                  </>
                ) : null}
              </dl>
              {preview && Array.isArray(preview.warnings) && preview.warnings.length > 0 ? (
                <p className="shipment-page__warn">
                  {t("shipment.warnings")}:{" "}
                  {(preview.warnings as string[])
                    .map((warning) => {
                      const key = `shipment.errors.${warning}`;
                      const label = t(key);
                      return label === key ? warning : label;
                    })
                    .join(" · ")}
                </p>
              ) : null}

              {backorder ? (
                <section className="shipment-page__panel">
                  <h4>{t("shipment.backorderReviewTitle")}</h4>
                  <p>
                    {t("shipment.backorderMissingTotal", {
                      count: String(backorder.missingTotal),
                    })}
                  </p>
                  <ul className="shipment-page__backorder-list">
                    {backorder.items.map((i) => (
                      <li key={String(i.productId)}>
                        {i.productReference} ·{" "}
                        {t("shipment.missingQty", {
                          qty: String(i.missingQuantity),
                        })}{" "}
                        · {t("shipment.onHand")}{" "}
                        {String(i.onHand)} · {t("shipment.available")} {String(i.available)}
                      </li>
                    ))}
                  </ul>
                  <div className="outbound-page__actions">
                    <button type="button" disabled={busy} onClick={() => void onBackorderCreate()}>
                      {t("shipment.backorderCreate")}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setBackorder(null)}>
                      {t("shipment.backorderCancel")}
                    </button>
                  </div>
                </section>
              ) : null}

              <section className="shipment-page__section">
                <div className="outbound-page__section-head">
                  <h4>{t("shipment.items")}</h4>
                  {hasShipIssues ? (
                    <span className="shipment-items-legend">
                      <span className="shipment-legend-pill shipment-legend-pill--missing">
                        {t("shipment.shipRowMissingHint")}
                      </span>
                      <span className="shipment-legend-pill shipment-legend-pill--short">
                        {t("shipment.shipRowShortHint")}
                      </span>
                    </span>
                  ) : null}
                </div>
                {items.length === 0 ? (
                  <p className="muted">{t("shipment.itemsEmpty")}</p>
                ) : (
                  <div className="table-frame shipment-page__table-wrap">
                    <table className="data-table shipment-page__items-table">
                      <thead>
                        <tr>
                          <th>{t("shipment.colReference")}</th>
                          <th>{t("shipment.colProductName")}</th>
                          <th>{t("shipment.colBarcode")}</th>
                          <th className="num">{t("shipment.colRequiredQty")}</th>
                          <th className="num">{t("shipment.colShipQty")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shipItemRows.map(({ item, requested, shipQty, rowClass, shipCellClass }) => (
                          <tr key={String(item.id)} className={rowClass}>
                            <td>{String(item.product_reference ?? "—")}</td>
                            <td>{String(item.product_name ?? "—")}</td>
                            <td>{String(item.product_barcode ?? "—")}</td>
                            <td className="num">{requested}</td>
                            <td className={shipCellClass}>{shipQty}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <details className="shipment-page__tx">
                <summary>
                  {t("shipment.transactions")}
                  {txRows.length > 0 ? ` (${txRows.length})` : ""}
                </summary>
                {txRows.length === 0 ? (
                  <p className="muted">{t("shipment.noTransactions")}</p>
                ) : (
                  <ul className="shipment-page__tx-list">
                    {txRows.map((tx) => (
                      <li key={String(tx.id)}>
                        {String(tx.transaction_no)} · Δ{String(tx.quantity_delta)} ·{" "}
                        {String(tx.quantity_before)}→{String(tx.quantity_after)}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </>
          ) : (
            <p className="muted">{t("shipment.selectHint")}</p>
          )}
        </main>
      </div>
    </section>
  );
}
