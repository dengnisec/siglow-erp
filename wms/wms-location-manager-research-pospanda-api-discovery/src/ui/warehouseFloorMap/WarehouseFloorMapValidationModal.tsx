import { useMemo, useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  FloorMapDiffSummary,
  LayoutValidationIssue,
  PublishHighRiskFlags,
} from "../../services/warehouseFloorMap/types.js";

interface WarehouseFloorMapValidationModalProps {
  issues: LayoutValidationIssue[];
  publishing: boolean;
  publishError: string | null;
  diffSummary?: FloorMapDiffSummary | null;
  highRisk?: PublishHighRiskFlags | null;
  onPublish: () => void;
  onClose: () => void;
  t: TFunction;
}

function anyHighRisk(flags: PublishHighRiskFlags | null | undefined): boolean {
  if (!flags) return false;
  return (
    flags.deletedBoundRacks ||
    flags.largeBindingMoves ||
    flags.backgroundChanged ||
    flags.calibrationChangedMuch ||
    flags.deletedBlockRatioExceeded
  );
}

export function WarehouseFloorMapValidationModal({
  issues,
  publishing,
  publishError,
  diffSummary,
  highRisk,
  onPublish,
  onClose,
  t,
}: WarehouseFloorMapValidationModalProps) {
  const hasError = issues.some((issue) => issue.severity === "ERROR");
  const highRiskActive = anyHighRisk(highRisk);
  const [highRiskConfirmed, setHighRiskConfirmed] = useState(false);

  const riskMessages = useMemo(() => {
    if (!highRisk) return [];
    const messages: string[] = [];
    if (highRisk.deletedBoundRacks) {
      messages.push(t("floorMap.validation.riskDeletedBoundRacks", { count: highRisk.deletedBoundRacksCount }));
    }
    if (highRisk.largeBindingMoves) {
      messages.push(t("floorMap.validation.riskLargeBindingMoves", { count: highRisk.largeBindingMovesCount }));
    }
    if (highRisk.backgroundChanged) {
      messages.push(t("floorMap.validation.riskBackgroundChanged"));
    }
    if (highRisk.calibrationChangedMuch) {
      messages.push(t("floorMap.validation.riskCalibrationChanged"));
    }
    if (highRisk.deletedBlockRatioExceeded) {
      messages.push(
        t("floorMap.validation.riskDeletedRatio", {
          ratio: Math.round(highRisk.deletedBlockRatio * 100),
        }),
      );
    }
    return messages;
  }, [highRisk, t]);

  const canPublish = !hasError && (!highRiskActive || highRiskConfirmed) && !publishing;

  return (
    <div className="floor-dialog-overlay" role="dialog" aria-modal="true" aria-label={t("floorMap.validation.title")}>
      <div className="floor-dialog floor-dialog--wide">
        <h2>{t("floorMap.validation.title")}</h2>

        <p className="floor-dialog__hint">{t("floorMap.validation.inventorySafeNote")}</p>

        {diffSummary ? (
          <div className="floor-diff-summary" aria-label={t("floorMap.publishDiff")}>
            <strong>{t("floorMap.publishDiff")}</strong>
            <span>{t("floorMap.added")}: {diffSummary.blocksAdded + diffSummary.bindingsAdded}</span>
            <span>{t("floorMap.removed")}: {diffSummary.blocksRemoved + diffSummary.bindingsRemoved}</span>
            <span>{t("floorMap.moved")}: {diffSummary.blocksMoved}</span>
            <span>{t("floorMap.resized")}: {diffSummary.blocksResized}</span>
            <span>{t("floorMap.rotated")}: {diffSummary.blocksRotated}</span>
            <span>{t("floorMap.bindingChanged")}: {diffSummary.bindingsChanged}</span>
            <span>{t("floorMap.diff.total")}: {diffSummary.totalChanges}</span>
          </div>
        ) : null}

        {riskMessages.length > 0 ? (
          <div className="floor-validation-risk" role="alert">
            <strong>{t("floorMap.validation.highRiskTitle")}</strong>
            <ul>
              {riskMessages.map((msg) => (
                <li key={msg}>{msg}</li>
              ))}
            </ul>
            <label className="floor-dialog__checkbox">
              <input
                type="checkbox"
                checked={highRiskConfirmed}
                onChange={(e) => setHighRiskConfirmed(e.target.checked)}
              />
              {t("floorMap.validation.highRiskConfirm")}
            </label>
          </div>
        ) : null}

        {issues.length === 0 ? (
          <p className="floor-dialog__hint">{t("floorMap.validation.noIssues")}</p>
        ) : (
          <ul className="floor-validation-list">
            {issues.map((issue, index) => (
              <li key={`${issue.code}-${index}`} className={`floor-validation-list__item floor-validation-list__item--${issue.severity.toLowerCase()}`}>
                <span className="floor-validation-list__severity">{t(`floorMap.validation.severity.${issue.severity}`)}</span>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        )}

        {hasError ? (
          <p className="floor-dialog__error" role="alert">
            {t("floorMap.validation.blockedByErrors")}
          </p>
        ) : null}

        {publishError ? (
          <p className="floor-dialog__error" role="alert">
            {publishError}
          </p>
        ) : null}

        <div className="floor-dialog__actions">
          <button type="button" onClick={onPublish} disabled={!canPublish}>
            {publishing ? t("floorMap.validation.publishing") : t("floorMap.validation.publish")}
          </button>
          <button type="button" onClick={onClose} disabled={publishing}>
            {t("floorMap.validation.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
