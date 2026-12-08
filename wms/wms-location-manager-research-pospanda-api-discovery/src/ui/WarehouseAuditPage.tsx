import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatAuditIssueMessage, formatAuditIssueTitle } from "../i18n/auditDisplay.js";
import type { TFunction } from "../i18n/provider.js";
import { useTranslation } from "../i18n/useTranslation.js";
import {
  AUDIT_PAGE_SIZE,
  AUDIT_RULE_IDS,
  AUDIT_SEVERITIES,
  AUDIT_SEVERITY_WEIGHT,
  type AuditRuleId,
} from "../services/audit/auditConstants.js";
import type {
  AuditIssue,
  AuditNavigationTarget,
  AuditSeverity,
  WarehouseAuditResult,
} from "../services/audit/auditTypes.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { OperationProgressBar } from "./OperationProgressBar.js";
import { useInventoryChanged } from "./useInventoryChanged";

interface WarehouseAuditPageProps {
  client?: WarehouseMapClient;
  onNavigateToLocation: (target: Extract<AuditNavigationTarget, { type: "location" }>) => void;
  onNavigateToProduct: (target: Extract<AuditNavigationTarget, { type: "product" }>) => void;
  onPrintLocation?: (locationId: number) => void;
}

export function WarehouseAuditPage({
  client,
  onNavigateToLocation,
  onNavigateToProduct,
  onPrintLocation,
}: WarehouseAuditPageProps) {
  const { t, language } = useTranslation();
  const api = useMemo(
    () => client ?? getWarehouseMapClient(),
    [client],
  );

  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState<string>("all");
  const [selectedRuleIds, setSelectedRuleIds] = useState<AuditRuleId[]>([
    ...AUDIT_RULE_IDS,
  ]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<WarehouseAuditResult | null>(null);
  const [resultStale, setResultStale] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<AuditSeverity | "all">(
    "all",
  );
  const [ruleFilter, setRuleFilter] = useState<AuditRuleId | "all">("all");
  const [issueWarehouseFilter, setIssueWarehouseFilter] = useState<
    string | "all"
  >("all");
  const [textQuery, setTextQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const runIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
    };
  }, []);

  useInventoryChanged(() => {
    if (result) {
      setResultStale(true);
      setNotice(t("inventory.staleAudit"));
    }
  });

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.listWarehouses();
        if (!mountedRef.current) return;
        if (!res.ok) {
          setError(userFacingError(res));
          return;
        }
        setWarehouses(res.data);
      } catch {
        if (mountedRef.current) {
          setError(t("errors.electronRequired"));
        }
      }
    })();
  }, [api, t]);

  const runAudit = useCallback(async () => {
    if (running) return;
    if (selectedRuleIds.length === 0) {
      setError(t("audit.noRules"));
      return;
    }
    const requestId = ++runIdRef.current;
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const input =
        warehouseFilter === "all"
          ? { ruleIds: selectedRuleIds }
          : {
              warehouseId: Number(warehouseFilter),
              ruleIds: selectedRuleIds,
            };
      const res = await api.runWarehouseAudit(input);
      if (requestId !== runIdRef.current || !mountedRef.current) {
        return;
      }
      if (!res.ok) {
        setError(userFacingError(res) || t("audit.runFailed"));
        setResult(null);
        return;
      }
      setResult(res.data);
      setResultStale(false);
      setPage(1);
      setSelectedIssueId(null);
      if (res.data.summary.truncated) {
        setNotice(
          t("audit.truncated", { max: res.data.summary.maxIssues }),
        );
      } else if (
        res.data.scope === "single_warehouse" &&
        res.data.skippedRuleIds.length > 0
      ) {
        setNotice(
          t("audit.skippedGlobal", { count: res.data.skippedRuleIds.length }),
        );
      }
    } catch {
      if (requestId === runIdRef.current && mountedRef.current) {
        setError(t("audit.runFailed"));
      }
    } finally {
      if (requestId === runIdRef.current && mountedRef.current) {
        setRunning(false);
      }
    }
  }, [api, running, selectedRuleIds, warehouseFilter, t]);

  const exportCsv = useCallback(async () => {
    if (!result || exporting) return;
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.exportWarehouseAuditCsv(result, language);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setError(userFacingError(res) || t("audit.exportFailed"));
        return;
      }
      if (res.data.cancelled) {
        setNotice(null);
        return;
      }
      setNotice(t("audit.exportDone"));
    } catch {
      if (mountedRef.current) setError(t("audit.exportFailed"));
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  }, [api, exporting, language, result, t]);

  const filteredIssues = useMemo(() => {
    if (!result) return [];
    const q = textQuery.trim().toLowerCase();
    const list = result.issues.filter((issue) => {
      if (severityFilter !== "all" && issue.severity !== severityFilter) {
        return false;
      }
      if (ruleFilter !== "all" && issue.ruleId !== ruleFilter) {
        return false;
      }
      if (
        issueWarehouseFilter !== "all" &&
        String(issue.warehouseId ?? "") !== issueWarehouseFilter
      ) {
        return false;
      }
      if (q) {
        const hay = [
          issue.reference,
          issue.barcode,
          issue.locationCode,
          issue.message,
          issue.productName,
          issue.warehouseCode,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      const sw =
        AUDIT_SEVERITY_WEIGHT[a.severity] - AUDIT_SEVERITY_WEIGHT[b.severity];
      if (sw !== 0) return sw;
      const wh = (a.warehouseCode ?? "").localeCompare(
        b.warehouseCode ?? "",
        undefined,
        { sensitivity: "base" },
      );
      if (wh !== 0) return wh;
      const rule = a.ruleId.localeCompare(b.ruleId);
      if (rule !== 0) return rule;
      return (a.locationCode ?? a.reference ?? "").localeCompare(
        b.locationCode ?? b.reference ?? "",
        undefined,
        { sensitivity: "base" },
      );
    });
  }, [
    result,
    severityFilter,
    ruleFilter,
    issueWarehouseFilter,
    textQuery,
  ]);

  const pageCount = Math.max(
    1,
    Math.ceil(filteredIssues.length / AUDIT_PAGE_SIZE),
  );
  const safePage = Math.min(page, pageCount);
  const pageItems = filteredIssues.slice(
    (safePage - 1) * AUDIT_PAGE_SIZE,
    safePage * AUDIT_PAGE_SIZE,
  );

  const selectedIssue =
    result?.issues.find((i) => i.id === selectedIssueId) ?? null;

  const toggleRule = (ruleId: AuditRuleId) => {
    setSelectedRuleIds((prev) =>
      prev.includes(ruleId)
        ? prev.filter((id) => id !== ruleId)
        : [...prev, ruleId],
    );
  };

  const handleView = (issue: AuditIssue) => {
    setSelectedIssueId(issue.id);
    const target = issue.navigationTarget;
    if (target.type === "location") {
      onNavigateToLocation(target);
      return;
    }
    if (target.type === "product") {
      onNavigateToProduct(target);
    }
  };

  return (
    <div className="audit-page">
      <header className="audit-toolbar">
        <label>
          {t("audit.scope")}
          <select
            value={warehouseFilter}
            onChange={(e) => setWarehouseFilter(e.target.value)}
            disabled={running}
          >
            <option value="all">{t("audit.allWarehouses")}</option>
            {warehouses.map((w) => (
              <option key={w.id} value={String(w.id)}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </label>
        <div className="audit-rules" aria-label={t("audit.rulesScopeAria")}>
          <span className="audit-rules__label">{t("audit.rulesLabel")}</span>
          <button
            type="button"
            disabled={running}
            onClick={() => setSelectedRuleIds([...AUDIT_RULE_IDS])}
          >
            {t("audit.selectAll")}
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => setSelectedRuleIds([])}
          >
            {t("audit.clear")}
          </button>
          <details className="audit-rules__picker">
            <summary>
              {t("audit.selectedCount", {
                selected: selectedRuleIds.length,
                total: AUDIT_RULE_IDS.length,
              })}
            </summary>
            <ul>
              {AUDIT_RULE_IDS.map((id) => (
                <li key={id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selectedRuleIds.includes(id)}
                      disabled={running}
                      onChange={() => toggleRule(id)}
                    />
                    {t(`audit.rules.${id}`)}
                  </label>
                </li>
              ))}
            </ul>
          </details>
        </div>
        <button
          type="button"
          className="audit-run"
          onClick={() => void runAudit()}
          disabled={running}
        >
          {running ? t("audit.running") : t("audit.run")}
        </button>
        <button
          type="button"
          onClick={() => void exportCsv()}
          disabled={!result || resultStale || exporting || running}
        >
          {exporting ? t("audit.exporting") : t("audit.exportCsv")}
        </button>
      </header>

      {running ? (
        <>
          <div className="map-notice" role="status">
            {t("audit.checking")}
          </div>
          <OperationProgressBar progress={{ label: t("audit.checking") }} />
        </>
      ) : null}
      {resultStale && result ? (
        <div className="map-notice" role="status">
          {t("inventory.staleAudit")}
        </div>
      ) : null}
      {notice ? (
        <div className="map-notice" role="status">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="map-error" role="alert">
          {error}
        </div>
      ) : null}

      {result ? (
        <ul className="audit-summary" aria-label={t("audit.summaryAria")}>
          <li>{t("audit.total")} {result.summary.totalIssues}</li>
          <li>{t("audit.severityLabel.critical")} {result.summary.critical}</li>
          <li>{t("audit.severityLabel.error")} {result.summary.error}</li>
          <li>{t("audit.severityLabel.warning")} {result.summary.warning}</li>
          <li>{t("audit.severityLabel.info")} {result.summary.info}</li>
          {result.summary.truncated ? (
            <li className="audit-summary__trunc">{t("audit.truncatedFlag")}</li>
          ) : null}
        </ul>
      ) : (
        <div className="audit-empty" role="status">
          {t("audit.notRunYet")}
        </div>
      )}

      {result ? (
        <div className="audit-filters">
          <label>
            {t("audit.severity")}
            <select
              value={severityFilter}
              onChange={(e) => {
                setSeverityFilter(e.target.value as AuditSeverity | "all");
                setPage(1);
              }}
            >
              <option value="all">{t("common.all")}</option>
              {AUDIT_SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {t(`audit.severityLabel.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("audit.rulesLabel")}
            <select
              value={ruleFilter}
              onChange={(e) => {
                setRuleFilter(e.target.value as AuditRuleId | "all");
                setPage(1);
              }}
            >
              <option value="all">{t("common.all")}</option>
              {result.checkedRuleIds.map((id) => (
                <option key={id} value={id}>
                  {t(`audit.rules.${id}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("audit.warehouse")}
            <select
              value={issueWarehouseFilter}
              onChange={(e) => {
                setIssueWarehouseFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">{t("common.all")}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={String(w.id)}>
                  {w.code}
                </option>
              ))}
            </select>
          </label>
          <label className="audit-search">
            {t("audit.search")}
            <input
              type="search"
              value={textQuery}
              placeholder={t("audit.searchPlaceholder")}
              onChange={(e) => {
                setTextQuery(e.target.value);
                setPage(1);
              }}
            />
          </label>
        </div>
      ) : null}

      {result ? (
        <div className="audit-body">
          <div className="audit-table-wrap">
            {filteredIssues.length === 0 ? (
              <div className="audit-empty" role="status">
                {t("audit.noMatchIssues")}
              </div>
            ) : (
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>{t("audit.colSeverity")}</th>
                    <th>{t("audit.colRule")}</th>
                    <th>{t("audit.colWarehouse")}</th>
                    <th>{t("audit.colProductLocation")}</th>
                    <th>{t("audit.colMessage")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((issue) => (
                    <tr
                      key={issue.id}
                      className={
                        issue.id === selectedIssueId
                          ? "audit-row is-selected"
                          : "audit-row"
                      }
                    >
                      <td>
                        <span
                          className={`audit-sev audit-sev--${issue.severity}`}
                        >
                          {t(`audit.severityLabel.${issue.severity}`)}
                        </span>
                      </td>
                      <td>{formatAuditIssueTitle(issue, t)}</td>
                      <td>{issue.warehouseCode ?? "—"}</td>
                      <td>
                        {issue.reference ?? issue.locationCode ?? "—"}
                      </td>
                      <td className="audit-msg">{formatAuditIssueMessage(issue, t)}</td>
                      <td>
                        <button
                          type="button"
                          onClick={() => handleView(issue)}
                        >
                          {t("audit.view")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="audit-pager">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t("common.previous")}
              </button>
              <span>
                {t("audit.pageInfo", {
                  page: safePage,
                  pages: pageCount,
                  total: filteredIssues.length,
                })}
              </span>
              <button
                type="button"
                disabled={safePage >= pageCount}
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              >
                {t("common.next")}
              </button>
            </div>
          </div>
          <aside className="audit-detail" aria-label={t("audit.detailTitle")}>
            <h2>{t("audit.detailTitle")}</h2>
            {selectedIssue ? (
              <IssueDetail
                issue={selectedIssue}
                t={t}
                {...(onPrintLocation ? { onPrintLocation } : {})}
              />
            ) : (
              <p className="muted">{t("audit.detailEmpty")}</p>
            )}
          </aside>
        </div>
      ) : null}
    </div>
  );
}

function IssueDetail({
  issue,
  onPrintLocation,
  t,
}: {
  issue: AuditIssue;
  onPrintLocation?: (locationId: number) => void;
  t: TFunction;
}) {
  return (
    <dl className="audit-detail__facts">
      <div>
        <dt>{t("audit.fieldSeverity")}</dt>
        <dd>{t(`audit.severityLabel.${issue.severity}`)}</dd>
      </div>
      <div>
        <dt>{t("audit.fieldRule")}</dt>
        <dd>{formatAuditIssueTitle(issue, t)}</dd>
      </div>
      <div>
        <dt>{t("audit.fieldMessage")}</dt>
        <dd>{formatAuditIssueMessage(issue, t)}</dd>
      </div>
      {issue.warehouseCode ? (
        <div>
          <dt>{t("audit.fieldWarehouse")}</dt>
          <dd>
            {issue.warehouseCode} {issue.warehouseName}
          </dd>
        </div>
      ) : null}
      {issue.reference ? (
        <div>
          <dt>{t("csv.reference")}</dt>
          <dd>{issue.reference}</dd>
        </div>
      ) : null}
      {issue.barcode != null && issue.barcode !== "" ? (
        <div>
          <dt>{t("csv.barcode")}</dt>
          <dd>{issue.barcode}</dd>
        </div>
      ) : null}
      {issue.productName ? (
        <div>
          <dt>{t("audit.fieldProduct")}</dt>
          <dd>{issue.productName}</dd>
        </div>
      ) : null}
      {issue.locationCode ? (
        <div>
          <dt>{t("audit.fieldLocation")}</dt>
          <dd>{issue.locationCode}</dd>
        </div>
      ) : null}
      {issue.quantity !== undefined ? (
        <div>
          <dt>{t("audit.fieldQty")}</dt>
          <dd>{issue.quantity}</dd>
        </div>
      ) : null}
      {issue.batchNo != null && issue.batchNo !== "" ? (
        <div>
          <dt>{t("audit.fieldBatch")}</dt>
          <dd>{issue.batchNo}</dd>
        </div>
      ) : null}
      <div>
        <dt>{t("audit.navigation")}</dt>
        <dd>
          {issue.navigationTarget.type === "location"
            ? t("audit.navLocation")
            : issue.navigationTarget.type === "product"
              ? t("audit.navProduct")
              : t("audit.navNone")}
        </dd>
      </div>
      {issue.navigationTarget.type === "location" && onPrintLocation ? (
        <div>
          <dt>{t("audit.print")}</dt>
          <dd>
            <button
              type="button"
              onClick={() => {
                if (issue.navigationTarget.type === "location") {
                  onPrintLocation(issue.navigationTarget.locationId);
                }
              }}
            >
              {t("audit.printLocationLabel")}
            </button>
          </dd>
        </div>
      ) : null}
    </dl>
  );
}
