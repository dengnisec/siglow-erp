import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import { INVENTORY_IMPORT_PAGE_SIZE, MAX_INVENTORY_IMPORT_ROWS } from "../services/inventoryImport/inventoryImportConstants.js";
import type {
  InventoryFieldMapping,
  InventoryImportCommitResult,
  InventoryImportMode,
  InventoryImportParseResult,
  InventoryImportPreviewPage,
  InventoryImportPreviewRow,
  InventoryImportRowFilter,
  InventoryImportRowStatus,
  InventoryImportSummary,
} from "../services/inventoryImport/inventoryImportTypes.js";
import { emptyInventoryFieldMapping } from "../services/inventoryImport/inventoryImportMapping.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { OperationProgressBar } from "./OperationProgressBar.js";

type Step = "select" | "mapping" | "mode" | "preview" | "result";
type UiStatus =
  | "idle"
  | "picking"
  | "parsing"
  | "mapping"
  | "previewing"
  | "ready"
  | "committing"
  | "success"
  | "cancelled"
  | "error";

interface InventoryImportPageProps {
  client?: WarehouseMapClient;
}

function emptyMapping(): InventoryFieldMapping {
  return emptyInventoryFieldMapping();
}

export function InventoryImportPage({ client }: InventoryImportPageProps) {
  const { t, language } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [step, setStep] = useState<Step>("select");
  const [uiStatus, setUiStatus] = useState<UiStatus>("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [filePath, setFilePath] = useState<string | null>(null);
  const [parseInfo, setParseInfo] = useState<InventoryImportParseResult | null>(
    null,
  );
  const [mapping, setMapping] = useState<InventoryFieldMapping>(emptyMapping);
  const [warehouseCode, setWarehouseCode] = useState("");
  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [mode, setMode] = useState<InventoryImportMode>("increment");
  const [summary, setSummary] = useState<InventoryImportSummary | null>(null);
  const [canCommit, setCanCommit] = useState(false);
  const [pageRows, setPageRows] = useState<InventoryImportPreviewRow[]>([]);
  const [page, setPage] = useState(1);
  const [totalRows, setTotalRows] = useState(0);
  const [filteredTotal, setFilteredTotal] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [filter, setFilter] = useState<InventoryImportRowFilter>("all");
  const [commitResult, setCommitResult] =
    useState<InventoryImportCommitResult | null>(null);

  const selectedWarehouseCode = useMemo(() => {
    if (
      warehouseCode &&
      warehouses.some((w) => w.code === warehouseCode)
    ) {
      return warehouseCode;
    }
    return warehouses[0]?.code ?? "";
  }, [warehouseCode, warehouses]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.listWarehouses();
        if (!alive.current || !res.ok) return;
        setWarehouses(res.data);
      } catch {
        /* ignore */
      }
    })();
  }, [api]);

  useEffect(() => {
    if (warehouses.length === 0) return;
    if (
      warehouseCode &&
      warehouses.some((w) => w.code === warehouseCode)
    ) {
      return;
    }
    setWarehouseCode(warehouses[0]?.code ?? "");
  }, [warehouses, warehouseCode]);

  const locked = uiStatus === "committing" || uiStatus === "success";

  const formatIssue = useCallback(
    (code: string, detail?: string) => {
      if (code === "LOCATION_NOT_ACTIVE" && detail) {
        const [status, loc] = detail.split("|");
        return t("inventoryImport.errors.LOCATION_NOT_ACTIVE", {
          locationCode: loc ?? detail,
          status: status ?? detail,
        });
      }
      if (code === "DUPLICATE_FILE_ROW" && detail) {
        return t("inventoryImport.errors.DUPLICATE_FILE_ROW", { row: detail });
      }
      const key = `inventoryImport.errors.${code}`;
      const base = t(key);
      return detail && base === key ? `${code} (${detail})` : detail ? `${base}` : base;
    },
    [t],
  );

  const statusLabel = useCallback(
    (status: InventoryImportRowStatus) => {
      switch (status) {
        case "create":
          return t("inventoryImport.statusCreate");
        case "increment":
          return t("inventoryImport.statusIncrement");
        case "replace":
          return t("inventoryImport.statusReplace");
        case "unchanged":
          return t("inventoryImport.statusUnchanged");
        case "error":
          return t("inventoryImport.statusError");
        case "warning":
          return t("inventoryImport.statusWarning");
        default:
          return status;
      }
    },
    [t],
  );

  const resetFlow = useCallback(async () => {
    const importId = parseInfo?.importId;
    if (importId && api.cancelInventoryImport) {
      try {
        await api.cancelInventoryImport(importId);
      } catch {
        /* ignore */
      }
    }
    if (!alive.current) return;
    setStep("select");
    setUiStatus("cancelled");
    setBusy(false);
    setError(null);
    setNotice(null);
    setFilePath(null);
    setParseInfo(null);
    setMapping(emptyMapping());
    setWarehouseCode(warehouses[0]?.code ?? "");
    setMode("increment");
    setSummary(null);
    setCanCommit(false);
    setPageRows([]);
    setPage(1);
    setTotalRows(0);
    setFilter("all");
    setCommitResult(null);
    setUiStatus("idle");
  }, [api, parseInfo?.importId, warehouses]);

  const applyPreviewPage = useCallback((preview: InventoryImportPreviewPage) => {
    setSummary(preview.summary);
    setCanCommit(preview.canCommit);
    setPageRows(preview.rows);
    setPage(preview.page);
    setTotalRows(preview.totalRows);
    setFilteredTotal(preview.filteredTotal);
    setPageCount(preview.pageCount);
    setFilter(preview.statusFilter);
  }, []);

  const onPick = async () => {
    if (busy || locked) return;
    setBusy(true);
    setUiStatus("picking");
    setError(null);
    try {
      const pick = await api.pickInventoryImportFile!();
      if (!alive.current) return;
      if (!pick.ok) {
        setError(userFacingError(pick));
        setUiStatus("error");
        return;
      }
      if (pick.data.cancelled) {
        setUiStatus("idle");
        return;
      }
      setFilePath(pick.data.filePath);
      setUiStatus("parsing");
      const parsed = await api.parseInventoryImportFile!(pick.data.filePath);
      if (!alive.current) return;
      if (!parsed.ok) {
        const code = parsed.error.message;
        const translated = t(`inventoryImport.errors.${code}`);
        setError(
          translated.startsWith("inventoryImport.")
            ? userFacingError(parsed)
            : translated,
        );
        setUiStatus("error");
        return;
      }
      setParseInfo(parsed.data);
      setMapping(parsed.data.suggestedMapping);
      setStep("mapping");
      setUiStatus("mapping");
      setNotice(
        t("inventoryImport.rowCount", { count: parsed.data.rowCount }),
      );
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onDownloadTemplate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api.downloadInventoryImportTemplate!(language);
      if (!alive.current) return;
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const runPreview = async (
    nextPage = 1,
    nextFilter: InventoryImportRowFilter = filter,
  ) => {
    if (!parseInfo || busy || locked) return;
    if (!selectedWarehouseCode.trim()) {
      setError(t("inventoryImport.selectWarehouseFirst"));
      setUiStatus("error");
      return;
    }
    setBusy(true);
    setUiStatus("previewing");
    setError(null);
    setNotice(
      t("inventoryImport.validating", {
        count: parseInfo.rowCount.toLocaleString(),
      }),
    );
    try {
      const res = await api.previewInventoryImport!({
        importId: parseInfo.importId,
        mapping,
        mode,
        warehouseCode: selectedWarehouseCode,
        page: nextPage,
        pageSize: INVENTORY_IMPORT_PAGE_SIZE,
        statusFilter: nextFilter,
      });
      if (!alive.current) return;
      if (!res.ok) {
        const code = res.error.message;
        const translated = t(`inventoryImport.errors.${code}`);
        setError(
          translated.startsWith("inventoryImport.")
            ? userFacingError(res)
            : translated,
        );
        setUiStatus("error");
        return;
      }
      applyPreviewPage(res.data);
      setStep("preview");
      setUiStatus("ready");
      setNotice(null);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onCommit = async () => {
    if (!parseInfo || !canCommit || busy || locked) return;
    if (!window.confirm(t("inventoryImport.confirmPrompt"))) return;
    setBusy(true);
    setUiStatus("committing");
    setError(null);
    setNotice(t("inventoryImport.committing"));
    try {
      const res = await api.commitInventoryImport!({
        importId: parseInfo.importId,
      });
      if (!alive.current) return;
      if (!res.ok) {
        const code = res.error.message;
        const translated = t(`inventoryImport.errors.${code}`);
        setError(
          translated.startsWith("inventoryImport.")
            ? userFacingError(res)
            : translated,
        );
        setUiStatus("error");
        setCanCommit(false);
        return;
      }
      setCommitResult(res.data);
      setStep("result");
      setUiStatus("success");
      setNotice(null);
      // Inventory change is broadcast by Main after successful commit.
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onExportErrors = async () => {
    if (!parseInfo || busy) return;
    setBusy(true);
    try {
      const res = await api.exportInventoryImportErrors!({
        importId: parseInfo.importId,
        language,
      });
      if (!alive.current) return;
      if (!res.ok) setError(userFacingError(res));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const headerOptions = parseInfo?.headers ?? [];

  const setMapField = (field: keyof InventoryFieldMapping, value: string) => {
    if (locked) return;
    setMapping((prev) => ({
      ...prev,
      [field]: value === "" ? null : value,
    }));
    setCanCommit(false);
    setSummary(null);
  };

  return (
    <div className="import-page">
      <aside
        className="import-page__steps"
        aria-label={t("inventoryImport.title")}
      >
        <h2>{t("inventoryImport.title")}</h2>
        <ol>
          <li className={step === "select" ? "is-active" : ""}>
            {t("inventoryImport.stepSelect")}
          </li>
          <li className={step === "mapping" ? "is-active" : ""}>
            {t("inventoryImport.stepMapping")}
          </li>
          <li className={step === "mode" ? "is-active" : ""}>
            {t("inventoryImport.stepMode")}
          </li>
          <li className={step === "preview" ? "is-active" : ""}>
            {t("inventoryImport.stepPreview")}
          </li>
          <li className={step === "result" ? "is-active" : ""}>
            {t("inventoryImport.stepResult")}
          </li>
        </ol>
        <div className="import-page__actions">
          <button type="button" disabled={busy || locked} onClick={() => void onPick()}>
            {t("inventoryImport.pickFile")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onDownloadTemplate()}
          >
            {t("inventoryImport.downloadTemplate")}
          </button>
          <button
            type="button"
            disabled={busy || !parseInfo || locked}
            onClick={() => {
              setStep("mode");
              setUiStatus("mapping");
            }}
          >
            {t("inventoryImport.stepMode")}
          </button>
          <button
            type="button"
            disabled={busy || !parseInfo || locked}
            onClick={() => void runPreview(1)}
          >
            {t("inventoryImport.runPreview")}
          </button>
          <button
            type="button"
            disabled={busy || !canCommit || step === "result"}
            onClick={() => void onCommit()}
          >
            {t("inventoryImport.startImport")}
          </button>
          <button type="button" disabled={busy} onClick={() => void resetFlow()}>
            {t("inventoryImport.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !parseInfo}
            onClick={() => void onExportErrors()}
          >
            {t("inventoryImport.exportErrors")}
          </button>
        </div>
      </aside>

      <main className="import-page__main">
        {error ? (
          <p className="import-page__error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? <p className="import-page__notice">{notice}</p> : null}
        <OperationProgressBar
          progress={busy ? { label: t("common.workingPleaseWait") } : null}
        />

        {filePath ? (
          <p>
            {t("inventoryImport.fileLabel")}: <code>{filePath}</code>
          </p>
        ) : null}

        {(step === "mapping" || step === "mode" || step === "preview") &&
        parseInfo ? (
          <section className="import-page__section">
            <h3>{t("inventoryImport.mappingTitle")}</h3>
            <label className="import-page__map-row">
              <span>{t("inventoryImport.warehouseLabel")}</span>
              <select
                disabled={locked || busy || warehouses.length === 0}
                value={selectedWarehouseCode}
                onChange={(e) => {
                  if (locked) return;
                  setWarehouseCode(e.target.value);
                  setCanCommit(false);
                  setSummary(null);
                  setError(null);
                }}
              >
                {warehouses.length === 0 ? (
                  <option value="">
                    {t("inventoryImport.warehousePlaceholder")}
                  </option>
                ) : (
                  warehouses.map((w) => (
                    <option key={w.id} value={w.code}>
                      {w.code} — {w.name}
                    </option>
                  ))
                )}
              </select>
            </label>
            {(
              [
                ["reference", "mappingReference"],
                ["aisle", "mappingAisle"],
                ["zone", "mappingZone"],
                ["level", "mappingLevel"],
                ["position", "mappingPosition"],
                ["quantity", "mappingQuantity"],
                ["batchNo", "mappingBatch"],
              ] as const
            ).map(([field, labelKey]) => (
              <label key={field} className="import-page__map-row">
                <span>{t(`inventoryImport.${labelKey}`)}</span>
                <select
                  disabled={locked || busy}
                  value={mapping[field] ?? ""}
                  onChange={(e) => setMapField(field, e.target.value)}
                >
                  <option value="">{t("inventoryImport.mappingNone")}</option>
                  {headerOptions.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </section>
        ) : null}

        {(step === "mode" || step === "preview") && parseInfo ? (
          <section className="import-page__section">
            <h3>{t("inventoryImport.modeTitle")}</h3>
            <fieldset disabled={locked || busy}>
              {(
                [
                  ["increment", "modeIncrement", "modeIncrementHint"],
                  ["first_init", "modeFirstInit", "modeFirstInitHint"],
                  ["replace", "modeReplace", "modeReplaceHint"],
                ] as const
              ).map(([value, labelKey, hintKey]) => (
                <label key={value} className="import-page__mode-row">
                  <input
                    type="radio"
                    name="inventory-import-mode"
                    checked={mode === value}
                    onChange={() => {
                      setMode(value);
                      setCanCommit(false);
                      setSummary(null);
                    }}
                  />
                  <span>
                    <strong>{t(`inventoryImport.${labelKey}`)}</strong>
                    <br />
                    {t(`inventoryImport.${hintKey}`)}
                  </span>
                </label>
              ))}
            </fieldset>
            {mode === "replace" ? (
              <p className="import-page__error" role="status">
                {t("inventoryImport.modeReplaceWarning")}
              </p>
            ) : null}
            {mode === "first_init" ? (
              <p className="import-page__notice" role="status">
                {t("inventoryImport.modeFirstInitHint")}
              </p>
            ) : null}
            <div className="import-page__risk">
              <h4>{t("inventoryImport.riskTitle")}</h4>
              <p>{t("inventoryImport.riskBody")}</p>
              <p>
                {t("inventoryImport.maxRowsHint", {
                  max: MAX_INVENTORY_IMPORT_ROWS.toLocaleString(),
                })}
              </p>
            </div>
          </section>
        ) : null}

        {summary ? (
          <section className="import-page__section">
            <h3>{t("inventoryImport.statsTitle")}</h3>
            <ul className="import-page__stats">
              <li>
                {t("inventoryImport.total")}: {summary.total}
              </li>
              <li>
                {t("inventoryImport.create")}: {summary.create}
              </li>
              <li>
                {t("inventoryImport.increment")}: {summary.increment}
              </li>
              <li>
                {t("inventoryImport.replace")}: {summary.replace}
              </li>
              <li>
                {t("inventoryImport.unchanged")}: {summary.unchanged}
              </li>
              <li>
                {t("inventoryImport.error")}: {summary.error}
              </li>
              <li>
                {t("inventoryImport.warning")}: {summary.warning}
              </li>
              <li>
                {t("inventoryImport.affectedProducts")}:{" "}
                {summary.affectedProducts}
              </li>
              <li>
                {t("inventoryImport.affectedLocations")}:{" "}
                {summary.affectedLocations}
              </li>
              <li>
                {t("inventoryImport.quantityDelta")}: {summary.quantityDelta}
              </li>
            </ul>
            <p>
              {canCommit
                ? t("inventoryImport.canCommit")
                : t("inventoryImport.cannotCommit")}
            </p>
          </section>
        ) : null}

        {step === "preview" ? (
          <section className="import-page__section">
            <div className="import-page__filters">
              {(
                [
                  "all",
                  "error",
                  "warning",
                  "create",
                  "increment",
                  "replace",
                  "unchanged",
                ] as const
              ).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={filter === f ? "is-active" : ""}
                  disabled={busy}
                  onClick={() => void runPreview(1, f)}
                >
                  {t(
                    f === "all"
                      ? "inventoryImport.filterAll"
                      : f === "error"
                        ? "inventoryImport.filterError"
                        : f === "warning"
                          ? "inventoryImport.filterWarning"
                          : f === "create"
                            ? "inventoryImport.filterCreate"
                            : f === "increment"
                              ? "inventoryImport.filterIncrement"
                              : f === "replace"
                                ? "inventoryImport.filterReplace"
                                : "inventoryImport.filterUnchanged",
                  )}
                </button>
              ))}
            </div>
            <p>
              {t("inventoryImport.pageInfo", {
                page,
                total: filteredTotal,
              })}{" "}
              ({t("inventoryImport.total")}: {totalRows})
            </p>
            <div className="import-page__pager">
              <button
                type="button"
                disabled={busy || page <= 1}
                onClick={() => void runPreview(page - 1, filter)}
              >
                {t("common.previous")}
              </button>
              <button
                type="button"
                disabled={busy || page >= pageCount}
                onClick={() => void runPreview(page + 1, filter)}
              >
                {t("common.next")}
              </button>
            </div>
            <div className="import-page__table-wrap">
              <table className="import-page__table">
                <thead>
                  <tr>
                    <th>{t("inventoryImport.colRow")}</th>
                    <th>{t("inventoryImport.colReference")}</th>
                    <th>{t("inventoryImport.colWarehouse")}</th>
                    <th>{t("inventoryImport.colLocation")}</th>
                    <th>{t("inventoryImport.colBatch")}</th>
                    <th>{t("inventoryImport.colQuantity")}</th>
                    <th>{t("inventoryImport.colStatus")}</th>
                    <th>{t("inventoryImport.colErrors")}</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((row) => (
                    <tr
                      key={row.rowNumber}
                      className={
                        row.status === "error" ? "is-error" : undefined
                      }
                    >
                      <td>{row.rowNumber}</td>
                      <td>{row.reference}</td>
                      <td>{row.warehouseCode}</td>
                      <td>{row.locationCode}</td>
                      <td>{row.batchNo ?? ""}</td>
                      <td>{row.quantity}</td>
                      <td>{statusLabel(row.status)}</td>
                      <td>
                        {row.errors
                          .map((e) => formatIssue(e.code, e.detail))
                          .join("; ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {step === "result" && commitResult ? (
          <section className="import-page__section">
            <h3>{t("inventoryImport.resultTitle")}</h3>
            <ul>
              <li>
                {t("inventoryImport.resultCreated", {
                  count: commitResult.created,
                })}
              </li>
              <li>
                {t("inventoryImport.resultIncremented", {
                  count: commitResult.incremented,
                })}
              </li>
              <li>
                {t("inventoryImport.resultReplaced", {
                  count: commitResult.replaced,
                })}
              </li>
              <li>
                {t("inventoryImport.resultUnchanged", {
                  count: commitResult.unchanged,
                })}
              </li>
              <li>
                {t("inventoryImport.resultDelta", {
                  count: commitResult.quantityDelta,
                })}
              </li>
              <li>
                {t("inventoryImport.resultDuration", {
                  ms: commitResult.durationMs,
                })}
              </li>
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
