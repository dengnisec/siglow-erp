import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { isReplenishNeedRule } from "../services/operationsDashboard/operationsAlertEnrichment.js";
import { DetailDialog } from "./DetailDialog.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { useAuth, useOperatorIdentity } from "../auth/AuthContext.js";
import { getWarehouseMapClient, userFacingError } from "./wmsApiClient";

type Tab =
  | "overview"
  | "alerts"
  | "aging"
  | "capacity"
  | "putaway"
  | "picking"
  | "cycle"
  | "replenishment"
  | "accuracy"
  | "trends"
  | "map"
  | "queue"
  | "policies"
  | "runs";

export function OperationsDashboardPage() {
  const { t, language } = useTranslation();
  const { isSuperuser } = useAuth();
  const { actor, operatorId, permissionRole } = useOperatorIdentity();
  const api = useMemo(() => getWarehouseMapClient(), []);
  const [tab, setTab] = useState<Tab>("overview");
  const [role, setRole] = useState<"operator" | "supervisor">(permissionRole);
  const effectiveRole = isSuperuser ? role : permissionRole;
  const [error, setError] = useState("");
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouses, setWarehouses] = useState<Array<{ id: number; code: string; name: string }>>(
    [],
  );
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [alerts, setAlerts] = useState<Array<Record<string, unknown>>>([]);
  const [selectedAlert, setSelectedAlert] = useState<Record<string, unknown> | null>(null);
  const [policies, setPolicies] = useState<Array<Record<string, unknown>>>([]);
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [trends, setTrends] = useState<Record<string, unknown> | null>(null);
  const [mapAlerts, setMapAlerts] = useState<Array<Record<string, unknown>>>([]);
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const { progress, runWithProgress } = useOperationProgress();

  useEffect(() => {
    void (async () => {
      const res = await api.listWarehouses();
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      const list = res.data as Array<{ id: number; code: string; name: string }>;
      setWarehouses(list);
      if (!warehouseId && list[0]) setWarehouseId(list[0].id);
    })();
  }, [api, warehouseId]);

  const loadOverview = useCallback(async () => {
    if (!warehouseId || !api.operationsDashboard) return;
    setError("");
    const res = await api.operationsDashboard({ warehouseId, role: effectiveRole });
    if (!res.ok) {
      setError(userFacingError(res));
      return;
    }
    setDashboard(res.data);
  }, [api, warehouseId, effectiveRole]);

  const loadAlerts = useCallback(
    async (module?: string) => {
      if (!warehouseId || !api.operationsAlertsPage) return;
      const res = await api.operationsAlertsPage({
        warehouseId,
        role: effectiveRole,
        module: module ?? null,
        limit: 100,
      });
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      const data = res.data as { items?: Array<Record<string, unknown>> };
      setAlerts(data.items ?? []);
    },
    [api, warehouseId, effectiveRole],
  );

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (tab === "alerts" || tab === "queue") void loadAlerts();
    if (tab === "aging") void loadAlerts("aging");
    if (tab === "capacity") void loadAlerts("capacity");
    if (tab === "putaway") void loadAlerts("putaway");
    if (tab === "picking") void loadAlerts("picking");
    if (tab === "cycle") void loadAlerts("cycle_count");
    if (tab === "replenishment") void loadAlerts("replenishment");
    if (tab === "accuracy") void loadAlerts("accuracy");
    if (tab === "policies" && api.operationsPolicies && warehouseId) {
      void api.operationsPolicies({ warehouseId, role: effectiveRole }).then((res) => {
        if (res.ok) setPolicies(res.data as unknown as Array<Record<string, unknown>>);
      });
    }
    if (tab === "runs" && api.operationsRunsPage && warehouseId) {
      void api.operationsRunsPage({ warehouseId, role: effectiveRole }).then((res) => {
        if (res.ok) setRuns(res.data as unknown as Array<Record<string, unknown>>);
      });
    }
    if (tab === "trends" && api.operationsTrends && warehouseId) {
      void api.operationsTrends({ warehouseId, role: effectiveRole }).then((res) => {
        if (res.ok) setTrends(res.data);
      });
    }
    if (tab === "map" && api.operationsMapAlerts && warehouseId) {
      void api.operationsMapAlerts({ warehouseId, role: effectiveRole }).then((res) => {
        if (res.ok) setMapAlerts(res.data as unknown as Array<Record<string, unknown>>);
      });
    }
  }, [tab, loadAlerts, api, warehouseId, effectiveRole]);

  const runPreview = async () => {
    const previewRun = api.operationsRunPreview;
    if (!warehouseId || !previewRun) return;
    setBusy(true);
    setError("");
    try {
      await runWithProgress(t("operations.runPreview"), async () => {
      const res = await previewRun({
        warehouseId,
        role: effectiveRole,
        createdBy: actor.trim() || operatorId,
        clientEventId: `ops-prev-${Date.now()}`,
      });
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      setPreview(res.data);
      });
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    const commitRun = api.operationsRunCommit;
    if (!warehouseId || !commitRun) return;
    setBusy(true);
    setError("");
    try {
      await runWithProgress(t("operations.runCommit"), async () => {
      const res = await commitRun({
        warehouseId,
        role: effectiveRole,
        createdBy: actor.trim() || operatorId,
        clientEventId: `ops-commit-${Date.now()}`,
      });
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      setPreview(res.data);
      await loadOverview();
      await loadAlerts();
      });
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (alertId: number) => {
    if (!api.operationsAlertDetail) return;
    const res = await api.operationsAlertDetail({ alertId, role: effectiveRole });
    if (!res.ok) {
      setError(userFacingError(res));
      return;
    }
    setSelectedAlert(res.data);
  };

  const act = async (
    action: "ack" | "assign" | "snooze" | "resolve" | "reopen",
    alertId: number,
  ) => {
    setError("");
    if (action === "ack" && api.operationsAlertAcknowledge) {
      const res = await api.operationsAlertAcknowledge({
        alertId,
        role: effectiveRole,
        actorId: "ui",
        clientEventId: `ack-${alertId}-${Date.now()}`,
      });
      if (!res.ok) setError(userFacingError(res));
    }
    if (action === "assign" && api.operationsAlertAssign) {
      const res = await api.operationsAlertAssign({
        alertId,
        role: effectiveRole,
        assigneeId: "operator-1",
        actorId: "ui",
        clientEventId: `asg-${alertId}-${Date.now()}`,
      });
      if (!res.ok) setError(userFacingError(res));
    }
    if (action === "snooze" && api.operationsAlertSnooze) {
      const until = new Date(Date.now() + 2 * 3600_000).toISOString();
      const res = await api.operationsAlertSnooze({
        alertId,
        role: effectiveRole,
        snoozeUntil: until,
        reason: "ui-snooze",
        actorId: "ui",
        clientEventId: `snz-${alertId}-${Date.now()}`,
      });
      if (!res.ok) setError(userFacingError(res));
    }
    if (action === "resolve" && api.operationsAlertResolve) {
      const res = await api.operationsAlertResolve({
        alertId,
        role: effectiveRole,
        reason: "handled in ops center",
        close: true,
        actorId: "ui",
        clientEventId: `rsv-${alertId}-${Date.now()}`,
      });
      if (!res.ok) setError(userFacingError(res));
    }
    if (action === "reopen" && api.operationsAlertReopen) {
      const res = await api.operationsAlertReopen({
        alertId,
        role: effectiveRole,
        reason: "recheck",
        actorId: "ui",
        clientEventId: `reo-${alertId}-${Date.now()}`,
      });
      if (!res.ok) setError(userFacingError(res));
    }
    await loadAlerts();
    const openId =
      selectedAlert &&
      Number((selectedAlert.alert as { id?: number } | undefined)?.id);
    if (openId === alertId) {
      await openDetail(alertId);
    }
  };

  const exportFile = async (format: "csv" | "xlsx") => {
    if (!warehouseId || !api.operationsExport) return;
    const res = await api.operationsExport({
      warehouseId,
      role: effectiveRole,
      format,
      kind: "alerts",
    });
    if (!res.ok) setError(userFacingError(res));
  };

  const navigateHint = (nav: string) => {
    window.alert(`${t("operations.navigateHint")}: ${nav}`);
  };

  const cards = (dashboard?.cards ?? {}) as Record<string, unknown>;
  /** 货号 / 剩余库存 / 建议补货：仅库存预警、补货相关表展示 */
  const showInventoryStockColumns = tab === "alerts" || tab === "replenishment";

  const tabForOverviewCard = (cardKey: string): Tab => {
    switch (cardKey) {
      case "openReplenishment":
      case "urgentReplenishment":
        return "replenishment";
      case "agedStock":
      case "expiredStock":
        return "aging";
      case "overCapacityLocations":
        return "capacity";
      case "pendingPutaway":
        return "putaway";
      case "activePicking":
      case "pickingShortRate":
      case "pickingShortRateNote":
        return "picking";
      case "overdueAlerts":
        return "queue";
      case "criticalOpenAlerts":
      case "openAlerts":
      default:
        return "alerts";
    }
  };

  const openOverviewCard = (cardKey: string) => {
    setPreview(null);
    setSelectedAlert(null);
    setTab(tabForOverviewCard(cardKey));
  };

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "overview", label: t("operations.tabOverview") },
    { id: "alerts", label: t("operations.tabAlerts") },
    { id: "aging", label: t("operations.tabAging") },
    { id: "capacity", label: t("operations.tabCapacity") },
    { id: "putaway", label: t("operations.tabPutaway") },
    { id: "picking", label: t("operations.tabPicking") },
    { id: "cycle", label: t("operations.tabCycle") },
    { id: "replenishment", label: t("operations.tabReplenishment") },
    { id: "accuracy", label: t("operations.tabAccuracy") },
    { id: "trends", label: t("operations.tabTrends") },
    { id: "map", label: t("operations.tabMap") },
    { id: "queue", label: t("operations.tabQueue") },
    { id: "policies", label: t("operations.tabPolicies") },
    { id: "runs", label: t("operations.tabRuns") },
  ];

  return (
    <section className="panel">
      <header className="panel-header">
        <div>
          <h2>{t("operations.title")}</h2>
          <p className="muted">{t("operations.subtitle")}</p>
        </div>
        <label>
          {t("operations.warehouse")}
          <select
            value={warehouseId ?? ""}
            onChange={(e) => setWarehouseId(Number(e.target.value) || null)}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("operations.role")}
          <select value={role} disabled={!isSuperuser} onChange={(e) => setRole(e.target.value === "operator" ? "operator" : "supervisor")}>
            <option value="supervisor">{t("operations.roles.supervisor")}</option>
            <option value="operator">{t("operations.roles.operator")}</option>
          </select>
        </label>
      </header>

      {error ? <p className="error">{error}</p> : null}
      <OperationProgressBar progress={progress} />
      {!warehouseId ? <p className="muted">{t("operations.needWarehouse")}</p> : null}

      <div className="tab-row">
        {tabs.map((x) => (
          <button
            key={x.id}
            type="button"
            className={tab === x.id ? "tab active" : "tab"}
            onClick={() => setTab(x.id)}
          >
            {x.label}
          </button>
        ))}
      </div>

      {tab === "overview" && warehouseId ? (
        <div className="stack">
          <div className="card-grid">
            {Object.entries(cards).map(([k, v]) => (
              <button
                key={k}
                type="button"
                className="metric-card"
                onClick={() => openOverviewCard(k)}
              >
                <div className="muted">
                  {translateCode(t, "operations.cards", k)}
                </div>
                <strong>
                  {k === "pickingShortRate" && typeof v === "number"
                    ? `${Math.round(v * 1000) / 10}%`
                    : k === "pickingShortRateNote"
                      ? translateCode(t, "reports.qualityValues", v) ||
                        translateCode(t, "common.dataQuality", v) ||
                        String(v ?? "—")
                      : v == null
                        ? "—"
                        : String(v)}
                </strong>
              </button>
            ))}
          </div>
          <div className="row gap">
            <button type="button" disabled={busy} onClick={() => void runPreview()}>
              {t("operations.runPreview")}
            </button>
            <button type="button" disabled={busy} onClick={() => void runCommit()}>
              {t("operations.runCommit")}
            </button>
            <button type="button" onClick={() => void exportFile("csv")}>
              {t("operations.exportCsv")}
            </button>
            <button type="button" onClick={() => void exportFile("xlsx")}>
              {t("operations.exportXlsx")}
            </button>
          </div>
          {preview ? (
            <ReadableRecordPanel data={preview} title={t("operations.runPreview")} />
          ) : null}
        </div>
      ) : null}

      {[
        "alerts",
        "aging",
        "capacity",
        "putaway",
        "picking",
        "cycle",
        "replenishment",
        "accuracy",
        "queue",
      ].includes(tab) ? (
        <div className="stack">
          <div className="row gap">
            <button type="button" onClick={() => void exportFile("csv")}>
              {t("operations.exportCsv")}
            </button>
            <button type="button" onClick={() => void exportFile("xlsx")}>
              {t("operations.exportXlsx")}
            </button>
          </div>
          <div className="table-frame">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("operations.colSeverity")}</th>
                  <th>{t("operations.colStatus")}</th>
                  <th>{t("operations.colRule")}</th>
                  <th>{t("operations.colTitle")}</th>
                  {showInventoryStockColumns ? (
                    <>
                      <th>{t("operations.colSku")}</th>
                      <th>{t("operations.colRemainingStock")}</th>
                      <th>{t("operations.colSuggestedReplenish")}</th>
                    </>
                  ) : null}
                  <th>{t("operations.colSeen")}</th>
                  <th>{t("operations.colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {alerts.map((a) => {
                  const replenishNeed =
                    showInventoryStockColumns && isReplenishNeedRule(a.rule_code);
                  return (
                  <tr key={String(a.id)}>
                    <td>{translateCode(t, "common.severity", a.severity)}</td>
                    <td>{translateCode(t, "common.status", a.status)}</td>
                    <td>{translateCode(t, "operations.ruleCodes", a.rule_code)}</td>
                    <td>
                      {showInventoryStockColumns && replenishNeed
                        ? "—"
                        : String(a.title ?? "—")}
                    </td>
                    {showInventoryStockColumns ? (
                      <>
                        <td>
                          {replenishNeed ? String(a.product_reference ?? "—") : "—"}
                        </td>
                        <td>
                          {replenishNeed &&
                          a.remaining_stock != null &&
                          a.remaining_stock !== ""
                            ? String(a.remaining_stock)
                            : "—"}
                        </td>
                        <td>
                          {replenishNeed &&
                          a.suggested_replenish_qty != null &&
                          a.suggested_replenish_qty !== ""
                            ? String(a.suggested_replenish_qty)
                            : "—"}
                        </td>
                      </>
                    ) : null}
                    <td>
                      {String(a.occurrence_count)} /{" "}
                      {formatDateTime(a.last_seen_at, language) || String(a.last_seen_at ?? "")}
                    </td>
                    <td>
                      <div className="row gap">
                        <button
                          type="button"
                          onClick={() => void act("ack", Number(a.id))}
                        >
                          {t("operations.ack")}
                        </button>
                        <button
                          type="button"
                          onClick={() => void act("snooze", Number(a.id))}
                        >
                          {t("operations.snooze")}
                        </button>
                        <button type="button" onClick={() => void openDetail(Number(a.id))}>
                          {t("operations.detail")}
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <DetailDialog
            open={Boolean(selectedAlert)}
            title={t("operations.alertDetail")}
            onClose={() => setSelectedAlert(null)}
            footer={
              selectedAlert ? (
                <div className="row gap">
                  <button
                    type="button"
                    onClick={() =>
                      void act("ack", Number((selectedAlert.alert as { id: number }).id))
                    }
                  >
                    {t("operations.ack")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void act("assign", Number((selectedAlert.alert as { id: number }).id))
                    }
                  >
                    {t("operations.assign")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void act("snooze", Number((selectedAlert.alert as { id: number }).id))
                    }
                  >
                    {t("operations.snooze")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void act("resolve", Number((selectedAlert.alert as { id: number }).id))
                    }
                  >
                    {t("operations.resolve")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void act("reopen", Number((selectedAlert.alert as { id: number }).id))
                    }
                  >
                    {t("operations.reopen")}
                  </button>
                  {(
                    (selectedAlert.recommendations as Array<Record<string, unknown>>) ?? []
                  ).map((r) => (
                    <button
                      key={String(r.id)}
                      type="button"
                      onClick={() => navigateHint(String(r.target_navigation))}
                    >
                      {String(r.suggested_action)}
                    </button>
                  ))}
                </div>
              ) : null
            }
          >
            {selectedAlert ? (
              <ReadableRecordPanel
                data={selectedAlert}
                preferKeys={[
                  "alert_no",
                  "severity",
                  "status",
                  "rule_code",
                  "product_reference",
                  "remaining_stock",
                  "suggested_replenish_qty",
                  "title",
                  "message",
                  "current_metric",
                  "threshold_metric",
                  "occurrence_count",
                  "first_seen_at",
                  "last_seen_at",
                ]}
              />
            ) : null}
          </DetailDialog>
        </div>
      ) : null}

      {tab === "trends" ? (
        <div>
          {trends && trends.hasData === false ? (
            <p className="muted">{t("operations.noTrendData")}</p>
          ) : trends ? (
            <ReadableRecordPanel data={trends} />
          ) : null}
          <button
            type="button"
            onClick={() => {
              if (!api.operationsMetricsRefresh || !warehouseId) return;
              void api.operationsMetricsRefresh({
                warehouseId,
                role: effectiveRole,
                generatedBy: actor.trim() || operatorId,
              });
            }}
          >
            {t("operations.refreshSnapshot")}
          </button>
        </div>
      ) : null}

      {tab === "map" ? (
        <div>
          <p className="muted">{t("operations.mapHint")}</p>
          <div className="table-frame">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("operations.colSeverity")}</th>
                  <th>{t("operations.colRule")}</th>
                  <th>{t("operations.colLocation")}</th>
                  <th>{t("operations.colTitle")}</th>
                </tr>
              </thead>
              <tbody>
                {mapAlerts.map((a) => (
                  <tr key={String(a.id)}>
                    <td>{translateCode(t, "common.severity", a.severity)}</td>
                    <td>{translateCode(t, "operations.ruleCodes", a.rule_code)}</td>
                    <td>{String(a.location_id ?? "—")}</td>
                    <td>{String(a.title)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {tab === "policies" ? <ReadableRecordPanel data={policies} /> : null}

      {tab === "runs" ? <ReadableRecordPanel data={runs} /> : null}
    </section>
  );
}
