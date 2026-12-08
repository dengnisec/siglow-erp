import type { TFunction } from "../../i18n/provider.js";

interface WarehouseFloorMapScaleBarProps {
  /** Canvas units representing one real-world meter. */
  unitsPerMeter: number;
  /** Current viewport zoom (screen pixels per canvas unit). */
  scale: number;
  t: TFunction;
}

const NICE_METERS = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

/** Picks the largest "nice" meter value whose on-screen bar stays under ~140px. */
function pickNiceMeters(pixelsPerMeter: number): number {
  const maxPixels = 140;
  let best: number = NICE_METERS[0] ?? 1;
  for (const meters of NICE_METERS) {
    if (meters * pixelsPerMeter <= maxPixels) {
      best = meters;
    }
  }
  return best;
}

export function WarehouseFloorMapScaleBar({ unitsPerMeter, scale, t }: WarehouseFloorMapScaleBarProps) {
  if (!unitsPerMeter || unitsPerMeter <= 0) return null;
  const pixelsPerMeter = unitsPerMeter * scale;
  if (!Number.isFinite(pixelsPerMeter) || pixelsPerMeter <= 0) return null;
  const meters = pickNiceMeters(pixelsPerMeter);
  const barWidth = meters * pixelsPerMeter;

  return (
    <div className="floor-scale-bar" data-testid="floor-scale-bar" aria-label={t("floorMap.scaleBar.aria")}>
      <div className="floor-scale-bar__bar" style={{ width: `${barWidth}px` }} />
      <span className="floor-scale-bar__label">{t("floorMap.scaleBar.meters", { meters })}</span>
    </div>
  );
}
