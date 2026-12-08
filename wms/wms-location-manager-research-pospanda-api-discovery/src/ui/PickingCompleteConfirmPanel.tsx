import { useCallback, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type { PickingTaskDetail } from "../services/picking/pickingTypes.js";

type CompleteStep = null | "review" | "confirm";

interface PickingCompleteConfirmPanelProps {
  detail: PickingTaskDetail;
  busy?: boolean;
  variant?: "host" | "pda";
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

function remainingLines(detail: PickingTaskDetail) {
  return detail.items
    .map((item) => {
      const required = Number(item.required_quantity);
      const picked = Number(item.picked_quantity);
      const short = Number(item.short_quantity);
      const remaining = required - picked - short;
      return {
        id: Number(item.id),
        reference: String(item.product_reference_snapshot ?? item.product_id ?? "-"),
        required,
        picked,
        short,
        remaining,
      };
    })
    .filter((line) => line.remaining > 0 || line.short > 0);
}

export function PickingCompleteConfirmPanel({
  detail,
  busy = false,
  variant = "host",
  onCancel,
  onConfirm,
}: PickingCompleteConfirmPanelProps) {
  const { t } = useTranslation();
  const [step, setStep] = useState<CompleteStep>("review");
  const [ackChecked, setAckChecked] = useState(false);
  const lines = useMemo(() => remainingLines(detail), [detail]);
  const remainingCount = lines.reduce((sum, line) => sum + Math.max(0, line.remaining), 0);
  const shortCount = lines.reduce((sum, line) => sum + line.short, 0);

  return (
    <div className={`picking-complete-confirm picking-complete-confirm--${variant}`}>
      {step === "review" ? (
        <>
          <p className="picking-complete-confirm__title">{t("outboundCore.picking.completeReviewTitle")}</p>
          <p className="muted">{t("outboundCore.picking.completeReviewHint")}</p>
          <ul className="picking-complete-confirm__summary">
            <li>
              {t("outboundCore.picking.taskNo")}: {String(detail.task.task_no)}
            </li>
            <li>
              {t("outboundCore.picking.status")}:{" "}
              {translateCode(t, "common.status", detail.task.status)}
            </li>
            <li>
              {t("outboundCore.picking.completeRemainingSummary", {
                remaining: String(remainingCount),
                short: String(shortCount),
              })}
            </li>
          </ul>
          {lines.length > 0 ? (
            <div className="table-frame">
              <table className="data-table picking-complete-confirm__table">
                <thead>
                  <tr>
                    <th>{t("outboundCore.picking.colProduct")}</th>
                    <th>{t("outboundCore.picking.colRequired")}</th>
                    <th>{t("outboundCore.picking.colPicked")}</th>
                    <th>{t("outboundCore.picking.colShort")}</th>
                    <th>{t("outboundCore.picking.colRemaining")}</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.id}>
                      <td>{line.reference}</td>
                      <td>{line.required}</td>
                      <td>{line.picked}</td>
                      <td>{line.short}</td>
                      <td>{Math.max(0, line.remaining)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">{t("outboundCore.picking.completeAllPicked")}</p>
          )}
          <div className="picking-complete-confirm__actions">
            <button type="button" disabled={busy} onClick={onCancel}>
              {t("common.cancel")}
            </button>
            <button type="button" disabled={busy} onClick={() => setStep("confirm")}>
              {t("outboundCore.picking.completeNextStep")}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="picking-complete-confirm__title">{t("outboundCore.picking.completeFinalTitle")}</p>
          <p className="muted">{t("outboundCore.picking.completeFinalHint")}</p>
          <label className="picking-complete-confirm__ack">
            <input
              type="checkbox"
              checked={ackChecked}
              onChange={(e) => setAckChecked(e.target.checked)}
            />
            {t("outboundCore.picking.completeAcknowledge")}
          </label>
          <div className="picking-complete-confirm__actions">
            <button type="button" disabled={busy} onClick={() => setStep("review")}>
              {t("outboundCore.picking.completeBackStep")}
            </button>
            <button type="button" disabled={busy} onClick={onCancel}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="is-danger"
              disabled={busy || !ackChecked}
              onClick={() => void onConfirm()}
            >
              {t("outboundCore.picking.completeFinalConfirm")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function usePickingCompleteDialog() {
  const [open, setOpen] = useState(false);
  const openDialog = useCallback(() => setOpen(true), []);
  const closeDialog = useCallback(() => setOpen(false), []);
  return { open, openDialog, closeDialog };
}
