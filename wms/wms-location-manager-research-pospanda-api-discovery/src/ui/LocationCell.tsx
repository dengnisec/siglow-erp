import type { TFunction } from "../i18n/provider.js";
import type { WarehouseMapPosition } from "../services/warehouseMapTypes.js";
import { occupancyLabel } from "./occupancyLabel";

interface LocationCellProps {
  cell: WarehouseMapPosition | null;
  selected: boolean;
  highlighted: boolean;
  onSelect: (locationId: number) => void;
  t: TFunction;
}

/**
 * Real location button, or non-interactive absent placeholder.
 * Absent cells must not look like empty locations.
 */
export function LocationCell({
  cell,
  selected,
  highlighted,
  onSelect,
  t,
}: LocationCellProps) {
  if (!cell) {
    return (
      <div
        className="map-cell map-cell--absent"
        aria-hidden="true"
        title={t("warehouse.occupancyAbsent")}
      />
    );
  }

  const structureKind = cell.structureKind;
  const structureLabel =
    structureKind === "pillar" || structureKind === "passage"
      ? t(`warehouse.structure.${structureKind}`)
      : null;
  const availabilityLabel = structureLabel
    ? t("warehouse.structure.unavailable")
    : occupancyLabel(cell.occupancyStatus, t);
  const ariaParts = [
    cell.locationCode,
    structureLabel ?? availabilityLabel,
    structureLabel
      ? t("warehouse.structure.unavailable")
      : t("warehouse.stockCount", { count: cell.totalQuantity }),
  ];
  if (highlighted) {
    ariaParts.push(t("warehouse.searchLocateResult"));
  }

  return (
    <button
      type="button"
      data-location-id={cell.locationId}
      data-structure={structureKind}
      data-highlighted={highlighted ? "true" : undefined}
      className={[
        "map-cell",
        structureLabel
          ? `map-cell--${structureKind}`
          : `map-cell--${cell.occupancyStatus}`,
        selected ? "map-cell--selected" : "",
        highlighted ? "map-cell--highlighted" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={ariaParts.join(", ")}
      aria-pressed={selected}
      onClick={() => onSelect(cell.locationId)}
    >
      <span className="map-cell__code-row">
        {structureKind === "pillar" ? (
          <span
            className="map-cell__structure-icon map-cell__structure-icon--pillar"
            aria-hidden="true"
            title={t("warehouse.structure.pillar")}
          />
        ) : null}
        {structureKind === "passage" ? (
          <span
            className="map-cell__structure-icon map-cell__structure-icon--passage"
            aria-hidden="true"
            title={t("warehouse.structure.passage")}
          />
        ) : null}
        <span className="map-cell__code">{cell.locationCode}</span>
      </span>
      <span className="map-cell__meta">
        {structureLabel
          ? `${structureLabel} · ${availabilityLabel}`
          : `${availabilityLabel} · ${cell.totalQuantity}`}
        {highlighted ? ` · ${t("warehouse.locateSuffix")}` : ""}
      </span>
    </button>
  );
}
