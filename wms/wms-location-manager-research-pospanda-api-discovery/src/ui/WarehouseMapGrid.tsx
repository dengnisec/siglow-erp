import type { TFunction } from "../i18n/provider.js";
import type { WarehouseMapZoneView } from "../services/warehouseMapTypes.js";
import { LocationCell } from "./LocationCell";

interface WarehouseMapGridProps {
  view: WarehouseMapZoneView;
  selectedLocationId: number | null;
  highlightedLocationId: number | null;
  onSelectLocation: (locationId: number) => void;
  t: TFunction;
}

export function WarehouseMapGrid({
  view,
  selectedLocationId,
  highlightedLocationId,
  onSelectLocation,
  t,
}: WarehouseMapGridProps) {
  if (view.levels.length === 0) {
    return (
      <div className="map-empty" role="status">
        {t("warehouse.zoneEmpty")}
      </div>
    );
  }

  return (
    <div className="map-grid-scroll">
      <div
        className="map-grid"
        style={{
          gridTemplateColumns: `4.5rem repeat(${view.positionColumns.length}, minmax(5.5rem, 1fr))`,
        }}
      >
        <div className="map-grid__corner" aria-hidden="true" />
        {view.positionColumns.map((pos) => (
          <div key={`pos-h-${pos}`} className="map-grid__header">
            {t("warehouse.positionHeader", {
              pos: String(pos).padStart(2, "0"),
            })}
          </div>
        ))}

        {view.levels.map((level) => {
          const byPosition = new Map(
            level.positions.map((p) => [p.position, p]),
          );
          return (
            <div key={`level-${level.level}`} className="map-grid__level-group">
              <div className="map-grid__level-label">
                {t("warehouse.levelHeader", { level: level.level })}
              </div>
              {view.positionColumns.map((pos) => {
                const cell = byPosition.get(pos) ?? null;
                const selected =
                  cell !== null && cell.locationId === selectedLocationId;
                const highlighted =
                  cell !== null && cell.locationId === highlightedLocationId;
                return (
                  <LocationCell
                    key={`L${level.level}-P${pos}`}
                    cell={cell}
                    selected={selected}
                    highlighted={highlighted}
                    onSelect={onSelectLocation}
                    t={t}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
      <p className="map-legend" role="note">
        <span className="swatch swatch--empty" /> {t("warehouse.occupancyEmpty")}
        <span className="swatch swatch--occupied" /> {t("warehouse.occupancyStocked")}
        <span className="swatch swatch--exception" /> {t("warehouse.occupancyAbnormal")}
        <span className="swatch swatch--pillar" /> {t("warehouse.structure.pillar")}
        <span className="swatch swatch--passage" /> {t("warehouse.structure.passage")}
        <span className="swatch swatch--absent" /> {t("warehouse.occupancyAbsentHint")}
        <span className="swatch swatch--highlight" /> {t("warehouse.searchLocate")}
      </p>
    </div>
  );
}
