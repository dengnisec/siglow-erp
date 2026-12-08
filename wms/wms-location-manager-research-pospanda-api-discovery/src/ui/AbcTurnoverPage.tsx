import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { DetailDialog } from "./DetailDialog.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";

interface AbcTurnoverPageProps {
  client?: WarehouseMapClient;
}

type TabKey = "overview" | "matrix" | "turnover" | "sku" | "alerts" | "runs" | "policy";

function formatPct(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `${n}%`;
}

function formatCoverage(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `${Math.round(n * 1000) / 10}%`;
}

function formatNumber(value: unknown, digits = 4): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value == null || value === "" ? "—" : String(value);
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(digits).replace(/\.?0+$/, "");
}

export function AbcTurnoverPage({ client }: AbcTurnoverPageProps) {
  const { t, language } = useTranslation();
  const { actor, operatorId } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const [tab, setTab] = useState<TabKey>("overview");
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouses, setWarehouses] = useState<
    Array<{ id: number; name: string; code: string }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [alerts, setAlerts] = useState<Array<Record<string, unknown>>>([]);
  const [selectedAlert, setSelectedAlert] = useState<Record<string, unknown> | null>(null);
  const [runResult, setRunResult] = useState<Record<string, unknown> | null>(null);
  const [periodDays, setPeriodDays] = useState("365");
  const [aThreshold, setAThreshold] = useState("80");
  const [bThreshold, setBThreshold] = useState("95");
  const [method, setMethod] = useState("OUTBOUND_QUANTITY");
  const { progress, runWithProgress } = useOperationProgress();

  const dt = useCallback(
    (value: unknown) => {
      if (value == null || value === "") return "—";
      return formatDateTime(value, language) || String(value);
    },
    [language],
  );

  const modeLabel = useCallback(
    (mode: unknown) => translateCode(t, "abc.modes", mode) || String(mode ?? "—"),
    [t],
  );
  const statusLabel = useCallback(
    (status: unknown) => translateCode(t, "common.status", status) || String(status ?? "—"),
    [t],
  );
  const methodLabel = useCallback(
    (m: unknown) => translateCode(t, "abc.methods", m) || String(m ?? "—"),
    [t],
  );
  const qualityLabel = useCallback(
    (q: unknown) =>
      translateCode(t, "abc.dataQualityValues", q) ||
      translateCode(t, "common.dataQuality", q) ||
      String(q ?? "—"),
    [t],
  );
  const avgInvLabel = useCallback(
    (m: unknown) => translateCode(t, "abc.avgInventoryMethods", m) || String(m ?? "—"),
    [t],
  );

  const loadWarehouses = useCallback(async () => {
    setError(null);
    try {
      const res = await api.listWarehouses();
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      const list = res.data ?? [];
      setWarehouses(list);
      setWarehouseId((prev) => {
        if (prev != null && list.some((w) => w.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [api]);

  const load = useCallback(async () => {
    if (warehouseId == null) return;
    setError(null);
    try {
      const [d, p, r] = await Promise.all([
        api.abcDashboard?.({ warehouseId }),
        api.abcProductsPage?.({ warehouseId, page: 1, pageSize: 100 }),
        api.abcRunsPage?.({ warehouseId }),
      ]);
      if (d && !d.ok) throw new Error(userFacingError(d));
      if (p && !p.ok) throw new Error(userFacingError(p));
      setDashboard((d?.ok ? d.data : null) as Record<string, unknown> | null);
      setRows((p?.ok ? p.data.items : []) as Array<Record<string, unknown>>);
      setRuns((r?.ok ? r.data : []) as Array<Record<string, unknown>>);
      const runId = d?.ok ? (d.data.runId as number | null) : null;
      if (runId) {
        const a = await api.abcAlertsPage?.({ runId });
        setAlerts((a?.ok ? a.data : []) as Array<Record<string, unknown>>);
      } else {
        setAlerts([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [api, warehouseId]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    void load();
  }, [load]);

  const savePolicyAndPreview = async (mode: "preview" | "commit") => {
    if (warehouseId == null) {
      setError(t("errors.codes.WAREHOUSE_REQUIRED"));
      return;
    }
    setError(null);
    await runWithProgress(mode === "commit" ? t("abc.commit") : t("abc.preview"), async () => {
    try {
      const pol = await api.abcPolicySave?.({
        warehouseId,
        policyCode: "DEFAULT",
        analysisPeriodDays: Number(periodDays) || 365,
        classificationMethod: method,
        aThresholdPercent: Number(aThreshold) || 80,
        bThresholdPercent: Number(bThreshold) || 95,
      });
      if (!pol?.ok) throw new Error(pol ? userFacingError(pol) : t("common.errors.policyFailed"));
      const runner = mode === "commit" ? api.abcRunCommit : api.abcRunPreview;
      const res = await runner?.({
        warehouseId,
        policyId: pol.data.id,
        periodDays: Number(periodDays) || 365,
        actor: actor.trim() || operatorId || "ui",
      });
      if (!res?.ok) throw new Error(res ? userFacingError(res) : t("common.errors.runFailed"));
      setRunResult((res.data ?? null) as Record<string, unknown> | null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    });
  };

  const exportCsv = async () => {
    if (warehouseId == null) {
      setError(t("errors.codes.WAREHOUSE_REQUIRED"));
      return;
    }
    setError(null);
    await runWithProgress(t("abc.export"), async () => {
    try {
      const res = await api.abcExport?.({ warehouseId, format: "csv" });
      if (!res?.ok) throw new Error(res ? userFacingError(res) : t("common.errors.exportFailed"));
      const blob = new Blob([res.data.content], { type: res.data.contentType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `abc-turnover-wh${warehouseId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    });
  };

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: "overview", label: t("abc.tabOverview") },
    { key: "matrix", label: t("abc.tabMatrix") },
    { key: "turnover", label: t("abc.tabTurnover") },
    { key: "sku", label: t("abc.tabSku") },
    { key: "alerts", label: t("abc.tabAlerts") },
    { key: "runs", label: t("abc.tabRuns") },
    { key: "policy", label: t("abc.tabPolicy") },
  ];

  const metricCells: Array<{ label: string; value: unknown }> = dashboard
    ? [
        { label: t("abc.metricA"), value: dashboard.countA },
        { label: t("abc.metricB"), value: dashboard.countB },
        { label: t("abc.metricC"), value: dashboard.countC },
        { label: t("abc.metricUnclassified"), value: dashboard.countUnclassified },
        {
          label: t("abc.metricAvgTurnover"),
          value: formatNumber(dashboard.avgInventoryTurnover, 6),
        },
        {
          label: t("abc.metricAvgDio"),
          value: formatNumber(dashboard.avgDaysInventoryOutstanding, 2),
        },
        { label: t("abc.metricNoTurnover"), value: dashboard.noTurnoverSkuCount },
        { label: t("abc.metricHighLow"), value: dashboard.highStockLowMovementCount },
        { label: t("abc.metricLowHigh"), value: dashboard.lowStockHighMovementCount },
        { label: t("abc.metricAOos"), value: dashboard.aOutOfStockCount },
        { label: t("abc.metricIncomplete"), value: dashboard.dataIncompleteCount },
      ]
    : [];

  const runSummaryRows = runResult
    ? [
        { label: t("abc.runFields.runNo"), value: String(runResult.runNo ?? "—") },
        { label: t("abc.runFields.mode"), value: modeLabel(runResult.mode) },
        { label: t("abc.runFields.status"), value: statusLabel(runResult.status) },
        {
          label: t("abc.runFields.period"),
          value: `${dt(runResult.periodStart)} → ${dt(runResult.periodEnd)}`,
        },
        {
          label: t("abc.runFields.classificationMethod"),
          value: methodLabel(runResult.classificationMethod),
        },
        {
          label: t("abc.runFields.aThreshold"),
          value: formatPct(runResult.aThresholdPercent),
        },
        {
          label: t("abc.runFields.bThreshold"),
          value: formatPct(runResult.bThresholdPercent),
        },
        {
          label: t("abc.runFields.productCount"),
          value: String(runResult.productCount ?? "—"),
        },
        {
          label: t("abc.runFields.classifiedCount"),
          value: String(runResult.classifiedCount ?? "—"),
        },
        {
          label: t("abc.runFields.unclassifiedCount"),
          value: String(runResult.unclassifiedCount ?? "—"),
        },
        {
          label: t("abc.runFields.warningCount"),
          value: String(runResult.warningCount ?? "—"),
        },
        {
          label: t("abc.runFields.dataQuality"),
          value: qualityLabel(runResult.dataQuality),
        },
        {
          label: t("abc.runFields.sourceCoverage"),
          value: formatCoverage(runResult.sourceCoverage),
        },
        {
          label: t("abc.runFields.averageInventoryMethod"),
          value: avgInvLabel(runResult.averageInventoryMethod),
        },
        {
          label: t("abc.runFields.classificationVersion"),
          value:
            runResult.classificationVersion != null
              ? `v${String(runResult.classificationVersion)}`
              : "—",
        },
        {
          label: t("abc.runFields.startedBy"),
          value: String(runResult.startedBy ?? "—"),
        },
        { label: t("abc.runFields.startedAt"), value: dt(runResult.startedAt) },
        { label: t("abc.runFields.completedAt"), value: dt(runResult.completedAt) },
        ...(runResult.errorMessage
          ? [
              {
                label: t("abc.runFields.errorMessage"),
                value: String(runResult.errorMessage),
              },
            ]
          : []),
      ]
    : [];

  return (
    <section className="page abc-turnover-page" aria-label={t("abc.title")}>
      <header className="page-header">
        <h1>{t("abc.title")}</h1>
        <p className="muted">{t("abc.subtitle")}</p>
      </header>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <OperationProgressBar progress={progress} />

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <label>
          {t("abc.warehouse")}{" "}
          <select
            value={warehouseId ?? ""}
            onChange={(e) => setWarehouseId(Number(e.target.value) || null)}
          >
            {warehouses.length === 0 ? <option value="">—</option> : null}
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void load()} disabled={warehouseId == null || progress != null}>
          {t("abc.refresh")}
        </button>
        <button
          type="button"
          onClick={() => void savePolicyAndPreview("preview")}
          disabled={warehouseId == null || progress != null}
        >
          {t("abc.preview")}
        </button>
        <button
          type="button"
          onClick={() => void savePolicyAndPreview("commit")}
          disabled={warehouseId == null || progress != null}
        >
          {t("abc.commit")}
        </button>
        <button type="button" onClick={() => void exportCsv()} disabled={warehouseId == null || progress != null}>
          {t("abc.export")}
        </button>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            className={tab === item.key ? "active" : undefined}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {runResult ? (
        <DetailDialog
          open
          title={t("abc.lastRunTitle")}
          onClose={() => setRunResult(null)}
        >
          <div className="table-frame">
            <table className="data-table">
              <tbody>
                {runSummaryRows.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    <td>{row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DetailDialog>
      ) : null}

      {dashboard && (tab === "overview" || tab === "turnover" || tab === "matrix") ? (
        <div className="table-frame" style={{ marginBottom: 16 }}>
          <table className="data-table">
            <thead>
              <tr>
                {metricCells.map((m) => (
                  <th key={m.label}>{m.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {metricCells.map((m) => (
                  <td key={m.label}>
                    {m.value == null || m.value === "" ? "—" : String(m.value)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "matrix" && Array.isArray(dashboard?.xyzMatrix) ? (
        <ul>
          {(dashboard.xyzMatrix as Array<Record<string, unknown>>).map((m) => (
            <li key={String(m.abcXyz)}>
              {String(m.abcXyz)}: {String(m.count)}
            </li>
          ))}
        </ul>
      ) : null}

      {tab === "policy" ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          <label>
            {t("abc.periodDays")}
            <input value={periodDays} onChange={(e) => setPeriodDays(e.target.value)} />
          </label>
          <label>
            {t("abc.method")}
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="OUTBOUND_QUANTITY">{t("abc.methods.OUTBOUND_QUANTITY")}</option>
              <option value="OUTBOUND_FREQUENCY">{t("abc.methods.OUTBOUND_FREQUENCY")}</option>
              <option value="COMPOSITE_SCORE">{t("abc.methods.COMPOSITE_SCORE")}</option>
              <option value="OUTBOUND_VALUE">{t("abc.methods.OUTBOUND_VALUE")}</option>
              <option value="CURRENT_STOCK_VALUE">{t("abc.methods.CURRENT_STOCK_VALUE")}</option>
            </select>
          </label>
          <label>
            A%
            <input value={aThreshold} onChange={(e) => setAThreshold(e.target.value)} />
          </label>
          <label>
            B%
            <input value={bThreshold} onChange={(e) => setBThreshold(e.target.value)} />
          </label>
        </div>
      ) : null}

      {tab === "alerts" ? (
        <>
          <div className="table-frame">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("abc.colSeverity")}</th>
                  <th>{t("abc.colAlert")}</th>
                  <th>{t("abc.colReason")}</th>
                  <th>{t("abc.colSuggestedAction")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {alerts.map((a, i) => (
                  <tr key={String(a.id ?? i)}>
                    <td>{translateCode(t, "common.severity", a.severity) || String(a.severity ?? "—")}</td>
                    <td>
                      {translateCode(t, "abc.alertCodes", a.alert_code) || String(a.alert_code)}
                    </td>
                    <td>{String(a.reason ?? "—")}</td>
                    <td>{String(a.suggested_action ?? "—")}</td>
                    <td>
                      <button type="button" onClick={() => setSelectedAlert(a)}>
                        {t("abc.detail")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <DetailDialog
            open={Boolean(selectedAlert)}
            title={t("abc.alertDetail")}
            onClose={() => setSelectedAlert(null)}
          >
            {selectedAlert ? (
              <ReadableRecordPanel
                data={selectedAlert}
                preferKeys={[
                  "alert_code",
                  "severity",
                  "status",
                  "product_id",
                  "recommendation_code",
                  "suggested_action",
                  "reason",
                  "metric_snapshot_json",
                  "generated_at",
                ]}
              />
            ) : null}
          </DetailDialog>
        </>
      ) : null}

      {tab === "runs" ? (
        <div className="table-frame">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t("abc.colRunNo")}</th>
                <th>{t("abc.colMode")}</th>
                <th>{t("abc.colStatus")}</th>
                <th>{t("abc.colMethod")}</th>
                <th>{t("abc.colProducts")}</th>
                <th>{t("abc.colQuality")}</th>
                <th>{t("abc.colVersion")}</th>
                <th>{t("abc.colStartedAt")}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={String(r.id)}>
                  <td>{String(r.runNo ?? "")}</td>
                  <td>{modeLabel(r.mode)}</td>
                  <td>{statusLabel(r.status)}</td>
                  <td>{methodLabel(r.classificationMethod)}</td>
                  <td>{String(r.productCount ?? "")}</td>
                  <td>{qualityLabel(r.dataQuality)}</td>
                  <td>
                    {r.classificationVersion != null ? `v${String(r.classificationVersion)}` : "—"}
                  </td>
                  <td>{dt(r.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {(tab === "sku" || tab === "overview" || tab === "turnover") && (
        <div className="table-frame">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t("abc.colSku")}</th>
                <th>{t("abc.colName")}</th>
                <th>ABC</th>
                <th>XYZ</th>
                <th>{t("abc.colOnHand")}</th>
                <th>{t("abc.colOutbound")}</th>
                <th>{t("abc.colDos")}</th>
                <th>{t("abc.colTurnover")}</th>
                <th>{t("abc.colDio")}</th>
                <th>{t("abc.colAge")}</th>
                <th>{t("abc.colQuality")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={String(row.productId)}>
                  <td>{String(row.productReference ?? "")}</td>
                  <td>{String(row.productName ?? "")}</td>
                  <td>{String(row.abcClass ?? "")}</td>
                  <td>{String(row.xyzClass ?? "")}</td>
                  <td>{String(row.currentOnHand ?? "")}</td>
                  <td>{String(row.netOutboundQuantity ?? "")}</td>
                  <td>
                    {row.daysOfSupplyStatus === "NO_DEMAND"
                      ? t("abc.noDemand")
                      : String(row.daysOfSupplyAvailable ?? "")}
                  </td>
                  <td>{formatNumber(row.inventoryTurnover, 6)}</td>
                  <td>
                    {row.turnoverStatus === "NO_TURNOVER"
                      ? t("abc.noTurnover")
                      : formatNumber(row.daysInventoryOutstanding, 2)}
                  </td>
                  <td>{formatNumber(row.inventoryAgeWeightedAverage, 2)}</td>
                  <td>{qualityLabel(row.dataQuality)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
