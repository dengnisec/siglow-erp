import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  InventoryAuditEventDetail,
  InventoryAuditEventRow,
  InventoryAuditFilter,
  InventoryAuditFilterOptions,
  InventoryAuditIntegrity,
  InventoryAuditTimelineResult,
  InventoryAuditTransactionDetail,
  InventoryAuditTransactionRow,
  IntegrationTraceabilityStatus,
  KeysetCursor,
  PageResult,
} from "../services/inventoryAudit/inventoryAuditTypes.js";
import type {
  AuditAnomaly,
  AuditAnomalyPage,
  AuditAnomalySeverity,
  AuditAnomalyStatus,
  AuditScanRun,
} from "../services/inventoryAudit/inventoryAuditAnomalyTypes.js";
import type {
  CorrectionMode,
  CorrectionPreviewResult,
  CorrectionResult,
} from "../services/inventory/inventoryTypes.js";
import type {
  ExternalEntityLink,
  ExternalLinkSyncStatus,
  IntegrationEvent,
  IntegrationJob,
  IntegrationJobStatus,
  IntegrationSource,
  IntegrationWriteback,
  IntegrationWritebackStatus,
} from "../services/integration/integrationTypes.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";
import { DetailDialog } from "./DetailDialog.js";
import { OperationProgressBar } from "./OperationProgressBar.js";

interface InventoryAuditPageProps {
  client?: WarehouseMapClient;
  initialFilter?: InventoryAuditFilter;
}

type TabKey = "transactions" | "events" | "anomalies" | "jobs" | "links" | "writebacks";

const ANOMALY_SEVERITIES: AuditAnomalySeverity[] = ["info", "warning", "error", "critical"];
const ANOMALY_STATUSES: AuditAnomalyStatus[] = ["open", "acknowledged", "resolved", "ignored"];
const ANOMALY_TYPES: string[] = [
  "quantity_equation_broken",
  "revision_not_advanced",
  "revision_regression",
  "revision_duplicate",
  "revision_gap_unexpected",
  "timeline_gap",
  "current_stock_mismatch",
  "unknown_origin",
  "duplicate_transaction_no",
  "transfer_unbalanced",
  "transfer_pair_missing",
  "transfer_quantity_mismatch",
  "transfer_product_mismatch",
  "transfer_batch_mismatch",
  "transfer_same_location",
  "transfer_source_mismatch",
  "source_missing",
  "source_line_missing",
  "source_ref_missing",
  "source_entity_not_found",
  "operator_missing",
  "operator_missing_for_correction",
  "device_missing",
  "batch_normalization_conflict",
  "inventory_without_transaction",
  "transaction_without_inventory_relation",
  "integration_link_conflict",
  "integration_link_failed",
  "external_link_missing",
  "duplicate_external_entity",
  "duplicate_external_line",
  "revision_conflict",
  "stale_external_revision",
  "payload_hash_conflict",
  "integration_job_stuck",
  "integration_job_failed",
  "external_cancel_after_picking",
  "external_cancel_after_shipment",
  "external_update_after_shipment",
  "shipment_not_written_back",
  "writeback_failed",
  "writeback_stuck",
  "duplicate_writeback",
  "external_line_mapping_missing",
  "wms_order_without_external_source",
  "external_order_without_wms_order",
  "ordered_vs_shipped_mismatch",
  "aging_source_missing",
  "aging_layer_quantity_mismatch",
  "aging_layer_negative_quantity",
  "aging_layer_exceeds_on_hand",
  "aging_expiry_before_receipt",
  "aging_unknown_receipt_date",
  "aging_outbound_layer_missing",
  "aging_rebuild_conflict",
  "aging_cost_missing",
  "putaway_legacy_bypass_attempt",
  "picking_legacy_bypass_attempt",
  "legacy_picking_bypass_attempt",
  "legacy_batch_picking_bypass_attempt",
  "legacy_reallocation_bypass_attempt",
  "legacy_shipment_bypass_attempt",
  "replenishment_legacy_bypass_attempt",
  "warehouse_map_legacy_bypass_attempt",
  "legacy_routing_bypass_attempt",
  "cycle_count_legacy_bypass_attempt",
];
const JOB_STATUSES: IntegrationJobStatus[] = [
  "queued",
  "running",
  "completed",
  "completed_with_errors",
  "failed",
  "cancelled",
];
const LINK_SYNC_STATUSES: ExternalLinkSyncStatus[] = [
  "created",
  "updated",
  "unchanged",
  "ignored",
  "conflict",
  "failed",
  "cancelled",
];
const WRITEBACK_STATUSES: IntegrationWritebackStatus[] = [
  "pending",
  "sending",
  "success",
  "failed",
  "retrying",
  "dead_letter",
  "cancelled",
];

const INTEGRITY_LABEL_KEY: Record<InventoryAuditIntegrity, string> = {
  complete: "complete",
  partial: "partial",
  unknown_origin: "unknownOrigin",
  broken: "broken",
};

const INTEGRATION_STATUS_LABEL_KEY: Record<IntegrationTraceabilityStatus, string> = {
  not_applicable: "notApplicable",
  complete: "complete",
  partial: "partial",
  conflict: "conflict",
  failed: "failed",
};

interface AnomalyFilterState {
  severity: AuditAnomalySeverity | "";
  anomalyType: string;
  status: AuditAnomalyStatus | "";
}

interface JobFilterState {
  sourceId: number | "";
  status: IntegrationJobStatus | "";
}

interface LinkFilterState {
  sourceId: number | "";
  syncStatus: ExternalLinkSyncStatus | "";
  search: string;
}

interface WritebackFilterState {
  sourceId: number | "";
  status: IntegrationWritebackStatus | "";
}

