import { useCallback, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  WaveCandidateOrder,
  WaveDetail,
  WavePreviewResult,
  WaveType,
} from "../services/wave/waveTypes.js";
import type { IpcResult } from "../shared/ipc.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import { getWarehouseMapClient, userFacingError, type WarehouseMapClient } from "./wmsApiClient.js";

interface WavePickingPageProps {
  client?: WarehouseMapClient;
}

const WAVE_TYPES: WaveType[] = ["batch", "cluster", "manual"];

function overlapSummary(orders: WaveCandidateOrder[]) {
  const locMap = new Map<number, number>();
  const prodMap = new Map<number, number>();
  for (const o of orders) {
    for (const id of o.locationIds) locMap.set(id, (locMap.get(id) ?? 0) + 1);
    for (const id of o.productIds) prodMap.set(id, (prodMap.get(id) ?? 0) + 1);
  }
  return {
    sharedLocations: [...locMap.values()].filter((c) => c > 1).length,
    sharedProducts: [...prodMap.values()].filter((c) => c > 1).length,
  };
}

export function WavePickingPage({ client }: WavePickingPageProps) {
  const { t } = useTranslation();
  const { operatorId, operatorName } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const [warehouseIdInput, setWarehouseIdInput] = useState("1");
  const [waveType, setWaveType] = useState<WaveType>("batch");
  const [candidates, setCandidates] = useState<WaveCandidateOrder[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<number>>(new Set());
  const [preview, setPreview] = useState<WavePreviewResult | null>(null);
  const [waveRows, setWaveRows] = useState<Array<Record<string, unknown>>>([]);
  const [detail, setDetail] = useState<WaveDetail | null>(null);
  const [selectedWaveId, setSelectedWaveId] = useState<number | null>(null);

  const [deviceId, setDeviceId] = useState("desktop-1");
  const [cancelReason, setCancelReason] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const showError = useCallback((result: Extract<IpcResult<unknown>, { ok: false }>) => {
    setError(userFacingError(result) || result.error.message);
  }, []);

  const warehouseId = () => {
    const id = Number(warehouseIdInput);
    if (!Number.isInteger(id) || id < 1) return null;
    return id;
  };

  const loadCandidates = async () => {
    const wid = warehouseId();
    if (wid == null) {
      setError(t("wavePicking.invalidWarehouse"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setPreview(null);
    try {
      const res = await api.waveCandidates?.({ warehouseId: wid, strategyCode: "MANUAL" });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      const rows = res.data as WaveCandidateOrder[];
      setCandidates(rows);
      setSelectedOrderIds(new Set(rows.filter((r) => r.eligible).map((r) => r.orderId)));
      setNotice(t("wavePicking.candidatesLoaded", { count: rows.length }));
    } finally {
      setBusy(false);
    }
  };

  const loadWaveList = useCallback(async () => {
    const wid = Number(warehouseIdInput);
    const res = await api.wavePage?.({
      ...(Number.isInteger(wid) && wid > 0 ? { warehouseId: wid } : {}),
      limit: 50,
    });
    if (!res) return;
    if (!res.ok) {
      showError(res);
      return;
    }
    setWaveRows(res.data.rows);
  }, [api, showError, warehouseIdInput]);

  const loadDetail = useCallback(
    async (waveId: number) => {
      const res = await api.waveDetail?.(waveId);
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setDetail(res.data);
      setSelectedWaveId(waveId);
    },
    [api, showError],
  );

  const toggleOrder = (orderId: number) => {
    setSelectedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
    setPreview(null);
  };

  const runPreview = async () => {
    const wid = warehouseId();
    if (wid == null) {
      setError(t("wavePicking.invalidWarehouse"));
      return;
    }
    const orderIds = [...selectedOrderIds];
    if (orderIds.length < 1) {
      setError(t("wavePicking.selectOneOrder"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.wavePreview?.({ warehouseId: wid, orderIds, waveType, strategyCode: "MANUAL" });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setPreview(res.data as WavePreviewResult);
    } finally {
      setBusy(false);
    }
  };

  const commitWave = async () => {
    const wid = warehouseId();
    if (wid == null) {
      setError(t("wavePicking.invalidWarehouse"));
      return;
    }
    const orderIds = [...selectedOrderIds];
    if (orderIds.length < 1) {
      setError(t("wavePicking.selectOneOrder"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.waveCreate?.({
        warehouseId: wid,
        orderIds,
        waveType,
        strategyCode: "MANUAL",
        actor: operatorId,
        source: "wave_create",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("wavePicking.createOk", { waveNo: res.data.waveNo }));
      setPreview(null);
      await loadWaveList();
      await loadDetail(res.data.waveId);
    } finally {
      setBusy(false);
    }
  };

  const waveAction = async (action: "release" | "assign" | "start" | "pause" | "resume" | "cancel" | "complete") => {
    if (selectedWaveId == null) return;
    setBusy(true);
    setError(null);
    try {
      let res: IpcResult<unknown> | undefined;
      const actor = operatorId;
      switch (action) {
        case "release":
          res = await api.waveRelease?.({ waveId: selectedWaveId, actor });
          if (res?.ok) setNotice(t("wavePicking.releaseOk"));
          break;
        case "assign":
          res = await api.waveAssign?.({
            waveId: selectedWaveId,
            operatorId,
            operatorName: operatorName.trim() || t("wavePicking.defaultOperator"),
            deviceId,
            actor,
          });
          if (res?.ok) setNotice(t("wavePicking.assignOk"));
          break;
        case "start":
          res = await api.waveStart?.({ waveId: selectedWaveId, actor });
          if (res?.ok) setNotice(t("wavePicking.startOk"));
          break;
        case "pause":
          res = await api.wavePause?.({ waveId: selectedWaveId, actor });
          if (res?.ok) setNotice(t("wavePicking.pauseOk"));
          break;
        case "resume":
          res = await api.waveResume?.({ waveId: selectedWaveId, actor });
          if (res?.ok) setNotice(t("wavePicking.resumeOk"));
          break;
        case "cancel":
          res = await api.waveCancel?.({
            waveId: selectedWaveId,
            actor,
            ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
          });
          if (res?.ok) setNotice(t("wavePicking.cancelOk"));
          break;
        case "complete":
          res = await api.waveComplete?.({ waveId: selectedWaveId, actor });
          if (res?.ok) setNotice(t("wavePicking.completeOk"));
          break;
      }
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      await loadDetail(selectedWaveId);
      await loadWaveList();
    } finally {
      setBusy(false);
    }
  };

  const overlap = preview ? overlapSummary(preview.orders) : null;
  const completedStops = detail?.stops.filter((s) => s.status === "completed").length ?? 0;
  const totalStops = detail?.stops.length ?? 0;

  return (
    <div className="outbound-page">
      <header className="outbound-page__toolbar">
        <h2>{t("wavePicking.title")}</h2>
        <p className="muted">{t("wavePicking.subtitle")}</p>
      </header>

      <FeedbackStack error={error} notice={notice} />

      <section className="outbound-page__add">
        <h3>{t("wavePicking.planning")}</h3>
        <div className="outbound-page__row">
          <label>
            {t("wavePicking.warehouseId")}
            <input
              value={warehouseIdInput}
              onChange={(e) => setWarehouseIdInput(e.target.value)}
              inputMode="numeric"
            />
          </label>
          <label>
            {t("wavePicking.waveType")}
            <select value={waveType} onChange={(e) => setWaveType(e.target.value as WaveType)}>
              {WAVE_TYPES.map((wt) => (
                <option key={wt} value={wt}>
                  {t(`wavePicking.types.${wt}`)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" disabled={busy} onClick={() => void loadCandidates()}>
            {t("wavePicking.loadCandidates")}
          </button>
          <button type="button" disabled={busy} onClick={() => void runPreview()}>
            {t("wavePicking.preview")}
          </button>
          <button type="button" disabled={busy} onClick={() => void commitWave()}>
            {t("wavePicking.commit")}
          </button>
        </div>

        {candidates.length > 0 ? (
          <div className="outbound-page__items">
            <h4>{t("wavePicking.selectOrders")}</h4>
            <table className="import-page__table">
              <thead>
                <tr>
                  <th />
                  <th>{t("wavePicking.orderNo")}</th>
                  <th>{t("wavePicking.routeNo")}</th>
                  <th>{t("wavePicking.stops")}</th>
                  <th>{t("wavePicking.lineCount")}</th>
                  <th>{t("wavePicking.totalQty")}</th>
                  <th>{t("wavePicking.eligible")}</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c) => (
                  <tr key={c.orderId}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedOrderIds.has(c.orderId)}
                        disabled={!c.eligible}
                        onChange={() => toggleOrder(c.orderId)}
                      />
                    </td>
                    <td>{c.orderNo}</td>
                    <td>{c.routeNo}</td>
                    <td>{c.stopCount}</td>
                    <td>{c.lineCount}</td>
                    <td>{c.totalQuantity}</td>
                    <td>{c.eligible ? t("wavePicking.yes") : c.hardFailures.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">{t("wavePicking.noCandidates")}</p>
        )}

        {preview ? (
          <div className="outbound-page__items">
            <h4>{t("wavePicking.previewTitle")}</h4>
            <ul>
              <li>
                {t("wavePicking.stopCount")}: {preview.totals.stopCount}
              </li>
              <li>
                {t("wavePicking.estimatedSavings")}: {preview.totals.estimatedStopSavings}
              </li>
              {overlap ? (
                <>
                  <li>
                    {t("wavePicking.locationOverlap")}: {overlap.sharedLocations}
                  </li>
                  <li>
                    {t("wavePicking.productOverlap")}: {overlap.sharedProducts}
                  </li>
                </>
              ) : null}
              <li>
                {t("wavePicking.orderCount")}: {preview.totals.orderCount}
              </li>
              <li>
                {t("wavePicking.totalQty")}: {preview.totals.totalQuantity}
              </li>
            </ul>
            {preview.warnings.length > 0 ? (
              <>
                <h5>{t("wavePicking.warnings")}</h5>
                <ul>
                  {preview.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </>
            ) : null}
            <h5>{t("wavePicking.orderList")}</h5>
            <ul>
              {preview.orders.map((o) => (
                <li key={o.orderId}>
                  {o.orderNo} · {o.routeNo} · {o.lineCount} lines · {o.totalQuantity} qty
                </li>
              ))}
            </ul>
            <h5>{t("wavePicking.stops")}</h5>
            <table className="import-page__table">
              <thead>
                <tr>
                  <th>{t("wavePicking.sequence")}</th>
                  <th>{t("wavePicking.location")}</th>
                  <th>{t("wavePicking.orderCount")}</th>
                  <th>{t("wavePicking.items")}</th>
                  <th>{t("wavePicking.totalQty")}</th>
                </tr>
              </thead>
              <tbody>
                {preview.stops.map((s) => (
                  <tr key={s.sequenceNo}>
                    <td>{s.sequenceNo}</td>
                    <td>{s.locationCode ?? "-"}</td>
                    <td>{s.orderCount}</td>
                    <td>{s.itemCount}</td>
                    <td>{s.totalQuantity}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <div className="outbound-page__body">
        <aside className="outbound-page__list" aria-label={t("wavePicking.waveList")}>
          <div className="outbound-page__actions">
            <button type="button" disabled={busy} onClick={() => void loadWaveList()}>
              {t("wavePicking.refreshWaves")}
            </button>
          </div>
          {waveRows.length === 0 ? (
            <p className="muted">{t("wavePicking.noWaves")}</p>
          ) : (
            <ul>
              {waveRows.map((w) => (
                <li key={String(w.id)}>
                  <button
                    type="button"
                    className={selectedWaveId === Number(w.id) ? "is-active" : undefined}
                    onClick={() => void loadDetail(Number(w.id))}
                  >
                    {String(w.wave_no)} · {translateCode(t, "wavePicking.types", w.wave_type)} ·{" "}
                    {translateCode(t, "common.status", w.status)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <main className="outbound-page__detail">
          {detail ? (
            <>
              <section className="outbound-page__meta">
                <h3>{t("wavePicking.detailTitle")}</h3>
                <div>
                  <strong>{String(detail.wave.wave_no)}</strong>
                </div>
                <div>
                  {t("wavePicking.type")}: {String(detail.wave.wave_type)}
                </div>
                <div>
                  {t("wavePicking.status")}: {translateCode(t, "common.status", detail.wave.status)}
                </div>
                <div>
                  {t("wavePicking.orderCount")}: {detail.orders.length}
                </div>
                <div>
                  {t("wavePicking.stopProgress")}: {completedStops}/{totalStops}
                </div>
              </section>

              <section className="outbound-page__items">
                <h4>{t("wavePicking.ordersProgress")}</h4>
                <table className="import-page__table">
                  <thead>
                    <tr>
                      <th>{t("wavePicking.orderNo")}</th>
                      <th>{t("wavePicking.status")}</th>
                      <th>{t("wavePicking.routeNo")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.orders.map((o) => (
                      <tr key={String(o.id)}>
                        <td>{String(o.order_no)}</td>
                        <td>{translateCode(t, "common.status", o.status ?? o.order_status)}</td>
                        <td>{String(o.route_id ?? "-")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <section className="outbound-page__items">
                <h4>{t("wavePicking.stops")}</h4>
                <table className="import-page__table">
                  <thead>
                    <tr>
                      <th>{t("wavePicking.sequence")}</th>
                      <th>{t("wavePicking.location")}</th>
                      <th>{t("wavePicking.status")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.stops.map((s) => (
                      <tr key={String(s.id)}>
                        <td>{String(s.sequence_no)}</td>
                        <td>{String(s.location_code_snapshot ?? "-")}</td>
                        <td>{translateCode(t, "common.status", s.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              {detail.pools.length > 0 ? (
                <section className="outbound-page__items">
                  <h4>{t("wavePicking.pools")}</h4>
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>{t("wavePicking.product")}</th>
                        <th>{t("wavePicking.picked")}</th>
                        <th>{t("wavePicking.sorted")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.pools.map((p) => (
                        <tr key={String(p.id)}>
                          <td>{String(p.id)}</td>
                          <td>{String(p.product_id)}</td>
                          <td>{String(p.picked_total)}</td>
                          <td>{String(p.sorted_total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ) : null}

              {detail.containers.length > 0 ? (
                <section className="outbound-page__items">
                  <h4>{t("wavePicking.containers")}</h4>
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>{t("wavePicking.containerCode")}</th>
                        <th>{t("wavePicking.orderNo")}</th>
                        <th>{t("wavePicking.status")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.containers.map((c) => (
                        <tr key={String(c.id)}>
                          <td>{String(c.container_code)}</td>
                          <td>{String(c.outbound_order_id)}</td>
                          <td>{translateCode(t, "common.status", c.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ) : null}

              <section className="outbound-page__items">
                <h4>{t("wavePicking.events")}</h4>
                <ul className="erp-sync-events">
                  {detail.events.slice(0, 20).map((ev) => (
                    <li key={String(ev.id)}>
                      {String(ev.created_at)} · {String(ev.event_type)} · {String(ev.message ?? "")}
                    </li>
                  ))}
                </ul>
              </section>

              <section className="outbound-page__meta">
                <h4>{t("wavePicking.assign")}</h4>
                <p className="muted">
                  {t("wavePicking.operatorName")}: {operatorName || operatorId || "—"}
                </p>
                <label>
                  {t("wavePicking.deviceId")}
                  <input value={deviceId} onChange={(e) => setDeviceId(e.target.value)} />
                </label>
                <label>
                  {t("wavePicking.cancelReason")}
                  <input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                </label>
              </section>

              <div className="outbound-page__actions">
                <button type="button" disabled={busy} onClick={() => void waveAction("release")}>
                  {t("wavePicking.release")}
                </button>
                <button type="button" disabled={busy} onClick={() => void waveAction("assign")}>
                  {t("wavePicking.assign")}
                </button>
                <button type="button" disabled={busy} onClick={() => void waveAction("start")}>
                  {t("wavePicking.start")}
                </button>
                <button type="button" disabled={busy} onClick={() => void waveAction("pause")}>
                  {t("wavePicking.pause")}
                </button>
                <button type="button" disabled={busy} onClick={() => void waveAction("resume")}>
                  {t("wavePicking.resume")}
                </button>
                <button type="button" disabled={busy} onClick={() => void waveAction("cancel")}>
                  {t("wavePicking.cancel")}
                </button>
                <button type="button" disabled={busy} onClick={() => void waveAction("complete")}>
                  {t("wavePicking.complete")}
                </button>
              </div>
            </>
          ) : (
            <p className="muted">{t("wavePicking.selectWave")}</p>
          )}
        </main>
      </div>
    </div>
  );
}
