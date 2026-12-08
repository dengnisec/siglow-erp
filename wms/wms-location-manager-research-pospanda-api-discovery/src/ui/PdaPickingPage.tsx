import { useCallback, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type { PickingTaskDetail } from "../services/picking/pickingTypes.js";
import type { IpcResult } from "../shared/ipc.js";
import { PickingCompleteConfirmPanel, usePickingCompleteDialog } from "./PickingCompleteConfirmPanel.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import { getWarehouseMapClient, userFacingError, type WarehouseMapClient } from "./wmsApiClient.js";

interface PdaPickingPageProps {
  client?: WarehouseMapClient;
  initialTaskId?: number | null;
}

function newClientEventId(): string {
  return `ce-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

type PdaPhase = "scan" | "quantity";

function openItemsAtStop(detail: PickingTaskDetail): Array<Record<string, unknown>> {
  const stop = detail.current_stop;
  if (!stop) return [];
  return detail.items.filter(
    (item) =>
      Number(item.picking_task_stop_id) === Number(stop.id) &&
      Number(item.picked_quantity) + Number(item.short_quantity) < Number(item.required_quantity),
  );
}

function pickingScanError(t: (key: string) => string, code: string | null | undefined): string {
  const trimmed = String(code ?? "").trim();
  if (!trimmed) return t("pdaPicking.scanFail");
  const key = `picking.errors.${trimmed}`;
  const labeled = t(key);
  return labeled !== key ? labeled : trimmed;
}

export function PdaPickingPage({ client, initialTaskId }: PdaPickingPageProps) {
  const { t } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const [taskIdInput, setTaskIdInput] = useState(initialTaskId ? String(initialTaskId) : "");
  const [detail, setDetail] = useState<PickingTaskDetail | null>(null);
  const [scanValue, setScanValue] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [qty, setQty] = useState("1");
  const { operatorId, operatorName } = useOperatorIdentity();
  const [deviceId] = useState(() => `pda-${typeof window !== "undefined" ? "local" : "node"}`);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<PdaPhase>("scan");
  const completeDialog = usePickingCompleteDialog();
  const [partialConfirm, setPartialConfirm] = useState<{
    itemId: number;
    qty: number;
    remaining: number;
    required: number;
  } | null>(null);

  const showError = useCallback((result: Extract<IpcResult<unknown>, { ok: false }>) => {
    setError(userFacingError(result) || result.error.message);
  }, []);

  const reload = useCallback(async (taskId: number): Promise<PickingTaskDetail | null> => {
    const res = await api.pickingTaskDetail?.(taskId);
    if (!res) return null;
    if (!res.ok) {
      showError(res);
      return null;
    }
    setDetail(res.data);
    return res.data;
  }, [api, showError]);

  const selectItemForQuantity = useCallback((itemId: number, fromDetail: PickingTaskDetail) => {
    setSelectedItemId(itemId);
    const item = fromDetail.items.find((i) => Number(i.id) === itemId);
    if (item) {
      const remaining =
        Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity);
      setQty(String(Math.max(1, remaining)));
    }
    setPhase("quantity");
  }, []);

  const loadTask = async () => {
    const id = Number(taskIdInput);
    if (!Number.isInteger(id) || id < 1) {
      setError(t("pdaPicking.invalidTaskId"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await reload(id);
      setPhase("scan");
      setSelectedItemId(null);
      setScanValue("");
      setQty("1");
      setNotice(t("pdaPicking.taskLoaded"));
    } finally {
      setBusy(false);
    }
  };

  const meta = () => ({
    clientEventId: newClientEventId(),
    deviceId,
    operatorId,
    operatorName,
    inputMethod: "scan" as const,
  });

  const onScanSubmit = async () => {
    if (!detail) return;
    const taskId = Number(detail.task.id);
    const value = scanValue.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const locationConfirmed = Number(detail.current_stop?.location_confirmed) === 1;

      const tryProductScan = async (
        noticeKey = "pdaPicking.productOk",
        opts?: { softFail?: boolean },
      ): Promise<boolean> => {
        const res = await api.pickingScanProduct?.({
          taskId,
          scannedValue: value,
          allowReferenceMatch: true,
          ...meta(),
        });
        if (!res) return false;
        if (!res.ok) {
          if (!opts?.softFail) showError(res);
          return false;
        }
        if (res.data.accepted && res.data.itemId != null) {
          const fresh = (await reload(taskId)) ?? detail;
          selectItemForQuantity(Number(res.data.itemId), fresh);
          setNotice(t(noticeKey));
          setScanValue("");
          return true;
        }
        if (!opts?.softFail && res.data.errorCode) {
          setError(pickingScanError(t, String(res.data.errorCode)));
          setScanValue("");
          return true;
        }
        return false;
      };

      if (locationConfirmed) {
        const res = await api.pickingScanProduct?.({
          taskId,
          scannedValue: value,
          allowReferenceMatch: true,
          ...meta(),
        });
        if (!res) return;
        if (!res.ok) {
          showError(res);
          return;
        }
        if (res.data.accepted && res.data.itemId != null) {
          const fresh = (await reload(taskId)) ?? detail;
          selectItemForQuantity(Number(res.data.itemId), fresh);
          setNotice(t("pdaPicking.productOk"));
          setScanValue("");
          return;
        }
        setError(pickingScanError(t, String(res.data.errorCode ?? "")));
        setScanValue("");
        return;
      }

      const locRes = await api.pickingScanLocation?.({
        taskId,
        scannedValue: value,
        ...meta(),
      });
      if (!locRes) return;
      if (!locRes.ok) {
        showError(locRes);
        return;
      }

      if (locRes.data.accepted) {
        const fresh = (await reload(taskId)) ?? detail;
        if (locRes.data.itemId != null) {
          selectItemForQuantity(Number(locRes.data.itemId), fresh);
          setNotice(t("pdaPicking.scanOk"));
          setScanValue("");
          return;
        }
        const noticeKey =
          locRes.data.matchedBy === "product" ? "pdaPicking.scanOk" : "pdaPicking.locationOk";
        const open = openItemsAtStop(fresh);
        if (open.length === 1) {
          selectItemForQuantity(Number(open[0]!.id), fresh);
          setNotice(t(noticeKey));
          setScanValue("");
          return;
        }
        setNotice(t(noticeKey));
        setScanValue("");
        return;
      }

      if (await tryProductScan("pdaPicking.scanOk", { softFail: true })) return;

      setError(pickingScanError(t, String(locRes.data.errorCode ?? "")));
      setScanValue("");
    } finally {
      setBusy(false);
    }
  };

  const applyPickOutcome = (data: Record<string, unknown>) => {
    if (data.stopAdvanced === true) {
      setPhase("scan");
      setSelectedItemId(null);
      setScanValue("");
      setQty("1");
      setPartialConfirm(null);
      setNotice(
        data.done === true ? t("pdaPicking.routeComplete") : t("pdaPicking.stopAdvanced"),
      );
      return;
    }
    if (Number(data.remaining) === 0) {
      setPhase("scan");
      setSelectedItemId(null);
      setQty("1");
      setPartialConfirm(null);
      setNotice(t("pdaPicking.lineComplete"));
    }
  };

  const finalizePick = async (pickQty: number, shortQty: number) => {
    if (!detail || selectedItemId == null) return;
    const taskId = Number(detail.task.id);
    setBusy(true);
    setError(null);
    try {
      const pickRes = await api.pickingConfirmQuantity?.({
        taskId,
        itemId: selectedItemId,
        quantity: pickQty,
        confirmationMethod: "manual",
        ...meta(),
        inputMethod: "manual",
      });
      if (!pickRes?.ok) {
        showError(pickRes!);
        return;
      }
      if (!pickRes.data.accepted) {
        setError(String(pickRes.data.errorCode ?? t("pdaPicking.qtyFail")));
        return;
      }

      let outcome: Record<string, unknown> = pickRes.data;
      if (shortQty > 0) {
        const shortRes = await api.pickingReportShort?.({
          taskId,
          itemId: selectedItemId,
          shortQuantity: shortQty,
          reasonCode: "insufficient_stock",
          remark: "pda partial short",
          ...meta(),
          inputMethod: "manual",
        });
        if (!shortRes?.ok) {
          showError(shortRes!);
          return;
        }
        outcome = shortRes.data;
      }

      setPartialConfirm(null);
      setNotice(
        shortQty > 0
          ? t("pdaPicking.partialOk", { qty: pickQty, short: shortQty })
          : t("pdaPicking.qtyOk", { qty: pickQty }),
      );
      await reload(taskId);
      applyPickOutcome(outcome);
    } finally {
      setBusy(false);
    }
  };

  const onConfirmQty = async () => {
    if (!detail || selectedItemId == null) return;
    const quantity = Number(qty);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      setError(t("pdaPicking.invalidQty"));
      return;
    }
    const item = detail.items.find((i) => Number(i.id) === selectedItemId);
    if (!item) return;
    const remaining =
      Number(item.required_quantity) - Number(item.picked_quantity) - Number(item.short_quantity);
    if (quantity > remaining) {
      setError(t("pdaPicking.qtyOverRemaining", { remaining: String(remaining) }));
      return;
    }
    if (quantity < remaining) {
      setPartialConfirm({
        itemId: selectedItemId,
        qty: quantity,
        remaining,
        required: Number(item.required_quantity),
      });
      return;
    }
    await finalizePick(quantity, 0);
  };

  const onConfirmPartial = async () => {
    if (!partialConfirm) return;
    const shortQty = partialConfirm.remaining - partialConfirm.qty;
    await finalizePick(partialConfirm.qty, shortQty);
  };

  const onShort = async () => {
    if (!detail || selectedItemId == null) return;
    const shortQuantity = Number(qty);
    if (!Number.isInteger(shortQuantity) || shortQuantity <= 0) {
      setError(t("pdaPicking.invalidQty"));
      return;
    }
    setBusy(true);
    try {
      const res = await api.pickingReportShort?.({
        taskId: Number(detail.task.id),
        itemId: selectedItemId,
        shortQuantity,
        reasonCode: "insufficient_stock",
        remark: "pda short",
        ...meta(),
        inputMethod: "manual",
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("pdaPicking.shortOk"));
      await reload(Number(detail.task.id));
      applyPickOutcome(res.data);
    } finally {
      setBusy(false);
    }
  };

  const onCompleteTask = async () => {
    if (!detail) return;
    const taskId = Number(detail.task.id);
    setBusy(true);
    try {
      const fresh = await api.pickingTaskDetail?.(taskId);
      if (!fresh?.ok) {
        if (fresh) showError(fresh);
        return;
      }
      setDetail(fresh.data);
      const status = String(fresh.data.task.status);
      if (!["in_progress", "paused"].includes(status)) {
        completeDialog.closeDialog();
        showError({
          ok: false,
          error: {
            code: "VALIDATION_ERROR",
            message:
              status === "assigned" || status === "created"
                ? "TASK_NOT_STARTED"
                : status === "stale" || status === "conflict"
                  ? "TASK_STALE"
                  : status === "completed" || status === "completed_with_shortage"
                    ? "TASK_ALREADY_COMPLETED"
                    : "TASK_NOT_COMPLETABLE",
          },
        });
        return;
      }
      const res = await api.pickingTaskComplete?.({
        taskId,
        actor: operatorId,
        deviceId: String(fresh.data.task.assigned_device_id ?? "").trim() || null,
        recordRemainingAsShortage: true,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      completeDialog.closeDialog();
      const shortageCount = res.data.shortageItems?.length ?? 0;
      setNotice(
        t("outboundCore.picking.completeOk", {
          status: translateCode(t, "common.status", res.data.status),
          shortage: shortageCount > 0 ? t("outboundCore.picking.shortageRecorded", { count: shortageCount }) : "",
        }),
      );
      await reload(Number(detail.task.id));
    } finally {
      setBusy(false);
    }
  };

  const taskFinished = detail
    ? ["completed", "completed_with_shortage"].includes(String(detail.task.status))
    : false;

  const currentStop = detail?.current_stop;
  const stopItems =
    detail && currentStop
      ? detail.items.filter((i) => Number(i.picking_task_stop_id) === Number(currentStop.id))
      : [];
  const pickProgress = useMemo(() => {
    const rows = detail?.items ?? [];
    let required = 0;
    let picked = 0;
    let short = 0;
    for (const item of rows) {
      required += Number(item.required_quantity ?? 0);
      picked += Number(item.picked_quantity ?? 0);
      short += Number(item.short_quantity ?? 0);
    }
    const done = Math.min(required, Math.max(0, picked + short));
    const percent = required > 0 ? Math.round((done / required) * 100) : 0;
    return { required, picked, short, remaining: Math.max(0, required - done), percent };
  }, [detail]);

  return (
    <div className="pda-picking">
      <header className="pda-picking__header">
        <h1>{t("pdaPicking.title")}</h1>
        <p>{t("pdaPicking.subtitle")}</p>
      </header>

      <section className="pda-picking__load">
        <input
          className="pda-picking__input"
          value={taskIdInput}
          onChange={(e) => setTaskIdInput(e.target.value)}
          placeholder={t("pdaPicking.taskId")}
        />
        <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void loadTask()}>
          {t("pdaPicking.load")}
        </button>
      </section>

      <FeedbackStack error={error} notice={notice} variant="pda" />

      {detail ? (
        <>
          <section className="pda-picking__status">
            <div>
              <strong>{String(detail.task.task_no)}</strong>
            </div>
            <div>
              {t("pdaPicking.status")}: {translateCode(t, "common.status", detail.task.status)}
            </div>
            <div>
              {t("pdaPicking.currentLocation")}:{" "}
              {currentStop ? String(currentStop.location_code_snapshot ?? "-") : "-"}
            </div>
            <div>
              {t("pdaPicking.phase")}: {t(`pdaPicking.phases.${phase}`)}
            </div>
          </section>

          <section className="pda-picking__progress" aria-label={t("pdaPicking.fillProgress")}>
            <div className="pda-picking__progress-head">
              <strong>{t("pdaPicking.fillProgress")}</strong>
              <span className="pda-picking__progress-pct">{pickProgress.percent}%</span>
            </div>
            <div
              className="pda-picking__progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pickProgress.percent}
            >
              <div className="pda-picking__progress-bar" style={{ width: `${pickProgress.percent}%` }} />
            </div>
            <p className="pda-picking__progress-meta muted">
              {t("pdaPicking.fillProgressHint", {
                picked: pickProgress.picked,
                required: pickProgress.required,
                short: pickProgress.short,
                remaining: pickProgress.remaining,
              })}
            </p>
          </section>

          <section className="pda-picking__scan">
            <input
              className="pda-picking__input pda-picking__input--scan"
              value={scanValue}
              disabled={busy || phase === "quantity"}
              onChange={(e) => setScanValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void onScanSubmit();
                }
              }}
              placeholder={
                phase === "scan" ? t("pdaPicking.scanUnified") : t("pdaPicking.enterQty")
              }
              autoFocus
            />
            {phase !== "quantity" ? (
              <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void onScanSubmit()}>
                {t("pdaPicking.submitScan")}
              </button>
            ) : (
              <>
                <input
                  className="pda-picking__input"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  inputMode="numeric"
                />
                <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => void onConfirmQty()}>
                  {t("pdaPicking.confirmQty")}
                </button>
                <button type="button" className="pda-picking__btn pda-picking__btn--warn" disabled={busy} onClick={() => void onShort()}>
                  {t("pdaPicking.shortPick")}
                </button>
              </>
            )}
          </section>

          {partialConfirm ? (
            <section className="pda-picking__partial-confirm">
              <p className="pda-picking__partial-confirm-title">{t("pdaPicking.partialConfirmTitle")}</p>
              <p className="muted">
                {t("pdaPicking.partialConfirmMessage", {
                  required: String(partialConfirm.required),
                  qty: String(partialConfirm.qty),
                  short: String(partialConfirm.remaining - partialConfirm.qty),
                })}
              </p>
              <div className="pda-picking__partial-confirm-actions">
                <button type="button" className="pda-picking__btn" disabled={busy} onClick={() => setPartialConfirm(null)}>
                  {t("common.cancel")}
                </button>
                <button type="button" className="pda-picking__btn pda-picking__btn--warn" disabled={busy} onClick={() => void onConfirmPartial()}>
                  {t("pdaPicking.partialConfirmAction")}
                </button>
              </div>
            </section>
          ) : null}

          <section className="pda-picking__items">
            <h2>{t("pdaPicking.stopItems")}</h2>
            <ul>
              {stopItems.map((item) => (
                <li key={String(item.id)}>
                  <strong>{String(item.product_reference_snapshot)}</strong> ·{" "}
                  {String(item.barcode_snapshot ?? "-")} · batch {String(item.batch_no ?? "-")} ·{" "}
                  {String(item.picked_quantity)}/{String(item.required_quantity)}
                  {Number(item.short_quantity) > 0 ? ` · short ${String(item.short_quantity)}` : ""}
                  {item.plan_full_case_quantity != null ? (
                    <>
                      {" "}
                      · {t("pdaPicking.fullCase")}: {String(item.plan_full_case_quantity)} ·{" "}
                      {t("pdaPicking.loose")}: {String(item.plan_loose_unit_quantity ?? 0)}
                    </>
                  ) : null}
                  {item.plan_received_at != null ? (
                    <>
                      {" "}
                      · {t("pdaPicking.receivedAt")}: {String(item.plan_received_at)}
                    </>
                  ) : null}
                  {item.plan_expiry_date != null ? (
                    <>
                      {" "}
                      · {t("pdaPicking.expiry")}: {String(item.plan_expiry_date)}
                    </>
                  ) : null}
                  {item.plan_reasons_json != null ? (
                    <>
                      {" "}
                      · {t("pdaPicking.planReason")}:{" "}
                      {(() => {
                        try {
                          return (JSON.parse(String(item.plan_reasons_json)) as string[]).join(", ");
                        } catch {
                          return String(item.plan_reasons_json);
                        }
                      })()}
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>

          <section className="pda-picking__actions">
            {!taskFinished && !completeDialog.open ? (
              <button
                type="button"
                className="pda-picking__btn"
                disabled={busy || !["in_progress", "paused"].includes(String(detail.task.status))}
                onClick={completeDialog.openDialog}
              >
                {t("pdaPicking.completeTask")}
              </button>
            ) : null}
          </section>
          {completeDialog.open && detail ? (
            <PickingCompleteConfirmPanel
              detail={detail}
              busy={busy}
              variant="pda"
              onCancel={completeDialog.closeDialog}
              onConfirm={() => void onCompleteTask()}
            />
          ) : null}
          {taskFinished ? (
            <p className="pda-picking__notice">{t("pdaPicking.taskFinishedOnDevice")}</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
