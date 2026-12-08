import type { TFunction } from "../../i18n/provider.js";
import { computeUnitsPerMeter } from "../../services/warehouseFloorMap/calibration.js";
import type { CalibrationPoint } from "../../services/warehouseFloorMap/types.js";

interface WarehouseFloorMapCalibrationDialogProps {
  pointA: CalibrationPoint;
  pointB: CalibrationPoint;
  realDistanceMeters: number;
  pickTarget: "A" | "B" | null;
  onSetPickTarget: (target: "A" | "B" | null) => void;
  onChangePointA: (point: CalibrationPoint) => void;
  onChangePointB: (point: CalibrationPoint) => void;
  onChangeDistance: (meters: number) => void;
  onApply: () => void;
  onClear: () => void;
  onClose: () => void;
  saving: boolean;
  error: string | null;
  t: TFunction;
}

export function WarehouseFloorMapCalibrationDialog({
  pointA,
  pointB,
  realDistanceMeters,
  pickTarget,
  onSetPickTarget,
  onChangePointA,
  onChangePointB,
  onChangeDistance,
  onApply,
  onClear,
  onClose,
  saving,
  error,
  t,
}: WarehouseFloorMapCalibrationDialogProps) {
  let preview: number | null = null;
  try {
    preview = realDistanceMeters > 0 ? computeUnitsPerMeter(pointA, pointB, realDistanceMeters) : null;
  } catch {
    preview = null;
  }

  return (
    <div className="floor-calibration-panel" role="dialog" aria-label={t("floorMap.calibration.title")}>
      <h3>{t("floorMap.calibration.title")}</h3>
      <p className="floor-dialog__hint">{t("floorMap.calibration.hint")}</p>

      <div className="floor-calibration-panel__point">
        <span>{t("floorMap.calibration.pointA")}</span>
        <input
          type="number"
          aria-label={t("floorMap.calibration.pointAX")}
          value={pointA.x}
          onChange={(e) => onChangePointA({ ...pointA, x: Number(e.target.value) })}
        />
        <input
          type="number"
          aria-label={t("floorMap.calibration.pointAY")}
          value={pointA.y}
          onChange={(e) => onChangePointA({ ...pointA, y: Number(e.target.value) })}
        />
        <button
          type="button"
          className={pickTarget === "A" ? "is-active" : ""}
          onClick={() => onSetPickTarget(pickTarget === "A" ? null : "A")}
        >
          {pickTarget === "A" ? t("floorMap.calibration.pickingOnMap") : t("floorMap.calibration.pickOnMap")}
        </button>
      </div>

      <div className="floor-calibration-panel__point">
        <span>{t("floorMap.calibration.pointB")}</span>
        <input
          type="number"
          aria-label={t("floorMap.calibration.pointBX")}
          value={pointB.x}
          onChange={(e) => onChangePointB({ ...pointB, x: Number(e.target.value) })}
        />
        <input
          type="number"
          aria-label={t("floorMap.calibration.pointBY")}
          value={pointB.y}
          onChange={(e) => onChangePointB({ ...pointB, y: Number(e.target.value) })}
        />
        <button
          type="button"
          className={pickTarget === "B" ? "is-active" : ""}
          onClick={() => onSetPickTarget(pickTarget === "B" ? null : "B")}
        >
          {pickTarget === "B" ? t("floorMap.calibration.pickingOnMap") : t("floorMap.calibration.pickOnMap")}
        </button>
      </div>

      <label>
        {t("floorMap.calibration.realDistance")}
        <input
          type="number"
          min={0}
          step="0.01"
          value={realDistanceMeters}
          onChange={(e) => onChangeDistance(Number(e.target.value))}
        />
      </label>

      <p className="floor-dialog__hint">
        {preview !== null
          ? t("floorMap.calibration.preview", { value: preview.toFixed(2) })
          : t("floorMap.calibration.previewUnavailable")}
      </p>

      {error ? (
        <p className="floor-dialog__error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="floor-dialog__actions">
        <button type="button" onClick={onApply} disabled={saving || preview === null}>
          {saving ? t("floorMap.calibration.saving") : t("floorMap.calibration.apply")}
        </button>
        <button type="button" onClick={onClear} disabled={saving}>
          {t("floorMap.calibration.clear")}
        </button>
        <button type="button" onClick={onClose} disabled={saving}>
          {t("floorMap.calibration.close")}
        </button>
      </div>
    </div>
  );
}
