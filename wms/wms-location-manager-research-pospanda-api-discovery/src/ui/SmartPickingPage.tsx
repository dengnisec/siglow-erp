import { useCallback, useEffect, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { SmartPickingPlanPanel } from "./SmartPickingPlanPanel.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";

interface SmartPickingPageProps {
  client?: WarehouseMapClient;
}

type Tab =
  | "dashboard"
  | "orders"
  | "plans"
  | "compare"
  | "load"
  | "congestion"
  | "runs"
  | "policy";

export function SmartPickingPage({ client: clientProp }: SmartPickingPageProps) {
  const { t } = useTranslation();
  const client = useMemo(() => {
    if (clientProp) return clientProp;
    try {
      return getWarehouseMapClient();
    } catch {
      return null;
    }
  }, [clientProp]);

  const [tab, setTab] = useState<Tab>("dashboard");
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouses, setWarehouses] = useState<Array<{ id: number; name: string; code: string }>>(
    [],
  );
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [policies, setPolicies] = useState<Array<Record<string, unknown>>>([]);
  const [load, setLoad] = useState<Array<Record<string, unknown>>>([]);
  const [congestion, setCongestion] = useState<Array<Record<string, unknown>>>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { progress, runWithProgress } = useOperationProgress();

  const refresh = useCallback(async () => {
    if (!client || !warehouseId) {
      if (!client) setError("Run npm run dev:desktop for full IPC.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const [d, o, r, p, l, c] = await Promise.all([
        client.smartPickingDashboard?.({ warehouseId }),
        client.smartPickingOrdersPage?.({ warehouseId }),
        client.smartPickingRunsPage?.({ warehouseId }),
        client.smartPickingPolicies?.({ warehouseId }),
        client.smartPickingOperatorLoad?.({ warehouseId }),
        client.smartPickingCongestion?.({ warehouseId }),
      ]);
      if (d?.ok) setDashboard(d.data);
      if (o?.ok) setOrders(o.data.items);
      if (r?.ok) setRuns(r.data);
      if (p?.ok) setPolicies(p.data);
      if (l?.ok) setLoad(l.data);
      if (c?.ok) setCongestion(c.data);
    } finally {
      setBusy(false);
    }
  }, [client, warehouseId]);

  useEffect(() => {
    void (async () => {
      if (!client) return;
      const res = await client.listWarehouses();
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      setWarehouses(res.data ?? []);
      if (!warehouseId && res.data?.[0]) setWarehouseId(res.data[0].id);
    })();
  }, [client, warehouseId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const preview = async (orderId: number) => {
    if (!client) return;
    setBusy(true);
    setError(null);
    try {
      await runWithProgress(t("smartPicking.preview"), async () => {
        const res = await client.smartPickingPreview?.({ orderId });
        if (!res?.ok) {
          setError(res ? userFacingError(res) : t("common.errors.previewFailed"));
          return;
        }
        setSelectedOrderId(orderId);
        setTab("plans");
      });
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: "dashboard", label: t("smartPicking.tabDashboard") },
    { key: "orders", label: t("smartPicking.tabOrders") },
    { key: "plans", label: t("smartPicking.tabPlans") },
    { key: "compare", label: t("smartPicking.tabCompare") },
    { key: "load", label: t("smartPicking.tabLoad") },
    { key: "congestion", label: t("smartPicking.tabCongestion") },
    { key: "runs", label: t("smartPicking.tabRuns") },
    { key: "policy", label: t("smartPicking.tabPolicy") },
  ];

  return (
    <section className="page smart-picking-page" aria-label={t("smartPicking.title")}>
      <header className="page-header">
        <h1>{t("smartPicking.title")}</h1>
        <p className="muted">{t("smartPicking.subtitle")}</p>
      </header>

      <div className="toolbar">
        <label>
          {t("smartPicking.warehouse")}
          <select
            value={warehouseId ?? ""}
            onChange={(e) => setWarehouseId(Number(e.target.value))}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void refresh()} disabled={busy}>
          {t("smartPicking.refresh")}
        </button>
      </div>

      <FeedbackStack error={error} />
      <OperationProgressBar progress={progress} />

      <div className="tabs" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            className={tab === item.key ? "is-active" : ""}
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "dashboard" && dashboard ? (
        <div className="panel metrics">
          <p>
            {t("smartPicking.metricPendingOrders")}: {String(dashboard.pendingOptimizeOrders)}
          </p>
          <p>
            {t("smartPicking.metricAvgLocations")}: {String(dashboard.avgLocations ?? "—")}
          </p>
          <p>
            {t("smartPicking.metricAvgDistance")}: {String(dashboard.avgDistance ?? "—")}
          </p>
          <p>
            {t("smartPicking.metricFullCase")}: {String(dashboard.fullCasePickRatio ?? "—")}
          </p>
          <p>
            {t("smartPicking.metricExpired")}: {String(dashboard.expiredPreviews)}
          </p>
          <p>
            {t("smartPicking.metricIncomplete")}: {String(dashboard.dataIncompleteSkus)}
          </p>
        </div>
      ) : null}

      {tab === "orders" ? (
        <div className="panel">
          <div className="table-frame">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t("smartPicking.colOrder")}</th>
                <th>{t("smartPicking.colStatus")}</th>
                <th>{t("smartPicking.colPriority")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={String(o.id)}>
                  <td>{String(o.order_no ?? o.id)}</td>
                  <td>{translateCode(t, "common.status", o.status)}</td>
                  <td>{translateCode(t, "common.priority", o.priority ?? "normal")}</td>
                  <td>
                    <button type="button" onClick={() => void preview(Number(o.id))}>
                      {t("smartPicking.preview")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      ) : null}

      {tab === "plans" || tab === "compare" ? (
        client && selectedOrderId ? (
          <SmartPickingPlanPanel
            orderId={selectedOrderId}
            warehouseId={warehouseId}
            client={client}
            disabled={busy}
            showCompare={tab === "compare"}
            className="panel"
            onCommitted={() => void refresh()}
          />
        ) : (
          <p className="muted">{t("smartPicking.noRun")}</p>
        )
      ) : null}

      {tab === "load" ? (
        <ul>
          {load.map((r, i) => (
            <li key={i}>
              {t("smartPicking.loadLine", {
                operator: String(r.operator_id),
                tasks: t("common.tasks"),
                count: String(r.open_task_count),
              })}
            </li>
          ))}
        </ul>
      ) : null}

      {tab === "congestion" ? (
        <ul>
          {congestion.map((r, i) => (
            <li key={i}>
              {t("smartPicking.congestionLine", {
                place: String(r.aisle ?? r.location_id ?? "—"),
                scoreLabel: t("common.score"),
                score: String(r.congestion_score),
                quality: translateCode(t, "common.dataQuality", r.quality),
              })}
            </li>
          ))}
        </ul>
      ) : null}

      {tab === "runs" ? (
        <ul>
          {runs.map((r) => (
            <li key={String(r.id)}>
              {t("smartPicking.historyLine", {
                runNo: String(r.run_no),
                order: t("common.order"),
                orderId: String(r.order_id),
                status: translateCode(t, "common.status", r.status),
              })}
            </li>
          ))}
        </ul>
      ) : null}

      {tab === "policy" ? <ReadableRecordPanel data={policies[0] ?? {}} /> : null}
    </section>
  );
}
