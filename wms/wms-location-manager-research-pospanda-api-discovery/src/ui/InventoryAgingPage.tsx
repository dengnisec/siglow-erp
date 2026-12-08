import { useCallback, useEffect, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";

interface InventoryAgingPageProps {
  client?: WarehouseMapClient;
}

type TabKey =
  | "overview"
  | "distribution"
  | "slow"
  | "idle"
  | "expiring"
  | "expired"
  | "sku"
  | "batch"
  | "location";

export function InventoryAgingPage({ client }: InventoryAgingPageProps) {
  const { t, language } = useTranslation();
  const { actor, operatorId } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const [tab, setTab] = useState<TabKey>("overview");
  const [error, setError] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [buckets, setBuckets] = useState<Array<Record<string, unknown>>>([]);
  const [rules, setRules] = useState<Array<Record<string, unknown>>>([]);
  const [allocNote, setAllocNote] = useState<string>("");
  const [warehouseId, setWarehouseId] = useState("");
  const [productId, setProductId] = useState("");
  const [ageBucketCode, setAgeBucketCode] = useState("");
  const [expiryBucketCode, setExpiryBucketCode] = useState("");
  const [slowMovingRuleCode, setSlowMovingRuleCode] = useState("");
  const [rebuildMode, setRebuildMode] = useState<"dry-run" | "preview" | "commit">("dry-run");
  const [rebuildResult, setRebuildResult] = useState<Record<string, unknown> | null>(null);
  const { progress, runWithProgress } = useOperationProgress();

  const filter = useMemo(() => {
    const f: Record<string, unknown> = { page: 1, pageSize: 100 };
    if (warehouseId.trim()) f.warehouseId = Number(warehouseId);
    if (productId.trim()) f.productId = Number(productId);
    if (ageBucketCode) f.ageBucketCode = ageBucketCode;
    if (expiryBucketCode) f.expiryBucketCode = expiryBucketCode;
    if (slowMovingRuleCode) f.slowMovingRuleCode = slowMovingRuleCode;
    if (tab === "slow") f.slowMovingRuleCode = slowMovingRuleCode || "NO_OUTBOUND_90_DAYS";
    if (tab === "idle") f.slowMovingRuleCode = "NO_MOVEMENT_365_DAYS";
    if (tab === "expiring") f.expiryBucketCode = expiryBucketCode || "0_30";
    if (tab === "expired") f.expiryBucketCode = "EXPIRED";
    return f;
  }, [warehouseId, productId, ageBucketCode, expiryBucketCode, slowMovingRuleCode, tab]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [d, r, b, rulesRes, note] = await Promise.all([
        api.agingDashboard?.(filter),
        api.agingRelationsPage?.(filter),
        api.agingBucketsList?.({}),
        api.agingRulesList?.({}),
        api.agingAllocationNote?.({}),
      ]);
      if (d && !d.ok) throw new Error(userFacingError(d));
      if (r && !r.ok) throw new Error(userFacingError(r));
      setDashboard((d?.ok ? d.data : null) as Record<string, unknown> | null);
      setRows((r?.ok ? r.data.items : []) as Array<Record<string, unknown>>);
      setBuckets((b?.ok ? b.data : []) as Array<Record<string, unknown>>);
      setRules((rulesRes?.ok ? rulesRes.data : []) as Array<Record<string, unknown>>);
      if (note?.ok) setAllocNote(String(note.data.note ?? ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [api, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const runRebuild = async () => {
    setError(null);
    await runWithProgress(t("aging.runRebuild"), async () => {
    try {
      const res = await api.agingRebuildStart?.({
        mode: rebuildMode,
        scope: warehouseId.trim() ? { warehouseId: Number(warehouseId) } : {},
        actor: actor.trim() || operatorId || "ui",
      });
      if (!res?.ok) throw new Error(res ? userFacingError(res) : t("common.errors.rebuildFailed"));
      setRebuildResult((res.data ?? null) as Record<string, unknown> | null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    });
  };

  const runReconcile = async () => {
    setError(null);
    await runWithProgress(t("aging.reconcile"), async () => {
    try {
      const res = await api.agingReconcile?.({
        warehouseId: warehouseId.trim() ? Number(warehouseId) : null,
        writeAnomalies: true,
      });
      if (!res?.ok) throw new Error(res ? userFacingError(res) : t("common.errors.reconcileFailed"));
      setRebuildResult((res.data ?? null) as Record<string, unknown> | null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    });
  };

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: "overview", label: t("aging.tabOverview") },
    { key: "distribution", label: t("aging.tabDistribution") },
    { key: "slow", label: t("aging.tabSlow") },
    { key: "idle", label: t("aging.tabIdle") },
    { key: "expiring", label: t("aging.tabExpiring") },
    { key: "expired", label: t("aging.tabExpired") },
    { key: "sku", label: t("aging.tabSku") },
    { key: "batch", label: t("aging.tabBatch") },
    { key: "location", label: t("aging.tabLocation") },
  ];

  const bucketLabel = (code: string) => {
    const b = buckets.find((x) => x.code === code);
    if (!b) return code;
    return language === "it-IT" ? String(b.labelIt ?? b.label_it ?? code) : String(b.labelZh ?? b.label_zh ?? code);
  };

  return (
    <section className="page inventory-aging-page" aria-label={t("aging.title")}>
      <header className="page-header">
        <h1>{t("aging.title")}</h1>
        <p className="muted">{t("aging.subtitle")}</p>
      </header>

      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <OperationProgressBar progress={progress} />

      <div className="filter-bar" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <label>
          {t("aging.warehouse")}
          <input value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} />
        </label>
        <label>
          {t("aging.product")}
          <input value={productId} onChange={(e) => setProductId(e.target.value)} />
        </label>
        <label>
          {t("aging.ageBucket")}
          <select value={ageBucketCode} onChange={(e) => setAgeBucketCode(e.target.value)}>
            <option value="">{t("aging.all")}</option>
            {buckets.map((b) => (
              <option key={String(b.code)} value={String(b.code)}>
                {bucketLabel(String(b.code))}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("aging.expiryBucket")}
          <select value={expiryBucketCode} onChange={(e) => setExpiryBucketCode(e.target.value)}>
            <option value="">{t("aging.all")}</option>
            <option value="EXPIRED">{t("aging.expired")}</option>
            <option value="0_30">0–30</option>
            <option value="31_60">31–60</option>
            <option value="61_90">61–90</option>
            <option value="90_PLUS">90+</option>
            <option value="NO_EXPIRY">{t("aging.noExpiry")}</option>
          </select>
        </label>
        <label>
          {t("aging.slowRule")}
          <select value={slowMovingRuleCode} onChange={(e) => setSlowMovingRuleCode(e.target.value)}>
            <option value="">{t("aging.all")}</option>
            {rules.map((r) => (
              <option key={String(r.code)} value={String(r.code)}>
                {language === "it-IT" ? String(r.labelIt ?? r.label_it) : String(r.labelZh ?? r.label_zh)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void load()}>
          {t("aging.refresh")}
        </button>
      </div>

      <div className="tab-bar" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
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

      {dashboard && (tab === "overview" || tab === "distribution") ? (
        <div className="aging-dashboard" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: 8, marginBottom: 16 }}>
          <Metric label={t("aging.metricTotal")} value={dashboard.totalQuantity} />
          <Metric label={t("aging.metricOver90")} value={dashboard.qtyOver90} />
          <Metric label={t("aging.metricOver180")} value={dashboard.qtyOver180} />
          <Metric label={t("aging.metricOver365")} value={dashboard.qtyOver365} />
          <Metric label={t("aging.metricSlowSku")} value={dashboard.slowMovingSkuCount} />
          <Metric label={t("aging.metricExpiringSku")} value={dashboard.expiringSkuCount} />
          <Metric label={t("aging.metricExpiredSku")} value={dashboard.expiredSkuCount} />
          <Metric label={t("aging.metricUnknown")} value={dashboard.unknownSourceQuantity} />
        </div>
      ) : null}

      {tab === "distribution" && Array.isArray(dashboard?.quantityByAgeBucket) ? (
        <div style={{ marginBottom: 16 }}>
          <h2>{t("aging.tabDistribution")}</h2>
          <ul>
            {(dashboard.quantityByAgeBucket as Array<Record<string, unknown>>).map((b) => (
              <li key={String(b.code)}>
                {bucketLabel(String(b.code))}: {String(b.quantity)} ({Number(b.percentage).toFixed(1)}%)
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div style={{ marginBottom: 16 }}>
        <h2>{t("aging.rebuild")}</h2>
        <select
          value={rebuildMode}
          onChange={(e) => setRebuildMode(e.target.value as "dry-run" | "preview" | "commit")}
        >
          <option value="dry-run">{t("aging.rebuildModes.dry-run")}</option>
          <option value="preview">{t("aging.rebuildModes.preview")}</option>
          <option value="commit">{t("aging.rebuildModes.commit")}</option>
        </select>
        <button type="button" onClick={() => void runRebuild()} style={{ marginLeft: 8 }} disabled={progress != null}>
          {t("aging.runRebuild")}
        </button>
        <button type="button" onClick={() => void runReconcile()} style={{ marginLeft: 8 }} disabled={progress != null}>
          {t("aging.reconcile")}
        </button>
        {rebuildResult ? <ReadableRecordPanel data={rebuildResult} /> : null}
      </div>

      {allocNote ? (
        <p className="muted" style={{ marginBottom: 12 }}>
          {t("aging.allocationNote")}: {allocNote}
        </p>
      ) : null}

      <div className="table-frame" style={{ overflowX: "auto" }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("aging.colSku")}</th>
              <th>{t("aging.colName")}</th>
              <th>{t("aging.colLocation")}</th>
              <th>{t("aging.colBatch")}</th>
              <th>{t("aging.colQty")}</th>
              <th>{t("aging.colReceived")}</th>
              <th>{t("aging.colAge")}</th>
              <th>{t("aging.colAvgAge")}</th>
              <th>{t("aging.colLastIn")}</th>
              <th>{t("aging.colLastOut")}</th>
              <th>{t("aging.colLastMove")}</th>
              <th>{t("aging.colDaysToExpiry")}</th>
              <th>{t("aging.colStatus")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={String(row.inventoryRelationId)}>
                <td>{String(row.productReference ?? "")}</td>
                <td>{String(row.productName ?? "")}</td>
                <td>{String(row.locationCode ?? "")}</td>
                <td>{String(row.batchNo ?? "")}</td>
                <td>{String(row.currentQuantity ?? "")}</td>
                <td>{String(row.receivedAtDisplay ?? "")}</td>
                <td>{String(row.oldestStockAgeDays ?? "")}</td>
                <td>{String(row.weightedAverageAgeDays ?? "")}</td>
                <td>{String(row.lastInboundAt ?? "")}</td>
                <td>{String(row.lastOutboundAt ?? "")}</td>
                <td>{String(row.lastMovementAt ?? "")}</td>
                <td>{String(row.daysToExpiry ?? "")}</td>
                <td>{translateCode(t, "common.status", row.status ?? "")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: unknown }) {
  return (
    <div style={{ border: "1px solid #ddd", padding: 8 }}>
      <div className="muted" style={{ fontSize: 12 }}>
        {label}
      </div>
      <div style={{ fontSize: 20, fontWeight: 600 }}>{String(value ?? 0)}</div>
    </div>
  );
}
