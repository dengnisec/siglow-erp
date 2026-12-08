import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { translateStrategyLabel } from "./smartPickingUi.js";
import { userFacingError, type WarehouseMapClient } from "./wmsApiClient.js";

interface SmartPickingPlanPanelProps {
  orderId: number;
  warehouseId?: number | null;
  client: WarehouseMapClient;
  disabled?: boolean;
  showCompare?: boolean;
  onCommitted?: () => void;
  className?: string;
}

export function SmartPickingPlanPanel({
  orderId,
  warehouseId,
  client,
  disabled = false,
  showCompare = false,
  onCommitted,
  className,
}: SmartPickingPlanPanelProps) {
  const { t, language } = useTranslation();
  const [run, setRun] = useState<Record<string, unknown> | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(null);
  const [planAcknowledged, setPlanAcknowledged] = useState(false);
  const [previewExpired, setPreviewExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { progress, runWithProgress } = useOperationProgress();

  const plans = (run?.plans as Array<Record<string, unknown>>) ?? [];
  const isRunCommitted = run?.status === "committed";

  const recommendedPlanId = useMemo(() => {
    const recommended = plans.find((p) => p.selected);
    return Number((recommended ?? plans[0])?.id ?? null) || null;
  }, [plans]);

  const selectedPlan = useMemo(() => {
    if (!selectedPlanId) return plans[0] ?? null;
    return plans.find((p) => Number(p.id) === selectedPlanId) ?? plans[0] ?? null;
  }, [plans, selectedPlanId]);

  const syncSelectionFromRun = useCallback((nextRun: Record<string, unknown>) => {
    const runPlans = (nextRun.plans as Array<Record<string, unknown>>) ?? [];
    if (runPlans.length === 0) {
      setSelectedPlanId(null);
      setPlanAcknowledged(false);
      return;
    }
    if (nextRun.status === "committed" && nextRun.selectedPlanId != null) {
      setSelectedPlanId(Number(nextRun.selectedPlanId));
      setPlanAcknowledged(true);
      return;
    }
    const recommended = runPlans.find((p) => p.selected);
    setSelectedPlanId(Number((recommended ?? runPlans[0])?.id ?? null) || null);
    setPlanAcknowledged(false);
  }, []);

  const loadLatestRun = useCallback(async () => {
    if (!client || !orderId) return;
    const detailRes = await client.smartPickingOrderDetail?.({
      orderId,
      warehouseId: warehouseId ?? 1,
    });
    if (!detailRes?.ok) return;
    const runs = (detailRes.data.runs as Array<Record<string, unknown>> | undefined) ?? [];
    if (runs.length === 0) {
      setRun(null);
      setSelectedPlanId(null);
      setPlanAcknowledged(false);
      return;
    }
    const latest = runs[0]!;
    const runRes = await client.smartPickingPlanDetail?.({ runId: Number(latest.id) });
    if (runRes?.ok) {
      setRun(runRes.data);
      syncSelectionFromRun(runRes.data);
    }
  }, [client, orderId, syncSelectionFromRun, warehouseId]);

  useEffect(() => {
    void loadLatestRun();
  }, [loadLatestRun]);

  const preview = async () => {
    if (!client || disabled) return;
    setBusy(true);
    setError(null);
    try {
      await runWithProgress(t("smartPicking.preview"), async () => {
        const res = await client.smartPickingPreview?.({ orderId });
        if (!res?.ok) {
          setError(res ? userFacingError(res) : t("common.errors.previewFailed"));
          return;
        }
        setRun(res.data);
        syncSelectionFromRun(res.data);
        setPreviewExpired(false);
      });
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!client || !run || disabled) return;
    setBusy(true);
    setPreviewExpired(false);
    try {
      await runWithProgress(t("smartPicking.commit"), async () => {
        const res = await client.smartPickingCommit?.({
          orderId,
          runId: run.id,
          planCandidateId: selectedPlan?.id ?? plans[0]?.id,
          clientEventId: `sp-commit-${Date.now()}`,
        });
        if (!res?.ok) {
          const msg = res ? userFacingError(res) : t("common.errors.commitFailed");
          setError(msg);
          if (res?.error?.message === "picking_preview_expired") {
            setPreviewExpired(true);
          }
          return;
        }
        setError(null);
        setPreviewExpired(false);
        setPlanAcknowledged(true);
        setRun(res.data);
        syncSelectionFromRun(res.data);
        onCommitted?.();
      });
    } finally {
      setBusy(false);
    }
  };

  const selectPlan = (planId: number) => {
    if (isRunCommitted || disabled) return;
    setSelectedPlanId(planId);
    setPlanAcknowledged(true);
    setPreviewExpired(false);
    setError(null);
  };

  const resetPlanSelection = () => {
    if (recommendedPlanId != null) {
      setSelectedPlanId(recommendedPlanId);
    }
    setPlanAcknowledged(false);
    setPreviewExpired(false);
    setError(null);
  };

  return (
    <section className={className ?? "outbound-page__section smart-picking-embedded"}>
      <div className="outbound-page__section-head">
        <h3>{t("smartPicking.planRecommendTitle")}</h3>
        <button type="button" disabled={busy || disabled} onClick={() => void preview()}>
          {t("smartPicking.preview")}
        </button>
      </div>
      <p className="muted">{t("smartPicking.embeddedHint")}</p>

      <FeedbackStack error={error} />
      <OperationProgressBar progress={progress} />

      {run ? (
        <>
          <p className="muted">
            {t("smartPicking.runMeta", {
              runNo: String(run.runNo),
              status: translateCode(t, "common.status", run.status),
              count: String(run.candidatePlanCount),
            })}
          </p>
          {selectedPlan ? (
            <div
              className={`smart-picking-selection-banner${
                isRunCommitted ? " is-committed" : planAcknowledged ? " is-acknowledged" : ""
              }`}
            >
              {isRunCommitted ? (
                <>
                  <p className="smart-picking-selection-banner__title">{t("smartPicking.planCommittedTitle")}</p>
                  <p className="smart-picking-selection-banner__summary">
                    {t("smartPicking.planSelectedSummary", {
                      strategy: translateStrategyLabel(t, selectedPlan.strategyLabel),
                      score: String(selectedPlan.totalScore),
                      distance: String(selectedPlan.totalDistance ?? "—"),
                      locations: String(selectedPlan.locationCount),
                    })}
                    {run.committedAt
                      ? ` · ${t("smartPicking.planCommittedAt", {
                          time: formatDateTime(run.committedAt, language) || String(run.committedAt),
                        })}`
                      : ""}
                  </p>
                  <p className="smart-picking-selection-banner__hint muted">
                    {t("smartPicking.planCommittedChangeHint")}
                  </p>
                  <div className="smart-picking-selection-banner__actions">
                    <button type="button" onClick={() => void preview()} disabled={busy || disabled}>
                      {t("smartPicking.reselectAfterCommit")}
                    </button>
                  </div>
                </>
              ) : planAcknowledged ? (
                <>
                  <p className="smart-picking-selection-banner__title">{t("smartPicking.planSelectedTitle")}</p>
                  <p className="smart-picking-selection-banner__summary">
                    {t("smartPicking.planSelectedSummary", {
                      strategy: translateStrategyLabel(t, selectedPlan.strategyLabel),
                      score: String(selectedPlan.totalScore),
                      distance: String(selectedPlan.totalDistance ?? "—"),
                      locations: String(selectedPlan.locationCount),
                    })}
                  </p>
                  <p className="smart-picking-selection-banner__hint muted">
                    {t("smartPicking.planSelectedChangeHint")}
                  </p>
                  <div className="smart-picking-selection-banner__actions">
                    <button type="button" onClick={() => void commit()} disabled={busy || disabled}>
                      {t("smartPicking.confirmAndCommit")}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={resetPlanSelection}
                      disabled={busy || disabled}
                    >
                      {t("smartPicking.reselectPlan")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="smart-picking-selection-banner__title">{t("smartPicking.planRecommendTitle")}</p>
                  <p className="smart-picking-selection-banner__summary">
                    {t("smartPicking.planSelectedSummary", {
                      strategy: translateStrategyLabel(t, selectedPlan.strategyLabel),
                      score: String(selectedPlan.totalScore),
                      distance: String(selectedPlan.totalDistance ?? "—"),
                      locations: String(selectedPlan.locationCount),
                    })}
                  </p>
                  <p className="smart-picking-selection-banner__hint muted">{t("smartPicking.selectPlanHint")}</p>
                </>
              )}
            </div>
          ) : null}
          {previewExpired ? (
            <div className="smart-picking-preview-expired">
              <p>{t("smartPicking.previewExpiredHint")}</p>
              <button type="button" onClick={() => void preview()} disabled={busy || disabled}>
                {t("smartPicking.repreviewOrder")}
              </button>
            </div>
          ) : null}
          <div className="table-frame">
            <table className="data-table smart-picking-plans-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t("smartPicking.colStrategy")}</th>
                  <th>{t("smartPicking.colScore")}</th>
                  <th>{t("smartPicking.colDistance")}</th>
                  <th>{t("smartPicking.colLocations")}</th>
                  <th>{t("smartPicking.colBatches")}</th>
                  <th>{t("smartPicking.colFullCase")}</th>
                  <th>{t("smartPicking.colLoose")}</th>
                  <th>{t("smartPicking.colShortage")}</th>
                </tr>
              </thead>
              <tbody>
                {plans.map((p) => {
                  const planId = Number(p.id);
                  const isSelected = selectedPlanId === planId;
                  return (
                    <tr
                      key={String(p.id)}
                      className={`smart-picking-plan-row${isSelected ? " is-selected" : ""}${
                        isRunCommitted ? " is-locked" : ""
                      }`}
                      onClick={() => selectPlan(planId)}
                      onKeyDown={(e) => {
                        if (isRunCommitted || disabled) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectPlan(planId);
                        }
                      }}
                      tabIndex={isRunCommitted || disabled ? -1 : 0}
                      role={isRunCommitted || disabled ? undefined : "button"}
                      aria-pressed={isSelected}
                    >
                      <td>{String(p.planRank)}</td>
                      <td>
                        {translateStrategyLabel(t, p.strategyLabel)}
                        {isSelected ? (
                          <span className="smart-picking-selected-badge">{t("smartPicking.selectedBadge")}</span>
                        ) : null}
                      </td>
                      <td>{String(p.totalScore)}</td>
                      <td>
                        {String(p.totalDistance ?? "—")}
                        {p.distanceQuality
                          ? `（${translateCode(t, "common.dataQuality", p.distanceQuality)}）`
                          : ""}
                      </td>
                      <td>{String(p.locationCount)}</td>
                      <td>{String(p.batchCount)}</td>
                      <td>{String(p.fullCaseQuantity)}</td>
                      <td>{String(p.looseUnitQuantity)}</td>
                      <td>{String(p.shortageQuantity)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {selectedPlan ? (
            <details open>
              <summary>
                {t("smartPicking.scoreBreakdown")}
                {selectedPlan.strategyLabel
                  ? ` · ${translateStrategyLabel(t, selectedPlan.strategyLabel)}`
                  : ""}
              </summary>
              <ReadableRecordPanel data={selectedPlan.scoreBreakdown} />
              <h4>{t("smartPicking.planLines")}</h4>
              <ul>
                {((selectedPlan.lines as Array<Record<string, unknown>>) ?? []).map((l, i) => (
                  <li key={i}>
                    {t("smartPicking.planLineItem", {
                      layer: String(l.agingLayerId),
                      location: String(l.locationCode),
                      qty: String(l.quantity),
                      full: String(l.fullCaseQuantity),
                      loose: String(l.looseUnitQuantity),
                      received: formatDateTime(l.receivedAt, language) || String(l.receivedAt ?? "—"),
                      expiry: formatDateTime(l.expiryDate, language) || String(l.expiryDate ?? "—"),
                    })}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {showCompare && run.comparisons ? <ReadableRecordPanel data={run.comparisons} /> : null}
        </>
      ) : (
        <p className="muted">{t("smartPicking.noRunForOrder")}</p>
      )}
    </section>
  );
}
