import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";

interface WarehouseMapOpsPageProps {
  client?: WarehouseMapClient;
}

type TabKey = "map" | "heatmap" | "search" | "exceptions" | "history";

const METRICS = [
  "capacity_utilization",
  "stock_quantity",
  "available_quantity",
  "reserved_quantity",
  "avg_age_days",
  "oldest_age_days",
  "abc_distribution",
  "pick_frequency",
  "putaway_frequency",
  "congestion",
  "exceptions",
  "stock_value",
  "count_variance",
] as const;

function ipcErrorText(
  res: Parameters<typeof userFacingError>[0] | undefined,
  fallback: string,
): string {
  return res && !res.ok ? userFacingError(res) : fallback;
}

export function WarehouseMapOpsPage({ client: clientProp }: WarehouseMapOpsPageProps) {
  const { t, language } = useTranslation();
  const { actor, operatorId } = useOperatorIdentity();
  const client = useMemo(() => {
    if (clientProp) return clientProp;
    try {
      return getWarehouseMapClient();
    } catch {
      return null;
    }
  }, [clientProp]);
  const [tab, setTab] = useState<TabKey>("heatmap");
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouses, setWarehouses] = useState<Array<Record<string, unknown>>>([]);
  const [current, setCurrent] = useState<Record<string, unknown> | null>(null);
  const [metric, setMetric] = useState<string>("capacity_utilization");
  const [period, setPeriod] = useState("30d");
  const [run, setRun] = useState<Record<string, unknown> | null>(null);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [exceptions, setExceptions] = useState<Array<Record<string, unknown>>>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Array<Record<string, unknown>>>([]);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { progress, runWithProgress } = useOperationProgress();

  const loadWarehouses = useCallback(async () => {
    if (!client) return;
    const wh = await client.warehouseMapWarehouses?.({});
    if (!wh?.ok) {
      setError(ipcErrorText(wh, t("common.errors.loadFailed")));
      return;
    }
    const list = (wh.data as Array<Record<string, unknown>>) ?? [];
    setWarehouses(list);
    setWarehouseId((prev) => {
      if (prev != null && list.some((w) => Number(w.id) === prev)) return prev;
      return list[0] ? Number(list[0].id) : null;
    });
  }, [client]);

  const refresh = useCallback(async () => {
    if (!client || warehouseId == null) return;
    setBusy(true);
    setError(null);
    try {
      const [cur, hist, ex] = await Promise.all([
        client.warehouseMapCurrent?.({ warehouseId }),
        client.warehouseMapHeatmapHistory?.({ warehouseId }),
        client.warehouseMapExceptions?.({ warehouseId }),
      ]);
      if (cur?.ok) setCurrent((cur.data as Record<string, unknown>) ?? null);
      else if (cur && !cur.ok) setError(userFacingError(cur));
      if (hist?.ok) {
        const items = (hist.data as Array<Record<string, unknown>>) ?? [];
        setHistory(items);
        const latestId = Number(items[0]?.id);
        if (Number.isInteger(latestId) && latestId > 0) {
          const latest = await client.warehouseMapHeatmapDetail?.({ runId: latestId });
          if (latest?.ok) {
            setRun((prev) =>
              prev && Number(prev.id) === 0 ? prev : (latest.data as Record<string, unknown>),
            );
          }
        }
      }
      if (ex?.ok) setExceptions((ex.data as Array<Record<string, unknown>>) ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [client, warehouseId]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    setRun(null);
    setDetail(null);
    void refresh();
  }, [refresh]);

  const runHeatmap = async (persist: boolean) => {
    if (!client || warehouseId == null) return;
    setBusy(true);
    setError(null);
    try {
      await runWithProgress(
        persist ? t("warehouseMapOps.run") : t("warehouseMapOps.preview"),
        async () => {
          const api = persist ? client.warehouseMapHeatmapRun : client.warehouseMapHeatmapPreview;
          const res = await api?.({
            warehouseId,
            metricType: metric,
            periodCode: period,
            actor: actor.trim() || operatorId || "ui",
            clientEventId: persist ? `hm-${warehouseId}-${metric}-${period}-${Date.now()}` : undefined,
          });
          if (!res?.ok) {
            setError(ipcErrorText(res, t("common.errors.heatmapFailed")));
            return;
          }
          setRun(res.data as Record<string, unknown>);
          setTab("heatmap");
          if (persist) await refresh();
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const doSearch = async () => {
    if (!client || warehouseId == null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.warehouseMapSearch?.({ warehouseId, query });
      if (!res?.ok) {
        setError(ipcErrorText(res, t("common.errors.searchFailed")));
        return;
      }
      setHits((res.data as Array<Record<string, unknown>>) ?? []);
      setTab("search");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openLocation = async (locationId: number) => {
    if (!client) return;
    const res = await client.warehouseMapLocationDetail?.({ locationId });
    if (res?.ok) setDetail(res.data as Record<string, unknown>);
  };

  const openRun = async (runId: number) => {
    if (!client) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.warehouseMapHeatmapDetail?.({ runId });
      if (!res?.ok) {
        setError(ipcErrorText(res, t("common.errors.heatmapFailed")));
        return;
      }
      setRun(res.data as Record<string, unknown>);
      setTab("heatmap");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    if (!client || !run || Number(run.id) <= 0) return;
    const res = await client.warehouseMapExport?.({ runId: Number(run.id), format: "csv" });
    if (!res?.ok) {
      setError(ipcErrorText(res, t("common.errors.exportFailed")));
      return;
    }
    const data = res.data as { filename: string; content: string };
    const blob = new Blob([data.content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = data.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const cells = (run?.cells as Array<Record<string, unknown>> | undefined) ?? [];
  const legend = (run?.legend as Array<Record<string, unknown>> | undefined) ?? [];

  return (
    <section className="page warehouse-map-ops-page" aria-label={t("warehouseMapOps.title")}>
      <header>
        <h1>{t("warehouseMapOps.title")}</h1>
        <p className="muted">{t("warehouseMapOps.subtitle")}</p>
      </header>

      <div className="toolbar">
        <label>
          {t("warehouseMapOps.warehouse")}
          <select
            value={warehouseId ?? ""}
            onChange={(e) => setWarehouseId(Number(e.target.value) || null)}
          >
            {warehouses.length === 0 ? <option value="">—</option> : null}
            {warehouses.map((w) => (
              <option key={String(w.id)} value={Number(w.id)}>
                {String(w.code)} — {String(w.name)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("warehouseMapOps.heatmapType")}
          <select value={metric} onChange={(e) => setMetric(e.target.value)}>
            {METRICS.map((m) => (
              <option key={m} value={m}>
                {t(`warehouseMapOps.metrics.${m}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("warehouseMapOps.period")}
          <select value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="7d">{t("warehouseMapOps.periods.7d")}</option>
            <option value="30d">{t("warehouseMapOps.periods.30d")}</option>
            <option value="90d">{t("warehouseMapOps.periods.90d")}</option>
            <option value="365d">{t("warehouseMapOps.periods.365d")}</option>
          </select>
        </label>
        <button type="button" disabled={busy || warehouseId == null} onClick={() => void runHeatmap(false)}>
          {t("warehouseMapOps.preview")}
        </button>
        <button type="button" disabled={busy || warehouseId == null} onClick={() => void runHeatmap(true)}>
          {t("warehouseMapOps.run")}
        </button>
        <button type="button" disabled={busy || warehouseId == null} onClick={() => void refresh()}>
          {t("warehouseMapOps.refresh")}
        </button>
        <button type="button" disabled={busy || !run || Number(run.id) <= 0} onClick={() => void exportCsv()}>
          {t("warehouseMapOps.exportCsv")}
        </button>
      </div>

      {current ? (
        <p className="muted">
          {t("warehouseMapOps.mapped")}: {String(current.mappedCount)} / {String(current.locationCount)} ·{" "}
          {t("warehouseMapOps.unmapped")}: {String(current.unmappedCount)}
        </p>
      ) : null}

      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <OperationProgressBar progress={progress} />

      <nav className="tabs">
        {(
          [
            ["map", t("warehouseMapOps.tabMap")],
            ["heatmap", t("warehouseMapOps.tabHeatmap")],
            ["search", t("warehouseMapOps.tabSearch")],
            ["exceptions", t("warehouseMapOps.tabExceptions")],
            ["history", t("warehouseMapOps.tabHistory")],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={tab === key ? "tab is-active" : "tab"}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "map" ? (
        <div>
          <p>{t("warehouseMapOps.mapHint")}</p>
          <p className="muted">{t("warehouseMapOps.estimatedNote")}</p>
        </div>
      ) : null}

      {tab === "heatmap" ? (
        <div>
          {run ? (
            <>
              <p>
                {String(run.runNo)} · {translateCode(t, "warehouseMapOps.metrics", run.metricType)} ·{" "}
                {t("warehouseMapOps.dataQuality")}: {translateCode(t, "common.dataQuality", run.dataQuality)} ·{" "}
                {t("warehouseMapOps.cells")}: {String(run.cellCount)}
              </p>
              <div className="legend" aria-label={t("warehouseMapOps.legend")}>
                {legend.map((band) => (
                  <span key={String(band.code)} className="legend-item">
                    <span
                      className="legend-swatch"
                      style={{ background: String(band.color) }}
                      title={translateCode(t, "warehouseMapOps.buckets", band.code)}
                    />
                    {language === "it-IT" ? String(band.labelIt) : String(band.labelZh)}
                  </span>
                ))}
              </div>
              <div
                className="heatmap-mosaic"
                aria-hidden="true"
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 1,
                  maxHeight: 180,
                  overflow: "hidden",
                  margin: "8px 0 12px",
                }}
              >
                {cells.slice(0, 800).map((c) => {
                  const color =
                    legend.find((band) => String(band.code) === String(c.bucket))?.color ?? "#9CA3AF";
                  return (
                    <span
                      key={String(c.locationId)}
                      title={`${String(c.locationId)} ${translateCode(t, "warehouseMapOps.buckets", c.bucket)}`}
                      style={{
                        width: 10,
                        height: 10,
                        background: String(color),
                      }}
                    />
                  );
                })}
              </div>
              <div className="table-frame">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t("warehouseMapOps.colLocation")}</th>
                    <th>{t("warehouseMapOps.colValue")}</th>
                    <th>{t("warehouseMapOps.colBucket")}</th>
                    <th>{t("warehouseMapOps.colQuality")}</th>
                  </tr>
                </thead>
                <tbody>
                  {cells.slice(0, 200).map((c) => (
                    <tr key={String(c.locationId)}>
                      <td>
                        <button type="button" onClick={() => void openLocation(Number(c.locationId))}>
                          {String(c.locationId)}
                        </button>
                      </td>
                      <td>
                        {c.metricValue == null
                          ? t("warehouseMapOps.unknown")
                          : String(c.metricValue)}
                      </td>
                      <td>{translateCode(t, "warehouseMapOps.buckets", c.bucket)}</td>
                      <td>{translateCode(t, "common.dataQuality", c.dataQuality)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </>
          ) : (
            <p className="muted">{t("warehouseMapOps.noRun")}</p>
          )}
          {detail ? (
            <aside>
              <h3>{t("warehouseMapOps.locationDetail")}</h3>
              <p>
                {t("warehouseMapOps.colLocation")}: {String(detail.locationCode ?? "")} ·{" "}
                {t("warehouseMapOps.colStatus")}: {translateCode(t, "common.status", detail.status)} ·{" "}
                {detail.mapped ? t("common.mappedYes") : t("common.mappedNo")}
              </p>
              <p>
                {t("common.role")}: {translateCode(t, "putaway.role", detail.locationRole) || "—"} ·{" "}
                {t("common.inventory")}: {String((detail.inventory as { totalQty?: number } | undefined)?.totalQty ?? "—")} ·{" "}
                {t("warehouseMapOps.metrics.reserved_quantity")}:{" "}
                {String((detail.inventory as { reservedQty?: number } | undefined)?.reservedQty ?? "—")}
              </p>
            </aside>
          ) : null}
        </div>
      ) : null}

      {tab === "search" ? (
        <div>
          <div className="toolbar">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("warehouseMapOps.searchPlaceholder")}
            />
            <button type="button" disabled={busy} onClick={() => void doSearch()}>
              {t("warehouseMapOps.search")}
            </button>
          </div>
          <ul>
            {hits.map((h, i) => (
              <li key={`${String(h.locationId)}-${i}`}>
                <button type="button" onClick={() => void openLocation(Number(h.locationId))}>
                  {String(h.reference)} @ {String(h.locationCode)} · {t("warehouseMapOps.colValue")}{" "}
                  {String(h.quantity)} · {t("warehouseMapOps.metrics.available_quantity")}{" "}
                  {String(h.availableQty)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tab === "exceptions" ? (
        <ul>
          {exceptions.map((ex) => (
            <li key={String(ex.id)}>
              {String(ex.exception_code)} · {translateCode(t, "common.severity", ex.severity)} ·{" "}
              {String(ex.message)}
            </li>
          ))}
        </ul>
      ) : null}

      {tab === "history" ? (
        <div className="table-frame">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("warehouseMapOps.colRun")}</th>
              <th>{t("warehouseMapOps.colMetric")}</th>
              <th>{t("warehouseMapOps.colStatus")}</th>
              <th>{t("warehouseMapOps.colQuality")}</th>
              <th>{t("warehouseMapOps.colAt")}</th>
            </tr>
          </thead>
          <tbody>
            {history.map((r) => (
              <tr key={String(r.id)}>
                <td>
                  <button type="button" disabled={busy} onClick={() => void openRun(Number(r.id))}>
                    {String(r.run_no)}
                  </button>
                </td>
                <td>{translateCode(t, "warehouseMapOps.metrics", r.metric_type)}</td>
                <td>{translateCode(t, "common.status", r.status)}</td>
                <td>{translateCode(t, "common.dataQuality", r.data_quality)}</td>
                <td>{formatDateTime(r.generated_at, language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : null}
    </section>
  );
}
