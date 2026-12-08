import { useCallback, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type { WaveDetail } from "../services/wave/waveTypes.js";
import type { IpcResult } from "../shared/ipc.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import { getWarehouseMapClient, userFacingError, type WarehouseMapClient } from "./wmsApiClient.js";

interface PdaWavePickingPageProps {
  client?: WarehouseMapClient;
  initialWaveId?: number | null;
}

type Phase = "location" | "product" | "pick" | "sort" | "container";

interface OrderBreakdownRow {
  itemId: number;
  orderId: number;
  remaining: number;
  batchNo: string | null;
}

function newClientEventId(): string {
  return `ce-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function waveTypeOf(detail: WaveDetail | null): string {
  return detail ? String(detail.wave.wave_type) : "";
}

export function PdaWavePickingPage({ client, initialWaveId }: PdaWavePickingPageProps) {
  const { t } = useTranslation();
  const { operatorId, operatorName } = useOperatorIdentity();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const [waveIdInput, setWaveIdInput] = useState(initialWaveId ? String(initialWaveId) : "");
  const [detail, setDetail] = useState<WaveDetail | null>(null);
  const [phase, setPhase] = useState<Phase>("location");
  const [scanValue, setScanValue] = useState("");
  const [qty, setQty] = useState("1");
  const [poolIdInput, setPoolIdInput] = useState("");
  const [sortItemId, setSortItemId] = useState<number | null>(null);
  const [matchedItemIds, setMatchedItemIds] = useState<number[]>([]);
  const [orderBreakdown, setOrderBreakdown] = useState<OrderBreakdownRow[]>([]);
  const [demandTotal, setDemandTotal] = useState<number | null>(null);
  const [containerId, setContainerId] = useState<number | null>(null);

  const [deviceId] = useState(() => `pda-${typeof window !== "undefined" ? "local" : "node"}`);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const showError = useCallback((result: Extract<IpcResult<unknown>, { ok: false }>) => {
    setError(userFacingError(result) || result.error.message);
  }, []);

  const meta = () => ({
    clientEventId: newClientEventId(),
    deviceId,
    operatorId,
    operatorName,
    inputMethod: "scan" as const,
  });

  const reload = useCallback(
    async (waveId: number) => {
      const res = await api.waveDetail?.(waveId);
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setDetail(res.data);
    },
    [api, showError],
  );

  const loadWave = async () => {
    const id = Number(waveIdInput);
    if (!Number.isInteger(id) || id < 1) {
      setError(t("pdaWavePicking.invalidWaveId"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await reload(id);
      setPhase("location");
      setMatchedItemIds([]);
      setOrderBreakdown([]);
      setDemandTotal(null);
      setContainerId(null);
      setNotice(t("pdaWavePicking.waveLoaded"));
    } finally {
      setBusy(false);
    }
  };

  const wt = waveTypeOf(detail);
  const isBatchLike = wt === "batch" || wt === "manual";
  const isCluster = wt === "cluster";

  const modeBanner = () => {
    if (isCluster) return t("pdaWavePicking.modeCluster");
    if (wt === "manual") return t("pdaWavePicking.modeManual");
    return t("pdaWavePicking.modeBatch");
  };

  const currentStop = detail?.current_stop ?? null;
  const stopItems =
    detail && currentStop
      ? detail.items.filter((i) => Number(i.wave_stop_id) === Number(currentStop.id))
      : [];

  const onScanSubmit = async () => {
    if (!detail) return;
    const waveId = Number(detail.wave.id);
    const value = scanValue.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (phase === "location") {
        const res = await api.waveScanLocation?.({ waveId, scannedValue: value, ...meta() });
        if (!res) return;
        if (!res.ok) {
          showError(res);
          return;
        }
        const data = res.data as Record<string, unknown>;
        if (data.accepted) {
          setNotice(t("pdaWavePicking.locationOk"));
          setPhase("product");
        } else {
          setError(String(data.errorCode ?? t("pdaWavePicking.locationFail")));
        }
      } else if (phase === "product") {
        const res = await api.waveScanProduct?.({ waveId, scannedValue: value, ...meta() });
        if (!res) return;
        if (!res.ok) {
          showError(res);
          return;
        }
        const data = res.data as Record<string, unknown>;
        if (data.accepted) {
          const ids = Array.isArray(data.matchedItemIds)
            ? data.matchedItemIds.map((id) => Number(id))
            : [];
          const breakdown = Array.isArray(data.orderBreakdown)
            ? (data.orderBreakdown as OrderBreakdownRow[])
            : [];
          setMatchedItemIds(ids);
          setOrderBreakdown(breakdown);
          setDemandTotal(typeof data.waveDemandTotal === "number" ? data.waveDemandTotal : null);
          setSortItemId(breakdown[0]?.itemId ?? ids[0] ?? null);
          setQty(String(data.waveDemandTotal ?? "1"));
          setNotice(t("pdaWavePicking.productOk"));
          if (isCluster) setPhase("container");
          else setPhase("pick");
        } else {
          setError(String(data.errorCode ?? t("pdaWavePicking.productFail")));
        }
      } else if (phase === "container") {
        const res = await api.waveScanContainer?.({
          waveId,
          scannedValue: value,
          outboundOrderId: orderBreakdown[0]?.orderId ?? null,
          ...meta(),
        });
        if (!res) return;
        if (!res.ok) {
          showError(res);
          return;
        }
        const data = res.data as Record<string, unknown>;
        if (data.accepted) {
          setContainerId(Number(data.containerId));
          setNotice(t("pdaWavePicking.containerOk"));
          setPhase("pick");
        } else {
          setError(String(data.errorCode ?? t("pdaWavePicking.containerFail")));
        }
      }
      setScanValue("");
      await reload(waveId);
    } finally {
      setBusy(false);
    }
  };

  const onConfirmPick = async () => {
    if (!detail) return;
    const waveId = Number(detail.wave.id);
    const quantity = Number(qty);
    if (!Number.isInteger(quantity) || quantity < 1) {
      setError(t("pdaWavePicking.invalidQty"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.waveConfirmPick?.({
        waveId,
        quantity,
        ...(matchedItemIds.length ? { itemIds: matchedItemIds } : {}),
        ...(isCluster && containerId != null ? { containerId } : {}),
        ...meta(),
        inputMethod: "manual",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      const data = res.data as Record<string, unknown>;
      if (data.accepted) {
        if (isBatchLike && data.poolId != null) {
          setPoolIdInput(String(data.poolId));
          setNotice(t("pdaWavePicking.pickOk"));
          setPhase("sort");
        } else {
          setNotice(t("pdaWavePicking.pickOkCluster"));
          setPhase("product");
        }
      } else {
        setError(String(data.errorCode ?? t("pdaWavePicking.pickFail")));
      }
      await reload(waveId);
    } finally {
      setBusy(false);
    }
  };

  const onConfirmSort = async () => {
    if (!detail || sortItemId == null) return;
    const waveId = Number(detail.wave.id);
    const poolId = Number(poolIdInput);
    const quantity = Number(qty);
    if (!Number.isInteger(poolId) || poolId < 1) {
      setError(t("pdaWavePicking.invalidPool"));
      return;
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      setError(t("pdaWavePicking.invalidQty"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.waveConfirmSort?.({
        waveId,
        poolId,
        waveItemId: sortItemId,
        quantity,
        clientEventId: newClientEventId(),
        deviceId,
        operatorId,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("pdaWavePicking.sortOk"));
      setPhase("product");
      await reload(waveId);
    } finally {
      setBusy(false);
    }
  };

  const onCompleteStop = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await api.waveCompleteStop?.({
        waveId: Number(detail.wave.id),
        actor: operatorId,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setPhase("location");
      setMatchedItemIds([]);
      setOrderBreakdown([]);
      setContainerId(null);
      setNotice(t("pdaWavePicking.stopOk"));
      await reload(Number(detail.wave.id));
    } finally {
      setBusy(false);
    }
  };

  const onCompleteWave = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await api.waveComplete?.({ waveId: Number(detail.wave.id), actor: operatorId });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("pdaWavePicking.waveCompleteOk"));
      await reload(Number(detail.wave.id));
    } finally {
      setBusy(false);
    }
  };

  const scanPlaceholder = () => {
    if (phase === "location") return t("pdaWavePicking.scanLocation");
    if (phase === "product") return t("pdaWavePicking.scanProduct");
    if (phase === "container") return t("pdaWavePicking.scanContainer");
    return "";
  };

  const pickHint = isCluster ? t("pdaWavePicking.clusterPickHint") : t("pdaWavePicking.batchPickHint");

  return (
    <div className="pda-picking">
      <header className="pda-picking__header">
        <h1>{t("pdaWavePicking.title")}</h1>
        <p>{t("pdaWavePicking.subtitle")}</p>
      </header>

      <section className="pda-picking__load">
        <input
          className="pda-picking__input"
          value={waveIdInput}
          onChange={(e) => setWaveIdInput(e.target.value)}
          placeholder={t("pdaWavePicking.waveId")}
        />
        <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void loadWave()}>
          {t("pdaWavePicking.load")}
        </button>
      </section>

      {error ? (
        <div className="pda-picking__error" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? <div className="pda-picking__notice">{notice}</div> : null}

      {detail ? (
        <>
          <section className="pda-picking__status">
            <div className="pda-picking__notice">{modeBanner()}</div>
            <div>
              <strong>{String(detail.wave.wave_no)}</strong>
            </div>
            <div>
              {t("pdaWavePicking.waveType")}: {String(detail.wave.wave_type)}
            </div>
            <div>
              {t("pdaWavePicking.status")}: {translateCode(t, "common.status", detail.wave.status)}
            </div>
            <div>
              {t("pdaWavePicking.currentLocation")}:{" "}
              {currentStop ? String(currentStop.location_code_snapshot ?? "-") : "-"}
            </div>
            <div>
              {t("pdaWavePicking.phase")}: {t(`pdaWavePicking.phases.${phase}`)}
            </div>
            {demandTotal != null ? (
              <div>
                {t("pdaWavePicking.demandTotal")}: {demandTotal}
              </div>
            ) : null}
          </section>

          {orderBreakdown.length > 0 ? (
            <section className="pda-picking__items">
              <h2>{t("pdaWavePicking.orderBreakdown")}</h2>
              <ul>
                {orderBreakdown.map((row) => (
                  <li key={row.itemId}>
                    {t("pdaWavePicking.orderLine", {
                      orderId: row.orderId,
                      remaining: row.remaining,
                      batch: row.batchNo ?? "-",
                    })}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {phase === "location" || phase === "product" || phase === "container" ? (
            <section className="pda-picking__scan">
              <input
                className="pda-picking__input pda-picking__input--scan"
                value={scanValue}
                disabled={busy}
                onChange={(e) => setScanValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void onScanSubmit();
                  }
                }}
                placeholder={scanPlaceholder()}
                autoFocus
              />
              <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void onScanSubmit()}>
                {t("pdaWavePicking.submitScan")}
              </button>
            </section>
          ) : null}

          {phase === "pick" ? (
            <section className="pda-picking__scan">
              <p>{pickHint}</p>
              <input
                className="pda-picking__input"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                inputMode="numeric"
                placeholder={t("pdaWavePicking.enterQty")}
              />
              <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void onConfirmPick()}>
                {t("pdaWavePicking.confirmPick")}
              </button>
            </section>
          ) : null}

          {phase === "sort" ? (
            <section className="pda-picking__scan">
              <p>{t("pdaWavePicking.sortHint")}</p>
              <input
                className="pda-picking__input"
                value={poolIdInput}
                onChange={(e) => setPoolIdInput(e.target.value)}
                placeholder={t("pdaWavePicking.poolId")}
              />
              <select
                className="pda-picking__input"
                value={sortItemId ?? ""}
                onChange={(e) => setSortItemId(Number(e.target.value))}
              >
                {orderBreakdown.map((row) => (
                  <option key={row.itemId} value={row.itemId}>
                    {t("pdaWavePicking.sortOption", { orderId: row.orderId, itemId: row.itemId })}
                  </option>
                ))}
              </select>
              <input
                className="pda-picking__input"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                inputMode="numeric"
                placeholder={t("pdaWavePicking.sortQty")}
              />
              <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void onConfirmSort()}>
                {t("pdaWavePicking.confirmSort")}
              </button>
            </section>
          ) : null}

          <section className="pda-picking__items">
            <h2>{t("pdaWavePicking.stopItems")}</h2>
            <ul>
              {stopItems.map((item) => (
                <li key={String(item.id)}>
                  <strong>{String(item.product_reference_snapshot)}</strong> ·{" "}
                  {String(item.barcode_snapshot ?? "-")} · {t("pdaWavePicking.batch")}{" "}
                  {String(item.batch_no ?? "-")} · {String(item.picked_quantity)}/{String(item.required_quantity)}
                </li>
              ))}
            </ul>
          </section>

          <section className="pda-picking__actions">
            <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void onCompleteStop()}>
              {t("pdaWavePicking.completeStop")}
            </button>
            <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void onCompleteWave()}>
              {t("pdaWavePicking.completeWave")}
            </button>
          </section>
        </>
      ) : null}
    </div>
  );
}
