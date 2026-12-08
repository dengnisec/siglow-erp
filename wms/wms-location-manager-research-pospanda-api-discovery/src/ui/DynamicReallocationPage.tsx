import { useCallback, useEffect, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import type { ReallocationPreviewResult } from "../services/reallocation/reallocationTypes.js";
import type { IpcResult } from "../shared/ipc.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import { getWarehouseMapClient, userFacingError, type WarehouseMapClient } from "./wmsApiClient.js";

interface DynamicReallocationPageProps {
  client?: WarehouseMapClient;
}

type ReallocationDetail = {
  request: Record<string, unknown>;
  recoveryRequired: number;
  runs: Array<Record<string, unknown>>;
  candidates: Array<Record<string, unknown>>;
  decisions: Array<Record<string, unknown>>;
  links: Array<Record<string, unknown>>;
  patches: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
};

const STATUS_OPTIONS = [
  "",
  "open",
  "searching",
  "candidate_ready",
  "awaiting_decision",
  "approved",
  "partially_approved",
  "rejected",
  "applied",
  "partially_applied",
  "failed",
  "cancelled",
  "conflict",
] as const;

function PdaReallocationHint() {
  const { t } = useTranslation();
  return (
    <section className="outbound-page__items">
      <h4>{t("reallocation.pdaHintTitle")}</h4>
      <p className="muted">{t("reallocation.pdaHintBody")}</p>
    </section>
  );
}

export function DynamicReallocationPage({ client }: DynamicReallocationPageProps) {
  const { t } = useTranslation();
  const { actor } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const [warehouseIdInput, setWarehouseIdInput] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [requestRows, setRequestRows] = useState<Array<Record<string, unknown>>>([]);
  const [selectedRequestId, setSelectedRequestId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ReallocationDetail | null>(null);
  const [preview, setPreview] = useState<ReallocationPreviewResult | null>(null);
  const [pickedQty, setPickedQty] = useState<number | null>(null);
  const [shortQty, setShortQty] = useState<number | null>(null);

  const [partialQtyInput, setPartialQtyInput] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [shortageReason, setShortageReason] = useState("");
  const [lastPatchSetId, setLastPatchSetId] = useState<number | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const showError = useCallback((result: Extract<IpcResult<unknown>, { ok: false }>) => {
    setError(userFacingError(result) || result.error.message);
  }, []);

  const loadList = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const trimmed = warehouseIdInput.trim();
      const wid = trimmed ? Number(trimmed) : null;
      if (trimmed && (!Number.isInteger(wid) || (wid as number) < 1)) {
        setError(t("reallocation.invalidWarehouse"));
        return;
      }
      const res = await api.reallocationRequestsPage?.({
        ...(wid != null && Number.isInteger(wid) && wid > 0 ? { warehouseId: wid } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        limit: 50,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setRequestRows(res.data.rows);
    } finally {
      setBusy(false);
    }
  }, [api, showError, statusFilter, t, warehouseIdInput]);

  const enrichQuantities = useCallback(
    async (req: Record<string, unknown>) => {
      setPickedQty(null);
      setShortQty(null);
      const taskId = req.picking_task_id != null ? Number(req.picking_task_id) : null;
      const itemId = req.picking_task_item_id != null ? Number(req.picking_task_item_id) : null;
      if (taskId != null && itemId != null) {
        const taskRes = await api.pickingTaskDetail?.(taskId);
        if (taskRes?.ok) {
          const item = taskRes.data.items.find((i) => Number(i.id) === itemId);
          if (item) {
            setPickedQty(Number(item.picked_quantity));
            setShortQty(Number(item.short_quantity));
            return;
          }
        }
      }
      const waveId = req.wave_id != null ? Number(req.wave_id) : null;
      const waveItemId = req.wave_item_id != null ? Number(req.wave_item_id) : null;
      if (waveId != null && waveItemId != null) {
        const waveRes = await api.waveDetail?.(waveId);
        if (waveRes?.ok) {
          const item = waveRes.data.items?.find((i) => Number(i.id) === waveItemId);
          if (item) {
            setPickedQty(Number(item.picked_quantity));
            setShortQty(Number(item.short_quantity));
          }
        }
      }
    },
    [api],
  );

  const loadDetail = useCallback(
    async (requestId: number) => {
      setBusy(true);
      setError(null);
      setPreview(null);
      setLastPatchSetId(null);
      try {
        const res = await api.reallocationRequestDetail?.(requestId);
        if (!res) return;
        if (!res.ok) {
          showError(res);
          return;
        }
        const data = res.data as ReallocationDetail;
        setDetail(data);
        setSelectedRequestId(requestId);
        await enrichQuantities(data.request);
      } finally {
        setBusy(false);
      }
    },
    [api, enrichQuantities, showError],
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const runPreview = async () => {
    if (selectedRequestId == null) {
      setError(t("reallocation.selectRequestFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.reallocationPreview?.({
        requestId: selectedRequestId,
        actor,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      const data = res.data as unknown as ReallocationPreviewResult;
      setPreview(data);
      setNotice(
        t("reallocation.previewOk", {
          allocated: data.allocatedQuantity,
          required: data.recoveryRequired,
        }),
      );
      await loadDetail(selectedRequestId);
    } finally {
      setBusy(false);
    }
  };

  const runApproveRecommended = async () => {
    if (selectedRequestId == null) {
      setError(t("reallocation.selectRequestFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.reallocationApprove?.({
        requestId: selectedRequestId,
        decisionType: "approve_recommended",
        runId: preview?.runId ?? null,
        actor,
        role: "supervisor",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("reallocation.approveOk", { decisionId: res.data.decisionId }));
      await loadDetail(selectedRequestId);
    } finally {
      setBusy(false);
    }
  };

  const runApprovePartial = async () => {
    if (selectedRequestId == null) {
      setError(t("reallocation.selectRequestFirst"));
      return;
    }
    const qty = Number(partialQtyInput);
    if (!Number.isInteger(qty) || qty < 1) {
      setError(t("reallocation.partialQtyRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.reallocationApprovePartial?.({
        requestId: selectedRequestId,
        runId: preview?.runId ?? null,
        approvedQuantity: qty,
        actor,
        role: "supervisor",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("reallocation.approveOk", { decisionId: res.data.decisionId }));
      await loadDetail(selectedRequestId);
    } finally {
      setBusy(false);
    }
  };

  const runReject = async () => {
    if (selectedRequestId == null) {
      setError(t("reallocation.selectRequestFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.reallocationReject?.({
        requestId: selectedRequestId,
        reason: rejectReason.trim() || null,
        actor,
        role: "supervisor",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("reallocation.rejectOk"));
      await loadDetail(selectedRequestId);
      await loadList();
    } finally {
      setBusy(false);
    }
  };

  const runAcceptShortage = async () => {
    if (selectedRequestId == null) {
      setError(t("reallocation.selectRequestFirst"));
      return;
    }
    if (!shortageReason.trim()) {
      setError(t("reallocation.reasonRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.reallocationAcceptShortage?.({
        requestId: selectedRequestId,
        reason: shortageReason.trim(),
        actor,
        role: "supervisor",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("reallocation.shortageOk"));
      await loadDetail(selectedRequestId);
      await loadList();
    } finally {
      setBusy(false);
    }
  };

  const runApply = async () => {
    if (selectedRequestId == null) {
      setError(t("reallocation.selectRequestFirst"));
      return;
    }
    const snapshotToken = preview?.snapshotToken ?? null;
    if (!snapshotToken) {
      const latestRun = detail?.runs.find((r) => String(r.status) === "preview");
      if (!latestRun?.snapshot_token) {
        setError(t("reallocation.noPreviewToken"));
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.reallocationApply?.({
        requestId: selectedRequestId,
        snapshotToken: snapshotToken ?? String(detail?.runs[0]?.snapshot_token ?? ""),
        actor,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setLastPatchSetId(res.data.patchSetId);
      setNotice(
        t("reallocation.applyOk", {
          patchSetId: res.data.patchSetId,
          qty: res.data.appliedQuantity,
        }),
      );
      await loadDetail(selectedRequestId);
      await loadList();
    } finally {
      setBusy(false);
    }
  };

  const request = detail?.request ?? null;
  const candidates =
    preview?.requestId === selectedRequestId ? preview.candidates : (detail?.candidates ?? []);
  const impact =
    preview?.requestId === selectedRequestId ? preview.impact : null;

  return (
    <div className="outbound-page">
      <header className="outbound-page__toolbar">
        <h2>{t("reallocation.title")}</h2>
        <p className="muted">{t("reallocation.subtitle")}</p>
      </header>

      <FeedbackStack error={error} notice={notice} />

      <PdaReallocationHint />

      <section className="outbound-page__add">
        <div className="outbound-page__row">
          <label>
            {t("reallocation.warehouseId")}
            <input
              value={warehouseIdInput}
              onChange={(e) => setWarehouseIdInput(e.target.value)}
              inputMode="numeric"
              placeholder={t("reallocation.warehouseOptional")}
            />
          </label>
          <label>
            {t("reallocation.statusFilter")}
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              {STATUS_OPTIONS.map((s) => (
                <option key={s || "all"} value={s}>
                  {s ? t(`reallocation.statuses.${s}`) : t("reallocation.allStatuses")}
                </option>
              ))}
            </select>
          </label>
          <button type="button" disabled={busy} onClick={() => void loadList()}>
            {t("reallocation.refresh")}
          </button>
        </div>
      </section>

      <div className="outbound-page__body">
        <aside className="outbound-page__list" aria-label={t("reallocation.requestList")}>
          {requestRows.length === 0 ? (
            <p className="muted">{t("reallocation.noRequests")}</p>
          ) : (
            <ul>
              {requestRows.map((row) => (
                <li key={String(row.id)}>
                  <button
                    type="button"
                    className={selectedRequestId === Number(row.id) ? "is-active" : undefined}
                    onClick={() => void loadDetail(Number(row.id))}
                  >
                    {String(row.request_no)} · {translateCode(t, "common.status", row.status)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <main className="outbound-page__detail">
          {request ? (
            <>
              <section className="outbound-page__meta">
                <h3>{t("reallocation.detailTitle")}</h3>
                <div>
                  <strong>{String(request.request_no)}</strong>
                </div>
                <div>
                  {t("reallocation.status")}: {translateCode(t, "common.status", request.status)}
                </div>
                <div>
                  {t("reallocation.orderId")}: {String(request.outbound_order_id)}
                </div>
                <div>
                  {t("reallocation.productId")}: {String(request.product_id)}
                </div>
                <div>
                  {t("reallocation.sourceType")}: {String(request.source_type)}
                </div>
                <div>
                  {t("reallocation.originalLocation")}: {String(request.original_location_id ?? "—")}
                </div>
                <div>
                  {t("reallocation.originalBatch")}: {String(request.original_batch_no ?? "—")}
                </div>
                <div>
                  {t("reallocation.pickedQty")}: {pickedQty ?? "—"}
                </div>
                <div>
                  {t("reallocation.shortQty")}: {shortQty ?? "—"}
                </div>
                <div>
                  {t("reallocation.recoveryQty")}: {detail?.recoveryRequired ?? "—"}
                </div>
                <div>
                  {t("reallocation.requiredRecovery")}: {String(request.required_recovery_quantity)}
                </div>
                {Number(request.permanent_shortage_quantity) > 0 ? (
                  <div>
                    {t("reallocation.permanentShortage")}: {String(request.permanent_shortage_quantity)}
                  </div>
                ) : null}
                <div>
                  {t("reallocation.strategy")}: {String(request.strategy_code)}
                </div>
              </section>

              {preview && preview.requestId === selectedRequestId ? (
                <section className="outbound-page__items">
                  <h4>{t("reallocation.previewTitle")}</h4>
                  <ul>
                    <li>
                      {t("reallocation.recoveryQty")}: {preview.recoveryRequired}
                    </li>
                    <li>
                      {t("reallocation.allocated")}: {preview.allocatedQuantity}
                    </li>
                    <li>
                      {t("reallocation.unmet")}: {preview.unmetQuantity}
                    </li>
                    <li>
                      {t("reallocation.runNo")}: {preview.runNo}
                    </li>
                  </ul>
                </section>
              ) : null}

              {impact ? (
                <section className="outbound-page__items">
                  <h4>{t("reallocation.impact")}</h4>
                  <ReadableRecordPanel data={impact} />
                </section>
              ) : null}

              <section className="outbound-page__items">
                <h4>{t("reallocation.candidates")}</h4>
                {candidates.length === 0 ? (
                  <p className="muted">{t("reallocation.noCandidates")}</p>
                ) : (
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>{t("reallocation.candidateRank")}</th>
                        <th>{t("reallocation.location")}</th>
                        <th>{t("reallocation.batch")}</th>
                        <th>{t("reallocation.available")}</th>
                        <th>{t("reallocation.suggested")}</th>
                        <th>{t("reallocation.selected")}</th>
                        <th>{t("reallocation.sameBatch")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {candidates.map((c) => (
                        <tr key={String(c.id)}>
                          <td>{String(c.candidate_rank)}</td>
                          <td>{String(c.location_code ?? c.location_id)}</td>
                          <td>{String(c.batch_no ?? "—")}</td>
                          <td>{String(c.available_quantity)}</td>
                          <td>{String(c.suggested_quantity)}</td>
                          <td>{Number(c.selected) === 1 ? t("reallocation.yes") : t("reallocation.no")}</td>
                          <td>{Number(c.same_batch) === 1 ? t("reallocation.yes") : t("reallocation.no")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {detail && detail.decisions.length > 0 ? (
                <section className="outbound-page__items">
                  <h4>{t("reallocation.decisions")}</h4>
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>{t("reallocation.decisionType")}</th>
                        <th>{t("reallocation.actor")}</th>
                        <th>{t("reallocation.suggested")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.decisions.map((d) => (
                        <tr key={String(d.id)}>
                          <td>{String(d.id)}</td>
                          <td>{String(d.decision_type)}</td>
                          <td>{String(d.actor ?? "—")}</td>
                          <td>{String(d.approved_quantity ?? "—")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ) : null}

              {detail && detail.patches.length > 0 ? (
                <section className="outbound-page__items">
                  <h4>{t("reallocation.patches")}</h4>
                  <ul>
                    {detail.patches.map((p) => (
                      <li key={String(p.id)}>
                        {t("reallocation.patchSetId")}: {String(p.id)} · {translateCode(t, "common.status", p.status ?? "")}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {lastPatchSetId != null ? (
                <p className="import-page__notice">
                  {t("reallocation.lastPatchSet")}: #{lastPatchSetId}
                </p>
              ) : null}

              <section className="outbound-page__items">
                <h4>{t("reallocation.events")}</h4>
                <ul className="erp-sync-events">
                  {(detail?.events ?? []).slice(0, 30).map((ev) => (
                    <li key={String(ev.id)}>
                      {String(ev.created_at)} · {String(ev.event_type)} · {String(ev.message ?? "")}
                    </li>
                  ))}
                </ul>
              </section>

              <section className="outbound-page__meta">
                <p className="muted">
                  {t("reallocation.actor")}: {actor || "—"}
                </p>
                <label>
                  {t("reallocation.partialQty")}
                  <input
                    value={partialQtyInput}
                    onChange={(e) => setPartialQtyInput(e.target.value)}
                    inputMode="numeric"
                  />
                </label>
                <label>
                  {t("reallocation.rejectReason")}
                  <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
                </label>
                <label>
                  {t("reallocation.shortageReason")}
                  <input value={shortageReason} onChange={(e) => setShortageReason(e.target.value)} />
                </label>
              </section>

              <div className="outbound-page__actions">
                <button type="button" disabled={busy} onClick={() => void runPreview()}>
                  {t("reallocation.preview")}
                </button>
                <button type="button" disabled={busy} onClick={() => void runApproveRecommended()}>
                  {t("reallocation.approveRecommended")}
                </button>
                <button type="button" disabled={busy} onClick={() => void runApprovePartial()}>
                  {t("reallocation.approvePartial")}
                </button>
                <button type="button" disabled={busy} onClick={() => void runReject()}>
                  {t("reallocation.reject")}
                </button>
                <button type="button" disabled={busy} onClick={() => void runAcceptShortage()}>
                  {t("reallocation.acceptShortage")}
                </button>
                <button type="button" disabled={busy} onClick={() => void runApply()}>
                  {t("reallocation.apply")}
                </button>
              </div>
            </>
          ) : (
            <p className="muted">{t("reallocation.selectRequest")}</p>
          )}
        </main>
      </div>
    </div>
  );
}
