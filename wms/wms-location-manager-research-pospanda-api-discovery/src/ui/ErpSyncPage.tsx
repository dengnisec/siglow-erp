import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import type { IntegrationSource, IntegrationEvent } from "../services/integration/integrationTypes.js";
import type { ScanResult, SourceSyncStatus } from "../services/integration/index.js";
import type { IpcResult } from "../shared/ipc.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type ErpIngestFileRow,
  type ErpIngestFilesPage,
  type WarehouseMapClient,
} from "./wmsApiClient.js";
import { ErpSyncStagingOrdersPanel } from "./ErpSyncStagingOrdersPanel.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";

interface ErpSyncPageProps {
  client?: WarehouseMapClient;
  /** Stage 19.1: called after a successful promotion so the shell can jump to the formal order. */
  onPromoted?: (outboundOrderId: number) => void;
}

type ErpTabKey = "overview" | "files" | "orders";

const INBOUND_SUBDIRS = ["ready", "processing", "processed", "failed", "duplicate", "conflict", "archive"] as const;
const OUTBOUND_SUBDIRS = ["ready", "sent", "failed", "archive"] as const;

export function ErpSyncPage({ client, onPromoted }: ErpSyncPageProps) {
  const { t, language } = useTranslation();
  const { actor } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const [sources, setSources] = useState<IntegrationSource[]>([]);
  const [selectedSourceCode, setSelectedSourceCode] = useState<string | null>(null);
  const [status, setStatus] = useState<SourceSyncStatus | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [tab, setTab] = useState<ErpTabKey>("overview");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastScanResult, setLastScanResult] = useState<ScanResult | null>(null);

  const [showConfigForm, setShowConfigForm] = useState(false);
  const [formSourceCode, setFormSourceCode] = useState("");
  const [formSourceName, setFormSourceName] = useState("");
  const [formDelimiter, setFormDelimiter] = useState<"," | ";">(",");
  const [formDefaultWarehouseId, setFormDefaultWarehouseId] = useState<number | "">("");
  const [formScanIntervalSeconds, setFormScanIntervalSeconds] = useState("60");
  const [formFileStabilitySeconds, setFormFileStabilitySeconds] = useState("5");
  const [formMaxFileSizeMb, setFormMaxFileSizeMb] = useState("25");
  const [formMaxRows, setFormMaxRows] = useState("50000");
  const [formCustomRootPath, setFormCustomRootPath] = useState("");

  const [files, setFiles] = useState<ErpIngestFilesPage | null>(null);
  const [filesStatusFilter, setFilesStatusFilter] = useState("");
  const [filesPage, setFilesPage] = useState(1);
  const [fileDetail, setFileDetail] = useState<{
    file: ErpIngestFileRow;
    events: IntegrationEvent[];
  } | null>(null);

  const [ordersRefreshSignal, setOrdersRefreshSignal] = useState(0);

  const selectedSource = useMemo(
    () => sources.find((s) => s.source_code === selectedSourceCode) ?? null,
    [sources, selectedSourceCode],
  );

  const showError = useCallback((result: Extract<IpcResult<unknown>, { ok: false }>) => {
    setError(userFacingError(result) || result.error.message);
  }, []);

  const loadSources = useCallback(async () => {
    const res = await api.integrationSourcesList?.();
    if (!alive.current || !res) return;
    if (!res.ok) {
      showError(res);
      return;
    }
    const folderSources = res.data.filter((s) => s.adapter_code === "folder_csv_sales_order");
    setSources(folderSources);
    if (!selectedSourceCode && folderSources[0]) {
      setSelectedSourceCode(folderSources[0].source_code);
    }
  }, [api, selectedSourceCode, showError]);

  const loadStatus = useCallback(
    async (sourceCode: string) => {
      const res = await api.erpSyncStatus?.(sourceCode);
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setStatus(res.data);
    },
    [api, showError],
  );

  useEffect(() => {
    void loadSources();
    void (async () => {
      const res = await api.listWarehouses();
      if (alive.current && res.ok) setWarehouses(res.data);
    })();
  }, [api, loadSources]);

  useEffect(() => {
    if (!selectedSourceCode) {
      setStatus(null);
      return;
    }
    void loadStatus(selectedSourceCode);
  }, [selectedSourceCode, loadStatus]);

  const loadFiles = useCallback(async () => {
    if (!selectedSourceCode) return;
    const res = await api.erpSyncFilesList?.({
      sourceCode: selectedSourceCode,
      ...(filesStatusFilter ? { status: filesStatusFilter } : {}),
      page: filesPage,
      pageSize: 20,
    });
    if (!alive.current || !res) return;
    if (!res.ok) {
      showError(res);
      return;
    }
    setFiles(res.data);
  }, [api, selectedSourceCode, filesStatusFilter, filesPage, showError]);

  useEffect(() => {
    if (tab === "files") void loadFiles();
  }, [tab, loadFiles]);

  useEffect(() => {
    if (!selectedSourceCode || !status || (!status.isAutoScanEnabled && !status.isScanning)) return;
    const timer = window.setInterval(() => {
      void loadStatus(selectedSourceCode);
      if (tab === "files") void loadFiles();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [selectedSourceCode, status, tab, loadStatus, loadFiles]);

  const bumpOrdersRefresh = useCallback(() => {
    setOrdersRefreshSignal((n) => n + 1);
  }, []);

  const openConfigForm = useCallback(() => {
    setFormSourceCode(selectedSource?.source_code ?? "");
    setFormSourceName(selectedSource?.source_name ?? "");
    if (status) {
      setFormDelimiter(status.config.delimiter);
      setFormDefaultWarehouseId(status.config.defaultWarehouseId ?? "");
      setFormScanIntervalSeconds(String(status.config.scanIntervalSeconds));
      setFormFileStabilitySeconds(String(status.config.fileStabilitySeconds));
      setFormMaxFileSizeMb(String(status.config.maxFileSizeMb));
      setFormMaxRows(String(status.config.maxRows));
      setFormCustomRootPath(status.config.customRootPath ?? "");
    } else {
      setFormCustomRootPath("");
    }
    setShowConfigForm(true);
  }, [selectedSource, status]);

  const handleConfigureSubmit = useCallback(async () => {
    setError(null);
    setNotice(null);
    if (!formSourceCode.trim()) {
      setError(t("inventoryAudit.erpSync.sourceCodeRequired"));
      return;
    }
    setBusy(true);
    try {
      const res = await api.erpSyncSourceConfigure?.({
        sourceCode: formSourceCode.trim(),
        ...(formSourceName.trim() ? { sourceName: formSourceName.trim() } : {}),
        delimiter: formDelimiter,
        defaultWarehouseId: formDefaultWarehouseId === "" ? null : formDefaultWarehouseId,
        customRootPath: formCustomRootPath.trim() === "" ? null : formCustomRootPath.trim(),
        scanIntervalSeconds: Number(formScanIntervalSeconds) || 60,
        fileStabilitySeconds: Number(formFileStabilitySeconds) || 0,
        maxFileSizeMb: Number(formMaxFileSizeMb) || 25,
        maxRows: Number(formMaxRows) || 50_000,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setStatus(res.data);
      setShowConfigForm(false);
      setNotice(t("inventoryAudit.erpSync.configSaved"));
      await loadSources();
      setSelectedSourceCode(formSourceCode.trim());
    } finally {
      setBusy(false);
    }
  }, [
    api,
    formSourceCode,
    formSourceName,
    formDelimiter,
    formDefaultWarehouseId,
    formScanIntervalSeconds,
    formFileStabilitySeconds,
    formMaxFileSizeMb,
    formMaxRows,
    formCustomRootPath,
    loadSources,
    showError,
    t,
  ]);

  const handlePickCustomRoot = useCallback(async () => {
    setError(null);
    const res = await api.erpSyncPickFolder?.();
    if (!res) return;
    if (!res.ok) {
      showError(res);
      return;
    }
    if (!res.data.canceled && res.data.path) {
      setFormCustomRootPath(res.data.path);
    }
  }, [api, showError]);

  const handleScanNow = useCallback(async () => {
    if (!selectedSourceCode) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.erpSyncScanNow?.(selectedSourceCode);
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setLastScanResult(res.data);
      setNotice(
        t("inventoryAudit.erpSync.scanSummary", {
          discovered: res.data.filesDiscovered,
          processed: res.data.filesProcessed,
          skipped: res.data.filesSkippedUnstable,
        }),
      );
      await loadStatus(selectedSourceCode);
      if (tab === "files") await loadFiles();
      if (tab === "orders") bumpOrdersRefresh();
    } finally {
      setBusy(false);
    }
  }, [api, selectedSourceCode, loadStatus, loadFiles, bumpOrdersRefresh, tab, showError, t]);

  const handleToggleAutoScan = useCallback(async () => {
    if (!selectedSourceCode || !status) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = status.isAutoScanEnabled
        ? await api.erpSyncStop?.(selectedSourceCode)
        : await api.erpSyncStart?.(selectedSourceCode);
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setStatus(res.data);
      if (!status.isAutoScanEnabled) {
        const latest = res.data.lastScanResult;
        if (latest) {
          setLastScanResult(latest);
          setNotice(
            t("inventoryAudit.erpSync.autoScanStartedSummary", {
              discovered: latest.filesDiscovered,
              processed: latest.filesProcessed,
              skipped: latest.filesSkippedUnstable,
            }),
          );
        } else {
          setNotice(t("inventoryAudit.erpSync.autoScanStarted"));
        }
        if (tab === "files") await loadFiles();
        if (tab === "orders") bumpOrdersRefresh();
      } else {
        setNotice(t("inventoryAudit.erpSync.autoScanStopped"));
      }
    } finally {
      setBusy(false);
    }
  }, [api, selectedSourceCode, status, showError, t, tab, loadFiles, bumpOrdersRefresh]);

  const handleOpenFolder = useCallback(
    async (direction: "inbound" | "outbound", subdir: string) => {
      if (!selectedSourceCode) return;
      const res = await api.erpSyncFolderOpen?.(selectedSourceCode, direction, subdir);
      if (res && !res.ok) showError(res);
    },
    [api, selectedSourceCode, showError],
  );

  const loadFileDetail = useCallback(
    async (id: number) => {
      const res = await api.erpSyncFileGet?.(id);
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setFileDetail(res.data);
    },
    [api, showError],
  );

  const handleOpenResultFile = useCallback(
    async (id: number) => {
      const res = await api.erpSyncResultFileOpen?.(id);
      if (res && !res.ok) showError(res);
    },
    [api, showError],
  );

  const handleForceImportDuplicate = useCallback(async () => {
    if (!fileDetail || fileDetail.file.status !== "duplicate") return;
    const reason = window.prompt(t("inventoryAudit.erpSync.duplicateForceReasonPrompt"), "") ?? "";
    if (
      !window.confirm(
        t("inventoryAudit.erpSync.duplicateForceConfirm", {
          fileName: fileDetail.file.original_filename,
        }),
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.erpSyncFileForceImport?.({
        ingestFileId: fileDetail.file.id,
        actor: actor.trim() || "operator",
        reason: reason.trim() || null,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("inventoryAudit.erpSync.duplicateForceSuccess"));
      await loadFiles();
      await loadFileDetail(fileDetail.file.id);
      if (tab === "orders") bumpOrdersRefresh();
    } finally {
      setBusy(false);
    }
  }, [actor, api, fileDetail, loadFiles, loadFileDetail, bumpOrdersRefresh, showError, t, tab]);

  const handleDismissDuplicate = useCallback(async () => {
    if (!fileDetail || fileDetail.file.status !== "duplicate") return;
    if (!window.confirm(t("inventoryAudit.erpSync.duplicateDismissConfirm"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.erpSyncFileDismissDuplicate?.({
        ingestFileId: fileDetail.file.id,
        actor: actor.trim() || "operator",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("inventoryAudit.erpSync.duplicateDismissSuccess"));
      await loadFiles();
      setFileDetail(null);
    } finally {
      setBusy(false);
    }
  }, [actor, api, fileDetail, loadFiles, showError, t]);

  const formatScanTime = useCallback(
    (iso: string | null) => (iso ? formatDateTime(iso, language) || iso : t("inventoryAudit.erpSync.never")),
    [language, t],
  );

  const lastScanSummary = lastScanResult ?? status?.lastScanResult ?? null;

  return (
    <div className="erp-sync-page">
      <header className="erp-sync-header">
        <div className="erp-sync-header__top">
          <label className="erp-sync-header__source">
            <span className="erp-sync-header__label">{t("inventoryAudit.erpSync.selectSource")}</span>
            <select
              value={selectedSourceCode ?? ""}
              onChange={(e) => setSelectedSourceCode(e.target.value || null)}
            >
              <option value="">{t("inventoryAudit.erpSync.noSourceSelected")}</option>
              {sources.map((s) => (
                <option key={s.id} value={s.source_code}>
                  {s.source_name} ({s.source_code})
                </option>
              ))}
            </select>
          </label>
          <div className="erp-sync-header__actions">
            <button type="button" className="erp-sync-btn erp-sync-btn--ghost" onClick={openConfigForm} disabled={busy}>
              {selectedSource
                ? t("inventoryAudit.erpSync.editConfig")
                : t("inventoryAudit.erpSync.createSource")}
            </button>
            {selectedSourceCode ? (
              <>
                <button
                  type="button"
                  className="erp-sync-btn erp-sync-btn--primary"
                  onClick={() => void handleScanNow()}
                  disabled={busy}
                >
                  {busy ? t("inventoryAudit.erpSync.scanning") : t("inventoryAudit.erpSync.scanNow")}
                </button>
                <button
                  type="button"
                  className={`erp-sync-btn ${status?.isAutoScanEnabled ? "erp-sync-btn--danger" : "erp-sync-btn--secondary"}`}
                  onClick={() => void handleToggleAutoScan()}
                  disabled={busy || !status}
                >
                  {status?.isAutoScanEnabled
                    ? t("inventoryAudit.erpSync.stopAutoScan")
                    : t("inventoryAudit.erpSync.startAutoScan")}
                </button>
              </>
            ) : null}
          </div>
        </div>
        {status ? (
          <div className="erp-sync-header__status">
            <span className={`erp-sync-pill ${status.isAutoScanEnabled ? "erp-sync-pill--on" : "erp-sync-pill--off"}`}>
              {t("inventoryAudit.erpSync.autoScanStatus")}:{" "}
              {status.isAutoScanEnabled
                ? t("inventoryAudit.erpSync.autoScanOn")
                : t("inventoryAudit.erpSync.autoScanOff")}
              {status.isAutoScanEnabled
                ? ` · ${t("inventoryAudit.erpSync.scanIntervalSeconds", { seconds: status.scanIntervalSeconds })}`
                : null}
            </span>
            <span className={`erp-sync-pill ${status.isScanning ? "erp-sync-pill--active" : ""}`}>
              {t("inventoryAudit.erpSync.isScanning")}:{" "}
              {status.isScanning ? t("inventoryAudit.erpSync.yes") : t("inventoryAudit.erpSync.no")}
            </span>
            <span className="erp-sync-pill">
              {t("inventoryAudit.erpSync.lastScanAt")}: {formatScanTime(status.lastScanAt)}
            </span>
            {lastScanSummary ? (
              <span className="erp-sync-pill erp-sync-pill--summary">
                {t("inventoryAudit.erpSync.scanSummary", {
                  discovered: lastScanSummary.filesDiscovered,
                  processed: lastScanSummary.filesProcessed,
                  skipped: lastScanSummary.filesSkippedUnstable,
                })}
              </span>
            ) : null}
          </div>
        ) : null}
      </header>

      <FeedbackStack error={error} notice={notice} />

      {showConfigForm ? (
        <div className="erp-sync-config-form">
          <label>
            {t("inventoryAudit.erpSync.sourceCodeLabel")}
            <input
              value={formSourceCode}
              onChange={(e) => setFormSourceCode(e.target.value)}
              disabled={!!selectedSource}
            />
          </label>
          <label>
            {t("inventoryAudit.erpSync.sourceNameLabel")}
            <input value={formSourceName} onChange={(e) => setFormSourceName(e.target.value)} />
          </label>
          <label>
            {t("inventoryAudit.erpSync.delimiterLabel")}
            <select value={formDelimiter} onChange={(e) => setFormDelimiter(e.target.value === ";" ? ";" : ",")}>
              <option value=",">,</option>
              <option value=";">;</option>
            </select>
          </label>
          <label>
            {t("inventoryAudit.erpSync.defaultWarehouseLabel")}
            <select
              value={formDefaultWarehouseId}
              onChange={(e) => setFormDefaultWarehouseId(e.target.value ? Number(e.target.value) : "")}
            >
              <option value="">{t("inventoryAudit.erpSync.noDefaultWarehouse")}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} - {w.name}
                </option>
              ))}
            </select>
          </label>
          <label className="erp-sync-config-form__path">
            {t("inventoryAudit.erpSync.customRootPathLabel")}
            <input
              value={formCustomRootPath}
              onChange={(e) => setFormCustomRootPath(e.target.value)}
              placeholder={t("inventoryAudit.erpSync.customRootPathPlaceholder")}
            />
            <span className="erp-sync-config-form__path-actions">
              <button type="button" onClick={() => void handlePickCustomRoot()} disabled={busy}>
                {t("inventoryAudit.erpSync.browseFolder")}
              </button>
              <button
                type="button"
                onClick={() => setFormCustomRootPath("")}
                disabled={busy || formCustomRootPath === ""}
              >
                {t("inventoryAudit.erpSync.useDefaultPath")}
              </button>
            </span>
            <span className="muted">{t("inventoryAudit.erpSync.customRootPathHint")}</span>
          </label>
          <label>
            {t("inventoryAudit.erpSync.scanIntervalLabel")}
            <input
              type="number"
              min={1}
              value={formScanIntervalSeconds}
              onChange={(e) => setFormScanIntervalSeconds(e.target.value)}
            />
          </label>
          <label>
            {t("inventoryAudit.erpSync.fileStabilityLabel")}
            <input
              type="number"
              min={0}
              value={formFileStabilitySeconds}
              onChange={(e) => setFormFileStabilitySeconds(e.target.value)}
            />
          </label>
          <label>
            {t("inventoryAudit.erpSync.maxFileSizeLabel")}
            <input
              type="number"
              min={1}
              value={formMaxFileSizeMb}
              onChange={(e) => setFormMaxFileSizeMb(e.target.value)}
            />
          </label>
          <label>
            {t("inventoryAudit.erpSync.maxRowsLabel")}
            <input type="number" min={1} value={formMaxRows} onChange={(e) => setFormMaxRows(e.target.value)} />
          </label>
          <div className="erp-sync-config-form__actions">
            <button type="button" onClick={() => void handleConfigureSubmit()} disabled={busy}>
              {t("inventoryAudit.erpSync.saveConfig")}
            </button>
            <button type="button" onClick={() => setShowConfigForm(false)} disabled={busy}>
              {t("inventoryAudit.erpSync.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {!selectedSourceCode ? (
        <p className="erp-sync-msg">{t("inventoryAudit.erpSync.noSources")}</p>
      ) : (
        <div className="erp-sync-main">
          <nav className="erp-sync-tabs">
            <button
              type="button"
              className={tab === "overview" ? "is-active" : ""}
              onClick={() => setTab("overview")}
            >
              {t("inventoryAudit.erpSync.tabOverview")}
            </button>
            <button type="button" className={tab === "files" ? "is-active" : ""} onClick={() => setTab("files")}>
              {t("inventoryAudit.erpSync.tabFiles")}
            </button>
            <button type="button" className={tab === "orders" ? "is-active" : ""} onClick={() => setTab("orders")}>
              {t("inventoryAudit.erpSync.tabOrders")}
            </button>
          </nav>

          <div className="erp-sync-main__body">
          {tab === "overview" && status ? (
            <div className="erp-sync-overview-grid">
              <section className="erp-sync-panel erp-sync-panel--paths">
                <h3>{t("inventoryAudit.erpSync.overviewPathsTitle")}</h3>
                <dl className="erp-sync-kv">
                  <div>
                    <dt>{t("inventoryAudit.erpSync.adapterCode")}</dt>
                    <dd>{selectedSource?.adapter_code ?? "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("inventoryAudit.erpSync.rootPathLabel")}</dt>
                    <dd>
                      <code className="erp-sync-path">{status.dirs.root}</code>
                      <span className="erp-sync-path-tag">
                        {status.config.customRootPath
                          ? t("inventoryAudit.erpSync.customPathActive")
                          : t("inventoryAudit.erpSync.defaultPathActive")}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>{t("inventoryAudit.erpSync.readyPathLabel")}</dt>
                    <dd>
                      <code className="erp-sync-path">{status.dirs.inbound.ready}</code>
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="erp-sync-panel erp-sync-panel--settings">
                <h3>{t("inventoryAudit.erpSync.overviewSettingsTitle")}</h3>
                <div className="erp-sync-stat-grid">
                  <div className="erp-sync-stat">
                    <span className="erp-sync-stat__label">{t("inventoryAudit.erpSync.scanIntervalLabel")}</span>
                    <strong className="erp-sync-stat__value">
                      {t("inventoryAudit.erpSync.scanIntervalSeconds", { seconds: status.scanIntervalSeconds })}
                    </strong>
                  </div>
                  <div className="erp-sync-stat">
                    <span className="erp-sync-stat__label">{t("inventoryAudit.erpSync.fileStabilityLabel")}</span>
                    <strong className="erp-sync-stat__value">
                      {t("inventoryAudit.erpSync.fileStabilitySeconds", { seconds: status.config.fileStabilitySeconds })}
                    </strong>
                  </div>
                  <div className="erp-sync-stat">
                    <span className="erp-sync-stat__label">{t("inventoryAudit.erpSync.maxFileSizeLabel")}</span>
                    <strong className="erp-sync-stat__value">{status.config.maxFileSizeMb} MB</strong>
                  </div>
                  <div className="erp-sync-stat">
                    <span className="erp-sync-stat__label">{t("inventoryAudit.erpSync.maxRowsLabel")}</span>
                    <strong className="erp-sync-stat__value">{status.config.maxRows.toLocaleString()}</strong>
                  </div>
                </div>
              </section>

              <section className="erp-sync-panel erp-sync-panel--scan">
                <h3>{t("inventoryAudit.erpSync.overviewLastScanTitle")}</h3>
                {lastScanSummary ? (
                  <div className="erp-sync-scan-result">
                    <p className="erp-sync-scan-result__summary">
                      {t("inventoryAudit.erpSync.scanSummary", {
                        discovered: lastScanSummary.filesDiscovered,
                        processed: lastScanSummary.filesProcessed,
                        skipped: lastScanSummary.filesSkippedUnstable,
                      })}
                    </p>
                    <p className="erp-sync-scan-result__time muted">
                      {formatScanTime(lastScanSummary.completedAt)}
                    </p>
                  </div>
                ) : (
                  <p className="muted">{t("inventoryAudit.erpSync.noScanYet")}</p>
                )}
              </section>

              <section className="erp-sync-panel erp-sync-panel--folders">
                <h3>{t("inventoryAudit.erpSync.overviewFoldersTitle")}</h3>
                <div className="erp-sync-folder-columns">
                  <div>
                    <h4>{t("inventoryAudit.erpSync.inboundFolders")}</h4>
                    <div className="erp-sync-folder-grid">
                      {INBOUND_SUBDIRS.map((subdir) => (
                        <button
                          key={subdir}
                          type="button"
                          className="erp-sync-folder-btn"
                          onClick={() => void handleOpenFolder("inbound", subdir)}
                        >
                          <span className="erp-sync-folder-btn__name">
                            {t(`inventoryAudit.erpSync.folder.${subdir}`)}
                          </span>
                          <span className="erp-sync-folder-btn__action">{t("inventoryAudit.erpSync.openFolder")}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <h4>{t("inventoryAudit.erpSync.outboundFolders")}</h4>
                    <div className="erp-sync-folder-grid">
                      {OUTBOUND_SUBDIRS.map((subdir) => (
                        <button
                          key={subdir}
                          type="button"
                          className="erp-sync-folder-btn"
                          onClick={() => void handleOpenFolder("outbound", subdir)}
                        >
                          <span className="erp-sync-folder-btn__name">
                            {t(`inventoryAudit.erpSync.folder.${subdir}`)}
                          </span>
                          <span className="erp-sync-folder-btn__action">{t("inventoryAudit.erpSync.openFolder")}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            </div>
          ) : null}

          {tab === "files" ? (
            <div className="erp-sync-split">
              <section className="erp-sync-panel erp-sync-panel--list">
                <div className="erp-sync-panel__head">
                  <h3>{t("inventoryAudit.erpSync.tabFiles")}</h3>
                </div>
                <div className="erp-sync-filters">
                  <label>
                    {t("inventoryAudit.erpSync.filterStatus")}
                    <select value={filesStatusFilter} onChange={(e) => setFilesStatusFilter(e.target.value)}>
                      <option value="">{t("inventoryAudit.erpSync.allStatuses")}</option>
                      {["discovered", "processing", "processed", "failed", "duplicate", "conflict"].map((s) => (
                        <option key={s} value={s}>
                          {translateCode(t, "inventoryAudit.erpSync.fileStatusValues", s)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="erp-sync-table-wrap">
                  <table className="erp-sync-table erp-sync-table--interactive">
                    <thead>
                      <tr>
                        <th>{t("inventoryAudit.erpSync.fileName")}</th>
                        <th>{t("inventoryAudit.erpSync.fileStatus")}</th>
                        <th>{t("inventoryAudit.erpSync.discoveredAt")}</th>
                        <th>{t("inventoryAudit.erpSync.rowCount")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(files?.rows ?? []).map((f) => (
                        <tr
                          key={f.id}
                          className={fileDetail?.file.id === f.id ? "is-selected" : ""}
                          onClick={() => void loadFileDetail(f.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              void loadFileDetail(f.id);
                            }
                          }}
                          tabIndex={0}
                          role="button"
                        >
                          <td>{f.original_filename}</td>
                          <td>{translateCode(t, "inventoryAudit.erpSync.fileStatusValues", f.status)}</td>
                          <td>{formatScanTime(f.discovered_at)}</td>
                          <td>{f.row_count ?? "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!files || files.rows.length === 0 ? (
                  <p className="erp-sync-msg">{t("inventoryAudit.erpSync.noFiles")}</p>
                ) : null}
                {files ? (
                  <div className="erp-sync-pager">
                    <button type="button" disabled={filesPage <= 1} onClick={() => setFilesPage((p) => p - 1)}>
                      {t("inventoryAudit.erpSync.back")}
                    </button>
                    <span>
                      {filesPage} / {files.pageCount}
                    </span>
                    <button
                      type="button"
                      disabled={filesPage >= files.pageCount}
                      onClick={() => setFilesPage((p) => p + 1)}
                    >
                      {t("inventoryAudit.erpSync.next")}
                    </button>
                  </div>
                ) : null}
              </section>
              {fileDetail ? (
                <section className="erp-sync-panel erp-sync-panel--detail">
                  <h3>{t("inventoryAudit.erpSync.fileDetailTitle")}</h3>
                  <dl className="erp-sync-overview__facts">
                    <dt>{t("inventoryAudit.erpSync.fileName")}</dt>
                    <dd>{fileDetail.file.original_filename}</dd>
                    <dt>{t("inventoryAudit.erpSync.fileStatus")}</dt>
                    <dd>{translateCode(t, "inventoryAudit.erpSync.fileStatusValues", fileDetail.file.status)}</dd>
                    <dt>{t("inventoryAudit.erpSync.rowCount")}</dt>
                    <dd>{fileDetail.file.row_count ?? "-"}</dd>
                    <dt>{t("inventoryAudit.erpSync.errorSummary")}</dt>
                    <dd>{fileDetail.file.error_summary ?? "-"}</dd>
                  </dl>
                  {fileDetail.file.result_rel_path ? (
                    <button type="button" onClick={() => void handleOpenResultFile(fileDetail.file.id)}>
                      {t("inventoryAudit.erpSync.openResultFile")}
                    </button>
                  ) : null}
                  {fileDetail.file.status === "duplicate" ? (
                    <div className="erp-sync-duplicate-actions">
                      <p className="erp-sync-msg">{t("inventoryAudit.erpSync.duplicateReviewHint")}</p>
                      <button type="button" disabled={busy} onClick={() => void handleForceImportDuplicate()}>
                        {t("inventoryAudit.erpSync.duplicateForceImport")}
                      </button>
                      <button type="button" disabled={busy} onClick={() => void handleDismissDuplicate()}>
                        {t("inventoryAudit.erpSync.duplicateDismiss")}
                      </button>
                    </div>
                  ) : null}
                  <h4>{t("inventoryAudit.erpSync.fileEvents")}</h4>
                  <ul className="erp-sync-events">
                    {fileDetail.events.map((ev) => (
                      <li key={ev.id}>
                        <strong>{ev.event_type}</strong> [{ev.severity}] {ev.message ?? ""}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                <section className="erp-sync-panel erp-sync-panel--detail erp-sync-order-detail--empty">
                  <p className="muted">{t("inventoryAudit.erpSync.selectFileHint")}</p>
                </section>
              )}
            </div>
          ) : null}

          {tab === "orders" && selectedSource ? (
            <ErpSyncStagingOrdersPanel
              client={api}
              sourceId={selectedSource.id}
              refreshSignal={ordersRefreshSignal}
              autoRefresh={Boolean(status?.isAutoScanEnabled || status?.isScanning)}
              {...(onPromoted ? { onPromoted } : {})}
            />
          ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
