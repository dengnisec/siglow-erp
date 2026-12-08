import { useCallback, useEffect, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { getWarehouseMapClient, userFacingError } from "./wmsApiClient";

type DefRow = {
  report_code: string;
  name_key: string;
  category: string;
  description_key: string;
};

type DatasetColumn = { key: string; labelKey?: string };

export function WarehouseReportsPage() {
  const { t } = useTranslation();
  const api = getWarehouseMapClient();
  const [defs, setDefs] = useState<DefRow[]>([]);
  const [category, setCategory] = useState<string>("all");
  const [selected, setSelected] = useState<string>("INVENTORY_BALANCE");
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouses, setWarehouses] = useState<
    Array<{ id: number; name: string; code: string }>
  >([]);
  const [datePreset, setDatePreset] = useState("last_30_days");
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { progress, runWithProgress } = useOperationProgress();
  const [tab, setTab] = useState<"catalog" | "saved" | "runs">("catalog");
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [saved, setSaved] = useState<Array<Record<string, unknown>>>([]);

  const reportTitle = useCallback(
    (code: string, nameKey?: string | null) => {
      if (nameKey) {
        const labeled = t(nameKey);
        if (labeled !== nameKey) return labeled;
      }
      const def = defs.find((d) => d.report_code === code);
      if (def?.name_key) {
        const labeled = t(def.name_key);
        if (labeled !== def.name_key) return labeled;
      }
      return code;
    },
    [defs, t],
  );

  const categoryLabel = useCallback(
    (c: string) => translateCode(t, "reports.categories", c) || c,
    [t],
  );

  const columnLabel = useCallback(
    (c: DatasetColumn) => {
      if (c.labelKey) {
        const labeled = t(c.labelKey);
        if (labeled !== c.labelKey) return labeled;
      }
      return translateCode(t, "reports.col", c.key) || c.key;
    },
    [t],
  );

  const loadWarehouses = useCallback(async () => {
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
  }, [api]);

  const loadDefs = useCallback(async () => {
    const res = await api.reportsDefinitions?.({ role: "supervisor" });
    if (!res || !res.ok) {
      setError(
        userFacingError(
          res ?? { ok: false, error: { code: "DATABASE_ERROR", message: "unavailable" } },
        ),
      );
      return;
    }
    setDefs(res.data as DefRow[]);
  }, [api]);

  useEffect(() => {
    void loadWarehouses();
    void loadDefs();
  }, [loadWarehouses, loadDefs]);

  const filtered = useMemo(() => {
    if (category === "all") return defs;
    return defs.filter((d) => d.category === category);
  }, [defs, category]);

  const categories = useMemo(() => {
    const s = new Set(defs.map((d) => d.category));
    return ["all", ...Array.from(s).sort()];
  }, [defs]);

  const selectedDef = useMemo(
    () => defs.find((d) => d.report_code === selected) ?? null,
    [defs, selected],
  );

  const query = useMemo(
    () => ({
      warehouseIds: warehouseId != null ? [warehouseId] : [],
      datePreset,
      pageSize: 50,
    }),
    [warehouseId, datePreset],
  );

  const runPreview = async () => {
    if (warehouseId == null) {
      setError(t("errors.codes.WAREHOUSE_REQUIRED"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await runWithProgress(t("reports.preview"), async () => {
        const res = await api.reportsPreview?.({
          reportCode: selected,
          query,
          role: "supervisor",
          generatedBy: "ui",
        });
        if (!res || !res.ok) {
          setError(userFacingError(res!));
          setPreview(null);
          return;
        }
        setPreview(res.data);
      });
    } finally {
      setBusy(false);
    }
  };

  const exportFmt = async (fmt: "csv" | "xlsx" | "pdf") => {
    if (warehouseId == null) {
      setError(t("errors.codes.WAREHOUSE_REQUIRED"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await runWithProgress(fmt.toUpperCase(), async () => {
      const fn =
        fmt === "csv"
          ? api.reportsExportCsv
          : fmt === "xlsx"
            ? api.reportsExportXlsx
            : api.reportsExportPdf;
      const res = await fn?.({
        reportCode: selected,
        query,
        role: "supervisor",
        generatedBy: "ui",
      });
      if (!res || !res.ok) setError(userFacingError(res!));
      });
    } finally {
      setBusy(false);
    }
  };

  const savePrivate = async () => {
    if (warehouseId == null) {
      setError(t("errors.codes.WAREHOUSE_REQUIRED"));
      return;
    }
    setBusy(true);
    try {
      const res = await api.reportsSavedCreate?.({
        reportCode: selected,
        name: `${reportTitle(selected)} ${new Date().toISOString().slice(0, 16)}`,
        ownerId: "ui-user",
        visibility: "private",
        warehouseId,
        query,
        role: "supervisor",
      });
      if (!res || !res.ok) setError(userFacingError(res!));
      else await loadSaved();
    } finally {
      setBusy(false);
    }
  };

  const loadRuns = async () => {
    const res = await api.reportsRunsPage?.({ role: "supervisor", limit: 50 });
    if (res?.ok) setRuns(res.data as Array<Record<string, unknown>>);
  };

  const loadSaved = async () => {
    if (warehouseId == null) return;
    const res = await api.reportsSavedPage?.({
      ownerId: "ui-user",
      warehouseId,
      role: "supervisor",
    });
    if (res?.ok) setSaved(res.data as Array<Record<string, unknown>>);
  };

  useEffect(() => {
    if (tab === "runs") void loadRuns();
    if (tab === "saved") void loadSaved();
    // Intentionally refresh on tab/warehouse change only.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadRuns/loadSaved close over latest api/warehouseId
  }, [tab, warehouseId]);

  const dataset = (preview?.dataset ?? null) as {
    rows?: Array<Record<string, unknown>>;
    columns?: DatasetColumn[];
    dataQuality?: string;
    rowCount?: number;
    estimatedTotal?: number | null;
    warnings?: string[];
  } | null;

  return (
    <div className="page">
      <header className="page-header">
        <h1>{t("reports.title")}</h1>
        <p className="muted">{t("reports.subtitle")}</p>
      </header>

      <div className="toolbar" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="button" className={tab === "catalog" ? "primary" : ""} onClick={() => setTab("catalog")}>
          {t("reports.tabCatalog")}
        </button>
        <button type="button" className={tab === "saved" ? "primary" : ""} onClick={() => setTab("saved")}>
          {t("reports.tabSaved")}
        </button>
        <button type="button" className={tab === "runs" ? "primary" : ""} onClick={() => setTab("runs")}>
          {t("reports.tabRuns")}
        </button>
      </div>

      {error ? <div className="error-box">{error}</div> : null}
      <OperationProgressBar progress={progress} />

      {tab === "catalog" ? (
        <div className="split" style={{ display: "grid", gridTemplateColumns: "280px 1fr", gap: 16 }}>
          <aside>
            <label>
              {t("reports.category")}
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {categoryLabel(c)}
                  </option>
                ))}
              </select>
            </label>
            <ul className="list" style={{ maxHeight: 480, overflow: "auto" }}>
              {filtered.map((d) => (
                <li key={d.report_code}>
                  <button
                    type="button"
                    className={selected === d.report_code ? "primary" : ""}
                    onClick={() => {
                      setSelected(d.report_code);
                      setPreview(null);
                    }}
                  >
                    {reportTitle(d.report_code, d.name_key)}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <section>
            <h2>{reportTitle(selected, selectedDef?.name_key)}</h2>
            {selectedDef?.description_key ? (
              <p className="muted">
                {(() => {
                  const desc = t(selectedDef.description_key);
                  return desc === selectedDef.description_key ? null : desc;
                })()}
              </p>
            ) : null}
            <div className="toolbar" style={{ gap: 8, flexWrap: "wrap" }}>
              <label>
                {t("reports.warehouse")}{" "}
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
              <label>
                {t("reports.period")}
                <select value={datePreset} onChange={(e) => setDatePreset(e.target.value)}>
                  <option value="today">{t("reports.periodToday")}</option>
                  <option value="yesterday">{t("reports.periodYesterday")}</option>
                  <option value="last_7_days">{t("reports.period7")}</option>
                  <option value="last_30_days">{t("reports.period30")}</option>
                  <option value="last_90_days">{t("reports.period90")}</option>
                  <option value="current_month">{t("reports.periodMonth")}</option>
                  <option value="previous_month">{t("reports.periodPrevMonth")}</option>
                  <option value="current_year">{t("reports.periodYear")}</option>
                </select>
              </label>
              <button type="button" disabled={busy || warehouseId == null} onClick={() => void runPreview()}>
                {t("reports.preview")}
              </button>
              <button type="button" disabled={busy || warehouseId == null} onClick={() => void exportFmt("csv")}>
                CSV
              </button>
              <button type="button" disabled={busy || warehouseId == null} onClick={() => void exportFmt("xlsx")}>
                XLSX
              </button>
              <button type="button" disabled={busy || warehouseId == null} onClick={() => void exportFmt("pdf")}>
                PDF
              </button>
              <button type="button" disabled={busy || warehouseId == null} onClick={() => void savePrivate()}>
                {t("reports.savePrivate")}
              </button>
            </div>

            {dataset ? (
              <div>
                <p className="muted">
                  {t("reports.dataQuality")}:{" "}
                  {translateCode(t, "reports.qualityValues", dataset.dataQuality)} ·{" "}
                  {t("reports.metaRows", { count: dataset.rowCount ?? 0 })}
                  {dataset.estimatedTotal != null
                    ? ` · ${t("reports.metaEst", { count: dataset.estimatedTotal })}`
                    : ""}
                </p>
                {dataset.warnings?.length ? (
                  <p className="muted">{dataset.warnings.join(", ")}</p>
                ) : null}
                <div className="table-frame" style={{ maxHeight: 420 }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        {(dataset.columns ?? []).map((c) => (
                          <th key={c.key}>{columnLabel(c)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(dataset.rows ?? []).slice(0, 100).map((r, i) => (
                        <tr key={i}>
                          {(dataset.columns ?? []).map((c) => (
                            <td key={c.key}>
                              {c.key === "data_quality" || c.key === "status"
                                ? translateCode(t, "reports.qualityValues", r[c.key]) ||
                                  translateCode(t, "common.status", r[c.key]) ||
                                  String(r[c.key] ?? "")
                                : String(r[c.key] ?? "")}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="muted">{t("reports.previewHint")}</p>
            )}
          </section>
        </div>
      ) : null}

      {tab === "saved" ? (
        <ul className="list">
          {saved.map((s) => (
            <li key={String(s.id)}>
              {String(s.name)} · {reportTitle(String(s.report_code))} ·{" "}
              {translateCode(t, "reports.visibilityValues", s.visibility)}
            </li>
          ))}
        </ul>
      ) : null}

      {tab === "runs" ? (
        <ul className="list">
          {runs.map((r) => (
            <li key={String(r.id)}>
              {String(r.run_no)} · {reportTitle(String(r.report_code))} ·{" "}
              {translateCode(t, "common.status", r.status)} ·{" "}
              {translateCode(t, "abc.modes", r.mode)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
