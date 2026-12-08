import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import { PRODUCT_IMPORT_PAGE_SIZE } from "../services/productImport/importConstants.js";
import type {
  ProductFieldMapping,
  ProductImportCommitResult,
  ProductImportMode,
  ProductImportParseResult,
  ProductImportPreviewResult,
  ProductImportRowStatus,
} from "../services/productImport/importTypes.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { OperationProgressBar } from "./OperationProgressBar.js";

type Step = "select" | "mapping" | "preview" | "result";
type RowFilter = "all" | "error" | "create" | "update" | "skip";

interface ProductImportPageProps {
  client?: WarehouseMapClient;
}

export function ProductImportPage({ client }: ProductImportPageProps) {
  const { t, language } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const [step, setStep] = useState<Step>("select");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [filePath, setFilePath] = useState<string | null>(null);
  const [parseInfo, setParseInfo] = useState<ProductImportParseResult | null>(
    null,
  );
  const [mapping, setMapping] = useState<ProductFieldMapping>({
    reference: null,
    barcode: null,
    name: null,
  });
  const [mode, setMode] = useState<ProductImportMode>("upsert");
  const [preview, setPreview] = useState<ProductImportPreviewResult | null>(
    null,
  );
  const [commitResult, setCommitResult] =
    useState<ProductImportCommitResult | null>(null);
  const [filter, setFilter] = useState<RowFilter>("all");
  const [page, setPage] = useState(1);

  const resetFlow = useCallback(() => {
    setStep("select");
    setFilePath(null);
    setParseInfo(null);
    setMapping({ reference: null, barcode: null, name: null });
    setMode("upsert");
    setPreview(null);
    setCommitResult(null);
    setFilter("all");
    setPage(1);
    setError(null);
    setNotice(null);
  }, []);

  const parsePath = useCallback(
    async (path: string) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const res = await api.parseProductImportFile(path);
        if (!res.ok) {
          const codeKey = `import.errors.${res.error.message}`;
          const localized = t(codeKey);
          setError(
            localized !== codeKey
              ? localized
              : userFacingError(res) || res.error.message,
          );
          return;
        }
        setParseInfo(res.data);
        setMapping(res.data.suggestedMapping);
        setPreview(null);
        setCommitResult(null);
        setStep("mapping");
      } catch {
        setError(t("import.electronRequired"));
      } finally {
        setBusy(false);
      }
    },
    [api, t],
  );

  const onPick = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const picked = await api.pickProductImportFile();
      if (!picked.ok) {
        setError(userFacingError(picked) || picked.error.message);
        return;
      }
      if (picked.data.cancelled) return;
      setFilePath(picked.data.filePath);
      await parsePath(picked.data.filePath);
    } catch {
      setError(t("import.electronRequired"));
      setBusy(false);
    }
  }, [api, parsePath, t]);

  const onReparse = useCallback(async () => {
    if (!filePath) return;
    await parsePath(filePath);
  }, [filePath, parsePath]);

  const onPreview = useCallback(async () => {
    if (!parseInfo) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.previewProductImport({
        importId: parseInfo.importId,
        mapping,
        mode,
      });
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      setPreview(res.data);
      setPage(1);
      setStep("preview");
    } catch {
      setError(t("import.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, mapping, mode, parseInfo, t]);

  const onCommit = useCallback(async () => {
    if (!parseInfo || !preview?.canCommit) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.commitProductImport({
        importId: parseInfo.importId,
        mapping,
        mode,
      });
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      setCommitResult(res.data);
      setStep("result");
    } catch {
      setError(t("import.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, mapping, mode, parseInfo, preview, t]);

  const onExportErrors = useCallback(async () => {
    const rows =
      commitResult?.errorRows ??
      preview?.rows
        .filter((r) => r.status === "error")
        .map((r) => ({
          rowNumber: r.rowNumber,
          reference: r.reference,
          errors: r.errors,
        })) ??
      [];
    if (rows.length === 0) return;
    setBusy(true);
    try {
      const res = await api.exportProductImportErrors({
        errorRows: rows,
        language,
      });
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      if (!res.data.cancelled) setNotice(t("import.exportDone"));
    } catch {
      setError(t("import.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, commitResult, language, preview, t]);

  const formatIssue = useCallback(
    (code: string, detail?: string) => {
      const base = t(`import.errors.${code}`);
      return detail ? `${base} (${detail})` : base;
    },
    [t],
  );

  const statusLabel = useCallback(
    (status: ProductImportRowStatus) => {
      switch (status) {
        case "create":
          return t("import.statusCreate");
        case "update":
          return t("import.statusUpdate");
        case "unchanged":
          return t("import.statusUnchanged");
        case "skip":
          return t("import.statusSkip");
        case "error":
          return t("import.statusError");
      }
    },
    [t],
  );

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    if (filter === "all") return preview.rows;
    if (filter === "skip") {
      return preview.rows.filter(
        (r) => r.status === "skip" || r.status === "unchanged",
      );
    }
    return preview.rows.filter((r) => r.status === filter);
  }, [filter, preview]);

  const pageCount = Math.max(
    1,
    Math.ceil(filteredRows.length / PRODUCT_IMPORT_PAGE_SIZE),
  );
  const pageRows = filteredRows.slice(
    (page - 1) * PRODUCT_IMPORT_PAGE_SIZE,
    page * PRODUCT_IMPORT_PAGE_SIZE,
  );

  const headerOptions = parseInfo?.headers ?? [];

  return (
    <div className="import-page">
      <aside className="import-page__steps" aria-label={t("import.title")}>
        <h2>{t("import.title")}</h2>
        <ol>
          <li className={step === "select" ? "is-active" : ""}>
            {t("import.stepSelect")}
          </li>
          <li className={step === "mapping" ? "is-active" : ""}>
            {t("import.stepMapping")}
          </li>
          <li className={step === "preview" ? "is-active" : ""}>
            {t("import.stepPreview")}
          </li>
          <li className={step === "result" ? "is-active" : ""}>
            {t("import.stepResult")}
          </li>
        </ol>
        <div className="import-page__actions">
          <button type="button" disabled={busy} onClick={() => void onPick()}>
            {t("import.pickFile")}
          </button>
          <button
            type="button"
            disabled={busy || !filePath}
            onClick={() => void onReparse()}
          >
            {t("import.reparse")}
          </button>
          <button
            type="button"
            disabled={busy || !preview?.canCommit || step === "result"}
            onClick={() => void onCommit()}
          >
            {t("import.startImport")}
          </button>
          <button type="button" disabled={busy} onClick={resetFlow}>
            {t("import.cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onExportErrors()}
          >
            {t("import.exportErrors")}
          </button>
        </div>
      </aside>

      <main className="import-page__main">
        {error ? (
          <p className="import-page__error" role="alert">
            {error}
          </p>
        ) : null}
        <OperationProgressBar
          progress={busy ? { label: t("common.workingPleaseWait") } : null}
        />
        {notice ? <p className="import-page__notice">{notice}</p> : null}

        {parseInfo ? (
          <p className="muted">
            {t("import.fileLabel")}: {parseInfo.fileName} ·{" "}
            {t("import.rowCount", { count: parseInfo.rowCount })}
          </p>
        ) : (
          <p className="muted">{t("import.stepSelect")}</p>
        )}

        {(step === "mapping" || step === "preview") && parseInfo ? (
          <section className="import-page__mapping">
            <h3>{t("import.mappingTitle")}</h3>
            <label>
              {t("import.mappingReference")}
              <select
                value={mapping.reference ?? ""}
                onChange={(e) =>
                  setMapping((m) => ({
                    ...m,
                    reference: e.target.value || null,
                  }))
                }
              >
                <option value="">{t("import.mappingNone")}</option>
                {headerOptions.map((h) => (
                  <option key={`ref-${h}`} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("import.mappingBarcode")}
              <select
                value={mapping.barcode ?? ""}
                onChange={(e) =>
                  setMapping((m) => ({
                    ...m,
                    barcode: e.target.value || null,
                  }))
                }
              >
                <option value="">{t("import.mappingNone")}</option>
                {headerOptions.map((h) => (
                  <option key={`bc-${h}`} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("import.mappingName")}
              <select
                value={mapping.name ?? ""}
                onChange={(e) =>
                  setMapping((m) => ({
                    ...m,
                    name: e.target.value || null,
                  }))
                }
              >
                <option value="">{t("import.mappingNone")}</option>
                {headerOptions.map((h) => (
                  <option key={`nm-${h}`} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>

            <fieldset>
              <legend>{t("import.mode")}</legend>
              {(
                [
                  ["upsert", "modeUpsert", "modeUpsertHint"],
                  ["insert_only", "modeInsertOnly", "modeInsertOnlyHint"],
                  ["strict", "modeStrict", "modeStrictHint"],
                ] as const
              ).map(([value, labelKey, hintKey]) => (
                <label key={value} className="import-page__mode">
                  <input
                    type="radio"
                    name="import-mode"
                    checked={mode === value}
                    onChange={() => setMode(value)}
                  />
                  <span>
                    {t(`import.${labelKey}`)}
                    <small className="muted"> — {t(`import.${hintKey}`)}</small>
                  </span>
                </label>
              ))}
            </fieldset>

            <button type="button" disabled={busy} onClick={() => void onPreview()}>
              {t("import.runPreview")}
            </button>
          </section>
        ) : null}

        {step === "preview" && preview ? (
          <section className="import-page__preview">
            <div className="import-page__filters">
              {(
                [
                  ["all", "filterAll"],
                  ["error", "filterError"],
                  ["create", "filterCreate"],
                  ["update", "filterUpdate"],
                  ["skip", "filterSkip"],
                ] as const
              ).map(([value, key]) => (
                <button
                  key={value}
                  type="button"
                  className={filter === value ? "is-active" : ""}
                  onClick={() => {
                    setFilter(value);
                    setPage(1);
                  }}
                >
                  {t(`import.${key}`)}
                </button>
              ))}
            </div>
            <table className="import-page__table">
              <thead>
                <tr>
                  <th>{t("import.colRow")}</th>
                  <th>{t("import.colReference")}</th>
                  <th>{t("import.colBarcode")}</th>
                  <th>{t("import.colName")}</th>
                  <th>{t("import.colStatus")}</th>
                  <th>{t("import.colMessage")}</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.rowNumber} className={`status-${row.status}`}>
                    <td>{row.rowNumber}</td>
                    <td>{row.reference}</td>
                    <td>{row.barcode ?? ""}</td>
                    <td>{row.name}</td>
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
            <div className="import-page__pager">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                {t("common.previous")}
              </button>
              <span>
                {page} / {pageCount}
              </span>
              <button
                type="button"
                disabled={page >= pageCount}
                onClick={() => setPage((p) => p + 1)}
              >
                {t("common.next")}
              </button>
            </div>
          </section>
        ) : null}

        {step === "result" && commitResult ? (
          <section className="import-page__result">
            <h3>{t("import.resultTitle")}</h3>
            <ul>
              <li>
                {t("import.resultCreated")}: {commitResult.created}
              </li>
              <li>
                {t("import.resultUpdated")}: {commitResult.updated}
              </li>
              <li>
                {t("import.resultSkipped")}: {commitResult.skipped}
              </li>
              <li>
                {t("import.resultFailed")}: {commitResult.failed}
              </li>
              <li>
                {t("import.resultDuration", { ms: commitResult.durationMs })}
              </li>
            </ul>
          </section>
        ) : null}
      </main>

      <aside className="import-page__stats">
        <h3>{t("import.statsTitle")}</h3>
        {preview ? (
          <ul>
            <li>
              {t("import.total")}: {preview.summary.total}
            </li>
            <li>
              {t("import.create")}: {preview.summary.create}
            </li>
            <li>
              {t("import.update")}: {preview.summary.update}
            </li>
            <li>
              {t("import.unchanged")}: {preview.summary.unchanged}
            </li>
            <li>
              {t("import.skip")}: {preview.summary.skip}
            </li>
            <li>
              {t("import.error")}: {preview.summary.error}
            </li>
            <li>
              {t("import.warning")}: {preview.summary.warning}
            </li>
            <li className={preview.canCommit ? "ok" : "bad"}>
              {preview.canCommit
                ? t("import.canCommit")
                : t("import.cannotCommit")}
            </li>
          </ul>
        ) : (
          <p className="muted">—</p>
        )}
      </aside>
    </div>
  );
}