export function InventoryAuditPage({
  client,
  initialFilter,
}: InventoryAuditPageProps) {
  const { t, language } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const [tab, setTab] = useState<TabKey>("transactions");
  const [filter, setFilter] = useState<InventoryAuditFilter>(initialFilter ?? {});
  const [page, setPage] = useState(1);
  const [transactions, setTransactions] =
    useState<PageResult<InventoryAuditTransactionRow> | null>(null);
  const [txnCursor, setTxnCursor] = useState<KeysetCursor | null>(null);
  const [txnCursorStack, setTxnCursorStack] = useState<Array<KeysetCursor | null>>([]);
  const [events, setEvents] =
    useState<PageResult<InventoryAuditEventRow> | null>(null);
  const [options, setOptions] = useState<InventoryAuditFilterOptions | null>(null);
  const [sources, setSources] = useState<IntegrationSource[]>([]);
  const [transactionDetail, setTransactionDetail] =
    useState<InventoryAuditTransactionDetail | null>(null);
  const [eventDetail, setEventDetail] = useState<InventoryAuditEventDetail | null>(
    null,
  );
  const [timeline, setTimeline] = useState<InventoryAuditTimelineResult | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // ------------------------------------------------------------- anomalies
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilterState>({
    severity: "",
    anomalyType: "",
    status: "",
  });
  const [anomalyCursor, setAnomalyCursor] = useState<KeysetCursor | null>(null);
  const [anomalyCursorStack, setAnomalyCursorStack] = useState<Array<KeysetCursor | null>>([]);
  const [anomalyPage, setAnomalyPage] = useState<AuditAnomalyPage | null>(null);
  const [anomalyDetail, setAnomalyDetail] = useState<AuditAnomaly | null>(null);
  const [scanRuns, setScanRuns] = useState<AuditScanRun[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ scanned: number; anomalies: number } | null>(
    null,
  );

  // ------------------------------------------------------------------ jobs
  const [jobFilter, setJobFilter] = useState<JobFilterState>({ sourceId: "", status: "" });
  const [jobs, setJobs] = useState<IntegrationJob[]>([]);
  const [jobDetail, setJobDetail] = useState<IntegrationJob | null>(null);
  const [jobEvents, setJobEvents] = useState<IntegrationEvent[]>([]);

  // ----------------------------------------------------------------- links
  const [linkFilter, setLinkFilter] = useState<LinkFilterState>({
    sourceId: "",
    syncStatus: "",
    search: "",
  });
  const [links, setLinks] = useState<ExternalEntityLink[]>([]);
  const [linkDetail, setLinkDetail] = useState<ExternalEntityLink | null>(null);

  // ------------------------------------------------------------ writebacks
  const [writebackFilter, setWritebackFilter] = useState<WritebackFilterState>({
    sourceId: "",
    status: "",
  });
  const [writebacks, setWritebacks] = useState<IntegrationWriteback[]>([]);
  const [writebackDetail, setWritebackDetail] = useState<IntegrationWriteback | null>(null);

  // -------------------------------------------------------------- correction
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionMode, setCorrectionMode] = useState<CorrectionMode>("reverse");
  const [correctionDelta, setCorrectionDelta] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionRemark, setCorrectionRemark] = useState("");
  const [correctionPreview, setCorrectionPreview] = useState<CorrectionPreviewResult | null>(
    null,
  );
  const [correctionResult, setCorrectionResult] = useState<CorrectionResult | null>(null);
  const [correctionBusy, setCorrectionBusy] = useState(false);

  useEffect(() => {
    setFilter(initialFilter ?? {});
    setPage(1);
    setTxnCursor(null);
    setTxnCursorStack([]);
  }, [initialFilter]);

  useEffect(() => {
    void api.inventoryAuditFilterOptions?.().then((result) => {
      if (result.ok) setOptions(result.data);
    });
  }, [api]);

  useEffect(() => {
    void api.integrationSourcesList?.().then((result) => {
      if (result?.ok) setSources(result.data);
    });
  }, [api]);

  // Reset every detail/side-panel when switching tabs so stale state from another tab
  // doesn't linger in the UI.
  useEffect(() => {
    setTransactionDetail(null);
    setEventDetail(null);
    setTimeline(null);
    setAnomalyDetail(null);
    setJobDetail(null);
    setJobEvents([]);
    setLinkDetail(null);
    setWritebackDetail(null);
    setCorrectionOpen(false);
    setError(null);
  }, [tab]);

  const productRef = useCallback(
    (id: number | null) =>
      id == null ? "—" : options?.products.find((p) => p.id === id)?.reference ?? `#${id}`,
    [options],
  );
  const locationCode = useCallback(
    (id: number | null) =>
      id == null ? "—" : options?.locations.find((l) => l.id === id)?.location_code ?? `#${id}`,
    [options],
  );
  const warehouseCode = useCallback(
    (id: number | null) =>
      id == null ? "—" : options?.warehouses.find((w) => w.id === id)?.code ?? `#${id}`,
    [options],
  );
  const sourceName = useCallback(
    (id: number | null | undefined) =>
      id == null ? "—" : sources.find((s) => s.id === id)?.source_name ?? `#${id}`,
    [sources],
  );

  const anomalyTypeLabel = useCallback(
    (type: string) => translateCode(t, "inventoryAudit.anomaly.typeValues", type) || type,
    [t],
  );

  const displayDateTime = useCallback(
    (value: string | null | undefined) => {
      if (value == null || value === "") return "—";
      return formatDateTime(value, language) || value;
    },
    [language],
  );

  const transactionTypeLabel = useCallback(
    (type: string | null | undefined) => {
      if (type == null || type === "") return "—";
      const asTxn = translateCode(t, "inventoryAudit.transactionTypeValues", type);
      if (asTxn !== type) return asTxn;
      return translateCode(t, "inventoryAudit.sourceTypeValues", type);
    },
    [t],
  );

  // ------------------------------------------------------- transactions/events

  useEffect(() => {
    setTxnCursor(null);
    setTxnCursorStack([]);
  }, [filter]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === "transactions") {
        const result = await api.inventoryAuditTransactionsPage?.({
          filter: { ...filter, allTime: filter.allTime ?? true },
          pageSize: 100,
          paginationMode: "keyset",
          cursor: txnCursor,
          direction: "next",
        });
        if (!result) throw new Error("inventory audit API unavailable");
        if (!result.ok) setError(userFacingError(result));
        else setTransactions(result.data);
      } else {
        const result = await api.inventoryAuditEventsPage?.({ filter, page });
        if (!result) throw new Error("inventory audit API unavailable");
        if (!result.ok) setError(userFacingError(result));
        else setEvents(result.data);
      }
    } catch {
      setError(t("inventoryAudit.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [api, filter, page, t, tab, txnCursor]);

  useEffect(() => {
    if (tab !== "transactions" && tab !== "events") return;
    void load();
  }, [tab, load]);

  const loadTransactionDetail = async (id: number) => {
    const result = await api.inventoryAuditTransactionDetail?.(id);
    if (!result?.ok || !result.data) return;
    setTransactionDetail(result.data);
    setEventDetail(null);
    setAnomalyDetail(null);
    const timelineResult = await api.inventoryAuditTimeline?.({
      productId: result.data.product_id,
      locationId: result.data.location_id,
      batchNo: result.data.batch_no,
    });
    setTimeline(timelineResult?.ok ? timelineResult.data : null);
  };

  const openTransaction = async (id: number) => {
    setCorrectionOpen(false);
    setCorrectionPreview(null);
    setCorrectionResult(null);
    setCorrectionReason("");
    setCorrectionRemark("");
    setCorrectionDelta("");
    setCorrectionMode("reverse");
    await loadTransactionDetail(id);
  };

  const openEvent = async (key: string) => {
    const result = await api.inventoryAuditEventDetail?.(key);
    if (!result?.ok || !result.data) return;
    setEventDetail(result.data);
    setTransactionDetail(null);
    setTimeline(null);
  };

  const exportCsv = async () => {
    setNotice(null);
    const result = await api.inventoryAuditExportTransactions?.({ filter });
    if (!result?.ok) {
      if (result) setError(userFacingError(result));
      return;
    }
    if (!result.data.cancelled) setNotice(t("inventoryAudit.exportComplete"));
  };

  // ------------------------------------------------------------- correction

  const loadCorrectionPreview = useCallback(
    async (transactionId: number) => {
      const result = await api.inventoryCorrectionPreview?.({
        originalTransactionId: transactionId,
      });
      if (!result) return;
      if (!result.ok) {
        setError(userFacingError(result));
        return;
      }
      setCorrectionPreview(result.data);
    },
    [api],
  );

  const openCorrection = () => {
    if (!transactionDetail) return;
    setCorrectionOpen(true);
    setCorrectionMode("reverse");
    setCorrectionDelta("");
    setCorrectionReason("");
    setCorrectionRemark("");
    setCorrectionPreview(null);
    setError(null);
    void loadCorrectionPreview(transactionDetail.id);
  };

  const submitCorrection = async () => {
    if (!transactionDetail) return;
    const reasonCode = correctionReason.trim();
    if (!reasonCode) {
      setError(t("inventoryAudit.correction.reasonRequired"));
      return;
    }
    let requestedDelta: number | undefined;
    if (correctionMode === "correction") {
      requestedDelta = Number(correctionDelta);
      if (!Number.isInteger(requestedDelta) || requestedDelta === 0) {
        setError(t("inventoryAudit.correction.deltaRequired"));
        return;
      }
    }
    if (!window.confirm(t("inventoryAudit.correction.confirm"))) return;

    setCorrectionBusy(true);
    setError(null);
    try {
      const result = await api.inventoryCorrectionCreate?.({
        originalTransactionId: transactionDetail.id,
        mode: correctionMode,
        ...(requestedDelta !== undefined ? { requestedDelta } : {}),
        reasonCode,
        remark: correctionRemark.trim() === "" ? null : correctionRemark.trim(),
      });
      if (!result) throw new Error("inventory correction API unavailable");
      if (!result.ok) {
        setError(userFacingError(result));
        return;
      }
      setCorrectionResult(result.data);
      setCorrectionOpen(false);
      setNotice(t("inventoryAudit.correction.created"));
      await loadTransactionDetail(transactionDetail.id);
    } catch {
      setError(t("inventoryAudit.correction.failed"));
    } finally {
      setCorrectionBusy(false);
    }
  };

  // -------------------------------------------------------------- anomalies

  const setAnomalyFilterField = (patch: Partial<AnomalyFilterState>) => {
    setAnomalyFilter((current) => ({ ...current, ...patch }));
    setAnomalyCursor(null);
    setAnomalyCursorStack([]);
  };

  const loadAnomalies = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.auditAnomalyList?.({
        filter: {
          ...(anomalyFilter.severity ? { severity: anomalyFilter.severity } : {}),
          ...(anomalyFilter.anomalyType ? { anomalyType: anomalyFilter.anomalyType } : {}),
          ...(anomalyFilter.status ? { status: anomalyFilter.status } : {}),
        },
        cursor: anomalyCursor,
      });
      if (!result) throw new Error("audit anomaly API unavailable");
      if (!result.ok) {
        setError(userFacingError(result));
      } else {
        setAnomalyPage(result.data);
      }
    } catch {
      setError(t("inventoryAudit.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [api, anomalyFilter, anomalyCursor, t]);

  useEffect(() => {
    if (tab !== "anomalies") return;
    void loadAnomalies();
  }, [tab, loadAnomalies]);

  const refreshScanRuns = useCallback(async () => {
    const result = await api.auditAnomalyScanList?.(10);
    if (result?.ok) setScanRuns(result.data);
  }, [api]);

  useEffect(() => {
    if (tab !== "anomalies") return;
    void refreshScanRuns();
  }, [tab, refreshScanRuns]);

  useEffect(() => {
    if (!api.onAuditAnomalyScanProgress) return;
    return api.onAuditAnomalyScanProgress((payload) => {
      setScanProgress({ scanned: payload.scanned, anomalies: payload.anomalies });
    });
  }, [api]);

  const startScan = async (scanType: "incremental" | "full") => {
    setScanning(true);
    setError(null);
    setNotice(null);
    setScanProgress({ scanned: 0, anomalies: 0 });
    try {
      const result = await api.auditAnomalyScanStart?.({ scanType });
      if (!result) throw new Error("audit anomaly scan API unavailable");
      if (!result.ok) {
        setError(userFacingError(result));
        return;
      }
      setNotice(t("inventoryAudit.scan.completedNotice", { count: result.data.anomaly_count }));
      setAnomalyCursor(null);
      setAnomalyCursorStack([]);
      await refreshScanRuns();
      await loadAnomalies();
    } catch {
      setError(t("inventoryAudit.loadFailed"));
    } finally {
      setScanning(false);
      setScanProgress(null);
    }
  };

  const cancelScan = async () => {
    const running = scanRuns.find((run) => run.status === "running" || run.status === "queued");
    if (!running) return;
    const result = await api.auditAnomalyScanCancel?.(running.id);
    if (result?.ok) await refreshScanRuns();
  };

  const goNextAnomalyPage = () => {
    if (!anomalyPage?.hasMore || !anomalyPage.nextCursor) return;
    setAnomalyCursorStack((stack) => [...stack, anomalyCursor]);
    setAnomalyCursor(anomalyPage.nextCursor);
  };

  const goBackAnomalyPage = () => {
    setAnomalyCursorStack((stack) => {
      if (stack.length === 0) return stack;
      const copy = [...stack];
      const previous = copy.pop() ?? null;
      setAnomalyCursor(previous);
      return copy;
    });
  };

  const openAnomaly = async (id: number) => {
    const result = await api.auditAnomalyGet?.(id);
    if (result?.ok) setAnomalyDetail(result.data);
  };

  // --------------------------------------------------------------------- jobs

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.integrationJobsList?.({
        ...(jobFilter.sourceId !== "" ? { sourceId: jobFilter.sourceId } : {}),
        ...(jobFilter.status ? { status: jobFilter.status } : {}),
      });
      if (!result) throw new Error("integration API unavailable");
      if (!result.ok) {
        setError(userFacingError(result));
      } else {
        setJobs(result.data);
      }
    } catch {
      setError(t("inventoryAudit.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [api, jobFilter, t]);

  useEffect(() => {
    if (tab !== "jobs") return;
    void loadJobs();
  }, [tab, loadJobs]);

  const openJob = async (id: number) => {
    const result = await api.integrationJobGet?.(id);
    if (!result?.ok || !result.data) return;
    setJobDetail(result.data);
    const eventsResult = await api.integrationJobEvents?.(id);
    setJobEvents(eventsResult?.ok ? eventsResult.data : []);
  };

  // -------------------------------------------------------------------- links

  const loadLinks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.integrationLinksList?.({
        ...(linkFilter.sourceId !== "" ? { sourceId: linkFilter.sourceId } : {}),
        ...(linkFilter.syncStatus ? { syncStatus: linkFilter.syncStatus } : {}),
      });
      if (!result) throw new Error("integration API unavailable");
      if (!result.ok) {
        setError(userFacingError(result));
      } else {
        setLinks(result.data);
      }
    } catch {
      setError(t("inventoryAudit.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [api, linkFilter.sourceId, linkFilter.syncStatus, t]);

  useEffect(() => {
    if (tab !== "links") return;
    void loadLinks();
  }, [tab, loadLinks]);

  const visibleLinks = useMemo(() => {
    const q = linkFilter.search.trim().toLowerCase();
    if (!q) return links;
    return links.filter((link) => {
      const wmsEntityId = link.wms_entity_id != null ? String(link.wms_entity_id) : "";
      return (
        link.external_entity_id.toLowerCase().includes(q) ||
        (link.external_ref ?? "").toLowerCase().includes(q) ||
        (link.wms_entity_type ?? "").toLowerCase().includes(q) ||
        wmsEntityId.includes(q)
      );
    });
  }, [links, linkFilter.search]);

  // --------------------------------------------------------------- writebacks

  const loadWritebacks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.integrationWritebacksList?.({
        ...(writebackFilter.sourceId !== "" ? { sourceId: writebackFilter.sourceId } : {}),
        ...(writebackFilter.status ? { status: writebackFilter.status } : {}),
      });
      if (!result) throw new Error("integration API unavailable");
      if (!result.ok) {
        setError(userFacingError(result));
      } else {
        setWritebacks(result.data);
      }
    } catch {
      setError(t("inventoryAudit.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [api, writebackFilter, t]);

  useEffect(() => {
    if (tab !== "writebacks") return;
    void loadWritebacks();
  }, [tab, loadWritebacks]);

  const activePage = tab === "transactions" ? transactions : events;
  const runningScan = scanRuns.find((run) => run.status === "running" || run.status === "queued");
  const lastScan = scanRuns[0] ?? null;

  return (
    <main className="inventory-audit-page">
      <div className="page-toolbar">
        <div>
          <h2>{t("inventoryAudit.title")}</h2>
          <p className="muted">{t("inventoryAudit.readOnlyHint")}</p>
        </div>
        <button type="button" onClick={() => void exportCsv()}>
          {t("inventoryAudit.exportCsv")}
        </button>
      </div>

      <div role="tablist" aria-label={t("inventoryAudit.title")}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "transactions"}
          onClick={() => {
            setTab("transactions");
            setPage(1);
            setTxnCursor(null);
            setTxnCursorStack([]);
          }}
        >
          {t("inventoryAudit.transactions")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "events"}
          onClick={() => {
            setTab("events");
            setPage(1);
          }}
        >
          {t("inventoryAudit.events")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "anomalies"}
          onClick={() => setTab("anomalies")}
        >
          {t("inventoryAudit.tabAnomalies")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "jobs"}
          onClick={() => setTab("jobs")}
        >
          {t("inventoryAudit.tabJobs")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "links"}
          onClick={() => setTab("links")}
        >
          {t("inventoryAudit.tabLinks")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "writebacks"}
          onClick={() => setTab("writebacks")}
        >
          {t("inventoryAudit.tabWritebacks")}
        </button>
      </div>

      {(tab === "transactions" || tab === "events") ? (
        <section className="inventory-audit-page__filters">
          <input
            aria-label={t("common.search")}
            placeholder={t("inventoryAudit.searchPlaceholder")}
            value={filter.query ?? ""}
            onChange={(event) =>
              setFilter((current) => ({ ...current, query: event.target.value }))
            }
          />
          <input
            type="date"
            aria-label={t("inventoryAudit.dateFrom")}
            value={filter.dateFrom?.slice(0, 10) ?? ""}
            onChange={(event) =>
              setFilter((current) => ({
                ...current,
                dateFrom: event.target.value || null,
              }))
            }
          />
          <input
            type="date"
            aria-label={t("inventoryAudit.dateTo")}
            value={filter.dateTo?.slice(0, 10) ?? ""}
            onChange={(event) =>
              setFilter((current) => ({
                ...current,
                dateTo: event.target.value || null,
              }))
            }
          />
          <select
            aria-label={t("inventoryAudit.product")}
            value={filter.productId ?? ""}
            onChange={(event) =>
              setFilter((current) => ({
                ...current,
                productId: event.target.value ? Number(event.target.value) : null,
              }))
            }
          >
            <option value="">{t("inventoryAudit.allProducts")}</option>
            {options?.products.map((product) => (
              <option key={product.id} value={product.id}>
                {product.reference} · {product.name}
              </option>
            ))}
          </select>
          <select
            aria-label={t("inventoryAudit.location")}
            value={filter.locationId ?? ""}
            onChange={(event) =>
              setFilter((current) => ({
                ...current,
                locationId: event.target.value ? Number(event.target.value) : null,
              }))
            }
          >
            <option value="">{t("inventoryAudit.allLocations")}</option>
            {options?.locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.location_code}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              setPage(1);
              void load();
            }}
          >
            {t("common.filter")}
          </button>
          <button
            type="button"
            onClick={() => {
              setFilter({});
              setPage(1);
            }}
          >
            {t("common.clear")}
          </button>
        </section>
      ) : null}

      {tab === "anomalies" ? (
        <>
          <section className="inventory-audit-page__filters">
            <button type="button" onClick={() => void startScan("incremental")} disabled={scanning}>
              {t("inventoryAudit.scan.startIncremental")}
            </button>
            <button type="button" onClick={() => void startScan("full")} disabled={scanning}>
              {t("inventoryAudit.scan.startFull")}
            </button>
            {runningScan ? (
              <button type="button" onClick={() => void cancelScan()}>
                {t("inventoryAudit.scan.cancel")}
              </button>
            ) : null}
            <span className="muted">
              {lastScan
                ? `${t("inventoryAudit.scan.lastRun")}: ${t(
                    `inventoryAudit.scan.statusValues.${lastScan.status}`,
                  )} · ${t("inventoryAudit.scan.scanned", { count: lastScan.scanned_count })} · ${t(
                    "inventoryAudit.scan.found",
                    { count: lastScan.anomaly_count },
                  )}`
                : t("inventoryAudit.scan.none")}
            </span>
          </section>
          <OperationProgressBar
            progress={
              scanning
                ? {
                    label: t("inventoryAudit.scan.progress"),
                    current: scanProgress?.scanned ?? 0,
                  }
                : null
            }
          />
          <section className="inventory-audit-page__filters">
            <select
              aria-label={t("inventoryAudit.anomaly.severity")}
              value={anomalyFilter.severity}
              onChange={(event) =>
                setAnomalyFilterField({ severity: event.target.value as AuditAnomalySeverity | "" })
              }
            >
              <option value="">{t("inventoryAudit.anomaly.allSeverities")}</option>
              {ANOMALY_SEVERITIES.map((severity) => (
                <option key={severity} value={severity}>
                  {t(`inventoryAudit.anomaly.severityValues.${severity}`)}
                </option>
              ))}
            </select>
            <select
              aria-label={t("inventoryAudit.anomaly.type")}
              value={anomalyFilter.anomalyType}
              onChange={(event) =>
                setAnomalyFilterField({ anomalyType: event.target.value })
              }
            >
              <option value="">{t("inventoryAudit.anomaly.allTypes")}</option>
              {ANOMALY_TYPES.map((type) => (
                <option key={type} value={type}>
                  {anomalyTypeLabel(type)}
                </option>
              ))}
            </select>
            <select
              aria-label={t("inventoryAudit.anomaly.status")}
              value={anomalyFilter.status}
              onChange={(event) =>
                setAnomalyFilterField({ status: event.target.value as AuditAnomalyStatus | "" })
              }
            >
              <option value="">{t("inventoryAudit.anomaly.allStatuses")}</option>
              {ANOMALY_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`inventoryAudit.anomaly.statusValues.${status}`)}
                </option>
              ))}
            </select>
          </section>
        </>
      ) : null}

      {tab === "jobs" ? (
        <section className="inventory-audit-page__filters">
          <select
            aria-label={t("inventoryAudit.job.source")}
            value={jobFilter.sourceId}
            onChange={(event) =>
              setJobFilter((current) => ({
                ...current,
                sourceId: event.target.value ? Number(event.target.value) : "",
              }))
            }
          >
            <option value="">{t("inventoryAudit.job.allSources")}</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.source_name}
              </option>
            ))}
          </select>
          <select
            aria-label={t("inventoryAudit.job.status")}
            value={jobFilter.status}
            onChange={(event) =>
              setJobFilter((current) => ({
                ...current,
                status: event.target.value as IntegrationJobStatus | "",
              }))
            }
          >
            <option value="">{t("inventoryAudit.job.allStatuses")}</option>
            {JOB_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`inventoryAudit.job.statusValues.${status}`)}
              </option>
            ))}
          </select>
        </section>
      ) : null}

      {tab === "links" ? (
        <section className="inventory-audit-page__filters">
          <input
            aria-label={t("common.search")}
            placeholder={t("inventoryAudit.link.searchPlaceholder")}
            value={linkFilter.search}
            onChange={(event) =>
              setLinkFilter((current) => ({ ...current, search: event.target.value }))
            }
          />
          <select
            aria-label={t("inventoryAudit.link.source")}
            value={linkFilter.sourceId}
            onChange={(event) =>
              setLinkFilter((current) => ({
                ...current,
                sourceId: event.target.value ? Number(event.target.value) : "",
              }))
            }
          >
            <option value="">{t("inventoryAudit.link.allSources")}</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.source_name}
              </option>
            ))}
          </select>
          <select
            aria-label={t("inventoryAudit.link.syncStatus")}
            value={linkFilter.syncStatus}
            onChange={(event) =>
              setLinkFilter((current) => ({
                ...current,
                syncStatus: event.target.value as ExternalLinkSyncStatus | "",
              }))
            }
          >
            <option value="">{t("inventoryAudit.link.allSyncStatuses")}</option>
            {LINK_SYNC_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`inventoryAudit.link.syncStatusValues.${status}`)}
              </option>
            ))}
          </select>
        </section>
      ) : null}

      {tab === "writebacks" ? (
        <section className="inventory-audit-page__filters">
          <select
            aria-label={t("inventoryAudit.writeback.source")}
            value={writebackFilter.sourceId}
            onChange={(event) =>
              setWritebackFilter((current) => ({
                ...current,
                sourceId: event.target.value ? Number(event.target.value) : "",
              }))
            }
          >
            <option value="">{t("inventoryAudit.writeback.allSources")}</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.source_name}
              </option>
            ))}
          </select>
          <select
            aria-label={t("inventoryAudit.writeback.status")}
            value={writebackFilter.status}
            onChange={(event) =>
              setWritebackFilter((current) => ({
                ...current,
                status: event.target.value as IntegrationWritebackStatus | "",
              }))
            }
          >
            <option value="">{t("inventoryAudit.writeback.allStatuses")}</option>
            {WRITEBACK_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`inventoryAudit.writeback.statusValues.${status}`)}
              </option>
            ))}
          </select>
        </section>
      ) : null}

      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {loading ? <p>{t("common.loading")}</p> : null}

      {!loading && tab === "transactions" ? (
        <div className="table-frame">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventoryAudit.transactionNo")}</th>
              <th>{t("inventoryAudit.createdAt")}</th>
              <th>{t("inventoryAudit.type")}</th>
              <th>{t("inventoryAudit.product")}</th>
              <th>{t("inventoryAudit.location")}</th>
              <th>{t("inventoryAudit.quantityChange")}</th>
              <th>{t("inventoryAudit.source")}</th>
              <th>{t("inventoryAudit.operator")}</th>
            </tr>
          </thead>
          <tbody>
            {transactions?.rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <button type="button" onClick={() => void openTransaction(row.id)}>
                    {row.transaction_no ?? `#${row.id}`}
                  </button>
                </td>
                <td>{row.created_at}</td>
                <td>{transactionTypeLabel(row.transaction_type ?? row.source_type)}</td>
                <td>{row.product_reference}</td>
                <td>{row.location_code}</td>
                <td>{row.quantity_delta > 0 ? `+${row.quantity_delta}` : row.quantity_delta}</td>
                <td>{row.source_ref}</td>
                <td>{row.operator_name_snapshot ?? t("inventoryAudit.systemOperator")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : null}

      {!loading && tab === "events" ? (
        <div className="table-frame">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventoryAudit.createdAt")}</th>
              <th>{t("inventoryAudit.source")}</th>
              <th>{t("inventoryAudit.transactions")}</th>
              <th>{t("inventoryAudit.product")}</th>
              <th>{t("inventoryAudit.quantityChange")}</th>
            </tr>
          </thead>
          <tbody>
            {events?.rows.map((row) => (
              <tr key={row.key}>
                <td>{row.first_created_at}</td>
                <td>
                  <button type="button" onClick={() => void openEvent(row.key)}>
                    {row.source_ref}
                  </button>
                </td>
                <td>{row.transaction_count}</td>
                <td>{row.product_count}</td>
                <td>{row.total_quantity_delta}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : null}

      {!loading && tab === "anomalies" ? (
        <div className="table-frame">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventoryAudit.anomaly.detectedAt")}</th>
              <th>{t("inventoryAudit.anomaly.severity")}</th>
              <th>{t("inventoryAudit.anomaly.type")}</th>
              <th>{t("inventoryAudit.product")}</th>
              <th>{t("inventoryAudit.warehouse")}</th>
              <th>{t("inventoryAudit.location")}</th>
              <th>{t("inventoryAudit.batchNo")}</th>
              <th>{t("inventoryAudit.anomaly.txn")}</th>
              <th>{t("inventoryAudit.source")}</th>
              <th>{t("inventoryAudit.externalSource")}</th>
              <th>{t("inventoryAudit.anomaly.status")}</th>
              <th>{t("inventoryAudit.anomaly.recommendedAction")}</th>
            </tr>
          </thead>
          <tbody>
            {anomalyPage?.rows.map((row) => (
              <tr
                key={row.id}
                className={`inventory-audit-page__severity-row inventory-audit-page__severity-row--${row.severity}`}
              >
                <td>
                  <button type="button" onClick={() => void openAnomaly(row.id)}>
                    {displayDateTime(row.detected_at)}
                  </button>
                </td>
                <td>
                  <span
                    className={`inventory-audit-page__severity inventory-audit-page__severity--${row.severity}`}
                  >
                    {t(`inventoryAudit.anomaly.severityValues.${row.severity}`)}
                  </span>
                </td>
                <td>{anomalyTypeLabel(row.anomaly_type)}</td>
                <td>{productRef(row.product_id)}</td>
                <td>{warehouseCode(row.warehouse_id)}</td>
                <td>{locationCode(row.location_id)}</td>
                <td>{row.batch_no ?? "—"}</td>
                <td>
                  {row.transaction_id != null ? (
                    <button type="button" onClick={() => void openTransaction(row.transaction_id!)}>
                      #{row.transaction_id}
                    </button>
                  ) : (
                    "—"
                  )}
                </td>
                <td>{row.source_ref ?? "—"}</td>
                <td>{row.external_ref ?? "—"}</td>
                <td>{t(`inventoryAudit.anomaly.statusValues.${row.status}`)}</td>
                <td>{row.recommended_action ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : null}
      {!loading && tab === "anomalies" && anomalyPage?.rows.length === 0 ? (
        <p className="muted">{t("inventoryAudit.anomaly.noAnomalies")}</p>
      ) : null}
      {tab === "anomalies" ? (
        <div className="pager">
          <button type="button" disabled={anomalyCursorStack.length === 0} onClick={goBackAnomalyPage}>
            {t("inventoryAudit.anomaly.back")}
          </button>
          <button
            type="button"
            disabled={!anomalyPage?.hasMore}
            onClick={goNextAnomalyPage}
          >
            {t("inventoryAudit.anomaly.next")}
          </button>
          {!anomalyPage?.hasMore ? (
            <span className="muted">{t("inventoryAudit.anomaly.noMoreData")}</span>
          ) : null}
        </div>
      ) : null}

      {!loading && tab === "jobs" ? (
        <div className="table-frame">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventoryAudit.job.jobNo")}</th>
              <th>{t("inventoryAudit.job.source")}</th>
              <th>{t("inventoryAudit.job.direction")}</th>
              <th>{t("inventoryAudit.job.entityType")}</th>
              <th>{t("inventoryAudit.job.triggerType")}</th>
              <th>{t("inventoryAudit.job.status")}</th>
              <th>{t("inventoryAudit.job.startedAt")}</th>
              <th>{t("inventoryAudit.job.completedAt")}</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <tr key={job.id}>
                <td>
                  <button type="button" onClick={() => void openJob(job.id)}>
                    {job.job_no}
                  </button>
                </td>
                <td>{sourceName(job.source_id)}</td>
                <td>{t(`inventoryAudit.job.directionValues.${job.direction}`)}</td>
                <td>{job.entity_type}</td>
                <td>{job.trigger_type}</td>
                <td>{t(`inventoryAudit.job.statusValues.${job.status}`)}</td>
                <td>{job.started_at ?? "—"}</td>
                <td>{job.completed_at ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : null}
      {!loading && tab === "jobs" && jobs.length === 0 ? (
        <p className="muted">{t("inventoryAudit.job.noJobs")}</p>
      ) : null}

      {!loading && tab === "links" ? (
        <div className="table-frame">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventoryAudit.link.source")}</th>
              <th>{t("inventoryAudit.link.externalEntityType")}</th>
              <th>{t("inventoryAudit.link.externalEntityId")}</th>
              <th>{t("inventoryAudit.link.externalRef")}</th>
              <th>{t("inventoryAudit.link.wmsEntityType")}</th>
              <th>{t("inventoryAudit.link.wmsEntityId")}</th>
              <th>{t("inventoryAudit.link.syncStatus")}</th>
              <th>{t("inventoryAudit.link.lastSyncedAt")}</th>
            </tr>
          </thead>
          <tbody>
            {visibleLinks.map((link) => (
              <tr key={link.id}>
                <td>
                  <button type="button" onClick={() => setLinkDetail(link)}>
                    {sourceName(link.source_id)}
                  </button>
                </td>
                <td>{link.external_entity_type}</td>
                <td>{link.external_entity_id}</td>
                <td>{link.external_ref ?? "—"}</td>
                <td>{link.wms_entity_type ?? "—"}</td>
                <td>{link.wms_entity_id ?? "—"}</td>
                <td>{t(`inventoryAudit.link.syncStatusValues.${link.sync_status}`)}</td>
                <td>{link.last_synced_at}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : null}
      {!loading && tab === "links" && visibleLinks.length === 0 ? (
        <p className="muted">{t("inventoryAudit.link.noLinks")}</p>
      ) : null}

      {!loading && tab === "writebacks" ? (
        <div className="table-frame">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventoryAudit.writeback.writebackNo")}</th>
              <th>{t("inventoryAudit.writeback.source")}</th>
              <th>{t("inventoryAudit.writeback.externalEntityType")}</th>
              <th>{t("inventoryAudit.writeback.externalEntityId")}</th>
              <th>{t("inventoryAudit.writeback.eventType")}</th>
              <th>{t("inventoryAudit.writeback.status")}</th>
              <th>{t("inventoryAudit.writeback.attemptCount")}</th>
              <th>{t("inventoryAudit.writeback.lastAttemptAt")}</th>
            </tr>
          </thead>
          <tbody>
            {writebacks.map((writeback) => (
              <tr key={writeback.id}>
                <td>
                  <button type="button" onClick={() => setWritebackDetail(writeback)}>
                    {writeback.writeback_no}
                  </button>
                </td>
                <td>{sourceName(writeback.source_id)}</td>
                <td>{writeback.external_entity_type}</td>
                <td>{writeback.external_entity_id}</td>
                <td>{writeback.event_type}</td>
                <td>{t(`inventoryAudit.writeback.statusValues.${writeback.status}`)}</td>
                <td>{writeback.attempt_count}</td>
                <td>{writeback.last_attempt_at ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : null}
      {!loading && tab === "writebacks" && writebacks.length === 0 ? (
        <p className="muted">{t("inventoryAudit.writeback.noWritebacks")}</p>
      ) : null}

      {tab === "transactions" ? (
        <div className="pager">
          <button
            type="button"
            disabled={txnCursorStack.length === 0}
            onClick={() => {
              const previous = txnCursorStack[txnCursorStack.length - 1] ?? null;
              setTxnCursorStack((stack) => stack.slice(0, -1));
              setTxnCursor(previous);
            }}
          >
            {t("common.previous")}
          </button>
          <button
            type="button"
            disabled={!transactions?.hasMore || !transactions.nextCursor}
            onClick={() => {
              if (!transactions?.nextCursor) return;
              setTxnCursorStack((stack) => [...stack, txnCursor]);
              setTxnCursor(transactions.nextCursor);
            }}
          >
            {t("common.next")}
          </button>
          {!transactions?.hasMore ? (
            <span className="muted">{t("inventoryAudit.anomaly.noMoreData")}</span>
          ) : null}
        </div>
      ) : null}

      {activePage && tab === "events" ? (
        <div className="pager">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
          >
            {t("common.previous")}
          </button>
          <span>{activePage.page} / {activePage.pageCount}</span>
          <button
            type="button"
            disabled={page >= activePage.pageCount}
            onClick={() => setPage((value) => value + 1)}
          >
            {t("common.next")}
          </button>
        </div>
      ) : null}

      <DetailDialog
        open={Boolean(transactionDetail)}
        title={t("inventoryAudit.transactionDetail")}
        onClose={() => setTransactionDetail(null)}
      >
        {transactionDetail ? (
          <>
          <dl>
            <dt>{t("inventoryAudit.transactionNo")}</dt>
            <dd>{transactionDetail.transaction_no ?? `#${transactionDetail.id}`}</dd>
            <dt>{t("inventoryAudit.type")}</dt>
            <dd>
              {transactionTypeLabel(
                transactionDetail.transaction_type ?? transactionDetail.source_type,
              )}
            </dd>
            <dt>{t("inventoryAudit.beforeAfter")}</dt>
            <dd>{transactionDetail.quantity_before ?? "?"} → {transactionDetail.quantity_after}</dd>
            <dt>{t("inventoryAudit.reason")}</dt>
            <dd>{transactionDetail.reason ?? "—"}</dd>
            <dt>{t("inventoryAudit.remark")}</dt>
            <dd>{transactionDetail.remark ?? "—"}</dd>
            <dt>{t("inventoryAudit.inventoryTraceability")}</dt>
            <dd>
              {t(
                `inventoryAudit.${INTEGRITY_LABEL_KEY[transactionDetail.inventoryTraceabilityStatus]}`,
              )}
            </dd>
            <dt>{t("inventoryAudit.integrationTraceability")}</dt>
            <dd>
              {t(
                `inventoryAudit.integrationStatus.${INTEGRATION_STATUS_LABEL_KEY[transactionDetail.integrationTraceabilityStatus]}`,
              )}
            </dd>
          </dl>

          <h4>{t("inventoryAudit.externalSource")}</h4>
          {transactionDetail.externalSources.length > 0 ? (
            <ul>
              {transactionDetail.externalSources.map((source, index) => (
                <li key={index}>
                  {sourceName(source.integrationSourceId)} · {source.externalEntityType}{" "}
                  {source.externalEntityId}
                  {source.externalRef ? ` · ${source.externalRef}` : ""} ·{" "}
                  {t(`inventoryAudit.link.syncStatusValues.${source.syncStatus}`) === source.syncStatus
                    ? source.syncStatus
                    : t(`inventoryAudit.link.syncStatusValues.${source.syncStatus}`)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t("inventoryAudit.noExternalSource")}</p>
          )}

          <h4>{t("inventoryAudit.correction.title")}</h4>
          {correctionResult ? (
            <p role="status">
              {t("inventoryAudit.correction.created")} ·{" "}
              <button type="button" onClick={() => void openTransaction(correctionResult.transactionId)}>
                #{correctionResult.transactionId}
              </button>
            </p>
          ) : null}
          {!correctionOpen ? (
            <button type="button" onClick={openCorrection}>
              {t("inventoryAudit.correction.create")}
            </button>
          ) : (
            <div className="inventory-audit-page__correction">
              {correctionPreview ? (
                <p className="muted">
                  {t("inventoryAudit.correction.currentQuantity")}: {correctionPreview.currentQuantity} ·{" "}
                  {t("inventoryAudit.correction.currentRevision")}: {correctionPreview.currentRevision}
                </p>
              ) : null}
              {correctionPreview?.alreadyReversed ? (
                <p role="alert">
                  {t("inventoryAudit.correction.alreadyReversed")}
                  {correctionPreview.reverseTransactionId != null ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        onClick={() => void openTransaction(correctionPreview.reverseTransactionId!)}
                      >
                        #{correctionPreview.reverseTransactionId}
                      </button>
                    </>
                  ) : null}
                </p>
              ) : null}
              <label>
                <input
                  type="radio"
                  name="correction-mode"
                  checked={correctionMode === "reverse"}
                  disabled={Boolean(correctionPreview?.alreadyReversed)}
                  onChange={() => setCorrectionMode("reverse")}
                />
                {t("inventoryAudit.correction.modeReverse")}
              </label>
              <label>
                <input
                  type="radio"
                  name="correction-mode"
                  checked={correctionMode === "correction"}
                  onChange={() => setCorrectionMode("correction")}
                />
                {t("inventoryAudit.correction.modeCorrection")}
              </label>
              {correctionMode === "correction" ? (
                <label>
                  {t("inventoryAudit.correction.requestedDelta")}
                  <input
                    type="number"
                    value={correctionDelta}
                    onChange={(event) => setCorrectionDelta(event.target.value)}
                  />
                </label>
              ) : correctionPreview ? (
                <p className="muted">
                  {t("inventoryAudit.correction.proposedDelta")}: {correctionPreview.proposedDeltaForReverse}
                </p>
              ) : null}
              <label>
                {t("inventoryAudit.reasonCode")}
                <input
                  value={correctionReason}
                  onChange={(event) => setCorrectionReason(event.target.value)}
                  placeholder={t("inventoryAudit.reasonCodeHint")}
                />
              </label>
              <label>
                {t("inventoryAudit.remark")}
                <textarea
                  value={correctionRemark}
                  onChange={(event) => setCorrectionRemark(event.target.value)}
                />
              </label>
              <div>
                <button
                  type="button"
                  onClick={() => void submitCorrection()}
                  disabled={
                    correctionBusy ||
                    (correctionMode === "reverse" && Boolean(correctionPreview?.alreadyReversed))
                  }
                >
                  {t("inventoryAudit.correction.submit")}
                </button>
                <button type="button" onClick={() => setCorrectionOpen(false)} disabled={correctionBusy}>
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          )}

          <h3>{t("inventoryAudit.timeline")}</h3>
          <p>{t("inventoryAudit.integrity")}: {timeline?.integrity ?? "—"}</p>
          <ol>
            {timeline?.rows.map((row) => (
              <li key={row.id}>
                {row.created_at}: {row.quantity_before ?? "?"} → {row.quantity_after}
                {row.continuity === "gap" ? ` · ${t("inventoryAudit.gap")}` : ""}
              </li>
            ))}
          </ol>
          </>
        ) : null}
      </DetailDialog>

      <DetailDialog
        open={Boolean(eventDetail)}
        title={t("inventoryAudit.eventDetail")}
        onClose={() => setEventDetail(null)}
      >
        {eventDetail ? (
          <>
          <p>
            {transactionTypeLabel(eventDetail.source_type)} · {eventDetail.source_ref}
          </p>
          <ul>
            {eventDetail.transactions.map((row) => (
              <li key={row.id}>{row.transaction_no ?? `#${row.id}`} · {row.location_code} · {row.quantity_delta}</li>
            ))}
          </ul>
          </>
        ) : null}
      </DetailDialog>

      <DetailDialog
        open={Boolean(anomalyDetail)}
        title={t("inventoryAudit.anomaly.detail")}
        onClose={() => setAnomalyDetail(null)}
      >
        {anomalyDetail ? (
          <dl>
            <dt>{t("inventoryAudit.anomaly.type")}</dt>
            <dd>{anomalyTypeLabel(anomalyDetail.anomaly_type)}</dd>
            <dt>{t("inventoryAudit.anomaly.severity")}</dt>
            <dd>{t(`inventoryAudit.anomaly.severityValues.${anomalyDetail.severity}`)}</dd>
            <dt>{t("inventoryAudit.anomaly.status")}</dt>
            <dd>{t(`inventoryAudit.anomaly.statusValues.${anomalyDetail.status}`)}</dd>
            <dt>{t("inventoryAudit.product")}</dt>
            <dd>{productRef(anomalyDetail.product_id)}</dd>
            <dt>{t("inventoryAudit.warehouse")}</dt>
            <dd>{warehouseCode(anomalyDetail.warehouse_id)}</dd>
            <dt>{t("inventoryAudit.location")}</dt>
            <dd>{locationCode(anomalyDetail.location_id)}</dd>
            <dt>{t("inventoryAudit.batchNo")}</dt>
            <dd>{anomalyDetail.batch_no ?? "—"}</dd>
            <dt>{t("inventoryAudit.anomaly.txn")}</dt>
            <dd>
              {anomalyDetail.transaction_id != null ? (
                <button type="button" onClick={() => void openTransaction(anomalyDetail.transaction_id!)}>
                  #{anomalyDetail.transaction_id}
                </button>
              ) : (
                "—"
              )}
            </dd>
            <dt>{t("inventoryAudit.source")}</dt>
            <dd>
              {transactionTypeLabel(anomalyDetail.source_type)} · {anomalyDetail.source_ref ?? "—"}
            </dd>
            <dt>{t("inventoryAudit.externalSource")}</dt>
            <dd>
              {anomalyDetail.integration_source_id != null
                ? `${sourceName(anomalyDetail.integration_source_id)} · ${anomalyDetail.external_ref ?? "—"}`
                : "—"}
            </dd>
            <dt>{t("inventoryAudit.anomaly.detectedAt")}</dt>
            <dd>
              {displayDateTime(anomalyDetail.detected_at)} (
              {displayDateTime(anomalyDetail.first_detected_at)} →{" "}
              {displayDateTime(anomalyDetail.last_detected_at)})
            </dd>
            <dt>{t("inventoryAudit.anomaly.recommendedAction")}</dt>
            <dd>{anomalyDetail.recommended_action ?? "—"}</dd>
            <dt>{t("inventoryAudit.remark")}</dt>
            <dd>{anomalyDetail.resolution_note ?? "—"}</dd>
          </dl>
        ) : null}
      </DetailDialog>

      <DetailDialog
        open={Boolean(jobDetail)}
        title={t("inventoryAudit.job.detail")}
        onClose={() => setJobDetail(null)}
      >
        {jobDetail ? (
          <>
          <dl>
            <dt>{t("inventoryAudit.job.jobNo")}</dt>
            <dd>{jobDetail.job_no}</dd>
            <dt>{t("inventoryAudit.job.source")}</dt>
            <dd>{sourceName(jobDetail.source_id)}</dd>
            <dt>{t("inventoryAudit.job.status")}</dt>
            <dd>{t(`inventoryAudit.job.statusValues.${jobDetail.status}`)}</dd>
            <dt>{t("inventoryAudit.job.counts")}</dt>
            <dd>
              {jobDetail.received_count} / {jobDetail.created_count} / {jobDetail.updated_count} /{" "}
              {jobDetail.unchanged_count} / {jobDetail.ignored_count} / {jobDetail.conflict_count} /{" "}
              {jobDetail.failed_count}
            </dd>
            <dt>{t("inventoryAudit.job.errorSummary")}</dt>
            <dd>{jobDetail.error_summary ?? "—"}</dd>
          </dl>
          <h4>{t("inventoryAudit.job.events")}</h4>
          <ul>
            {jobEvents.map((event) => (
              <li key={event.id}>
                {event.created_at} · {event.event_type} · {event.status} ·{" "}
                {event.external_ref ?? event.external_entity_id ?? "—"}
                {event.message ? ` · ${event.message}` : ""}
              </li>
            ))}
          </ul>
          </>
        ) : null}
      </DetailDialog>

      <DetailDialog
        open={Boolean(linkDetail)}
        title={t("inventoryAudit.link.detail")}
        onClose={() => setLinkDetail(null)}
      >
        {linkDetail ? (
          <dl>
            <dt>{t("inventoryAudit.link.source")}</dt>
            <dd>{sourceName(linkDetail.source_id)}</dd>
            <dt>{t("inventoryAudit.link.externalEntityType")}</dt>
            <dd>{linkDetail.external_entity_type}</dd>
            <dt>{t("inventoryAudit.link.externalEntityId")}</dt>
            <dd>{linkDetail.external_entity_id}</dd>
            <dt>{t("inventoryAudit.link.externalRef")}</dt>
            <dd>{linkDetail.external_ref ?? "—"}</dd>
            <dt>{t("inventoryAudit.link.externalLineId")}</dt>
            <dd>{linkDetail.external_line_id ?? "—"}</dd>
            <dt>{t("inventoryAudit.link.externalRevision")}</dt>
            <dd>{linkDetail.external_revision ?? "—"}</dd>
            <dt>{t("inventoryAudit.link.externalStatus")}</dt>
            <dd>{linkDetail.external_status ?? "—"}</dd>
            <dt>{t("inventoryAudit.link.wmsEntityType")}</dt>
            <dd>{linkDetail.wms_entity_type ?? "—"}</dd>
            <dt>{t("inventoryAudit.link.wmsEntityId")}</dt>
            <dd>{linkDetail.wms_entity_id ?? "—"}</dd>
            <dt>{t("inventoryAudit.link.syncStatus")}</dt>
            <dd>{t(`inventoryAudit.link.syncStatusValues.${linkDetail.sync_status}`)}</dd>
            <dt>{t("inventoryAudit.link.lastSyncedAt")}</dt>
            <dd>{linkDetail.last_synced_at}</dd>
          </dl>
        ) : null}
      </DetailDialog>

      <DetailDialog
        open={Boolean(writebackDetail)}
        title={t("inventoryAudit.writeback.detail")}
        onClose={() => setWritebackDetail(null)}
      >
        {writebackDetail ? (
          <dl>
            <dt>{t("inventoryAudit.writeback.writebackNo")}</dt>
            <dd>{writebackDetail.writeback_no}</dd>
            <dt>{t("inventoryAudit.writeback.source")}</dt>
            <dd>{sourceName(writebackDetail.source_id)}</dd>
            <dt>{t("inventoryAudit.writeback.externalEntityType")}</dt>
            <dd>{writebackDetail.external_entity_type}</dd>
            <dt>{t("inventoryAudit.writeback.externalEntityId")}</dt>
            <dd>{writebackDetail.external_entity_id}</dd>
            <dt>{t("inventoryAudit.writeback.externalRef")}</dt>
            <dd>{writebackDetail.external_ref ?? "—"}</dd>
            <dt>{t("inventoryAudit.writeback.wmsEntityType")}</dt>
            <dd>{writebackDetail.wms_entity_type ?? "—"}</dd>
            <dt>{t("inventoryAudit.writeback.wmsEntityId")}</dt>
            <dd>{writebackDetail.wms_entity_id ?? "—"}</dd>
            <dt>{t("inventoryAudit.writeback.eventType")}</dt>
            <dd>{writebackDetail.event_type}</dd>
            <dt>{t("inventoryAudit.writeback.status")}</dt>
            <dd>{t(`inventoryAudit.writeback.statusValues.${writebackDetail.status}`)}</dd>
            <dt>{t("inventoryAudit.writeback.attemptCount")}</dt>
            <dd>{writebackDetail.attempt_count}</dd>
            <dt>{t("inventoryAudit.writeback.lastAttemptAt")}</dt>
            <dd>{writebackDetail.last_attempt_at ?? "—"}</dd>
            <dt>{t("inventoryAudit.writeback.nextRetryAt")}</dt>
            <dd>{writebackDetail.next_retry_at ?? "—"}</dd>
            <dt>{t("inventoryAudit.writeback.lastError")}</dt>
            <dd>{writebackDetail.last_error ?? "—"}</dd>
          </dl>
        ) : null}
      </DetailDialog>
    </main>
  );
}
