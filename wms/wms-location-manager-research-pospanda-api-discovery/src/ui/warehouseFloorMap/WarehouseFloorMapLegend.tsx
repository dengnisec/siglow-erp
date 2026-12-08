import type { TFunction } from "../../i18n/provider.js";
import { FloorMapStatus } from "../../services/warehouseFloorMap/types.js";

const LEGEND_ITEMS = [
  { status: FloorMapStatus.EMPTY, key: "empty", swatch: "empty" },
  { status: FloorMapStatus.OCCUPIED, key: "occupied", swatch: "occupied" },
  { status: FloorMapStatus.DISABLED, key: "disabled", swatch: "disabled" },
  { status: "pillar" as const, key: "pillar", swatch: "pillar" },
  { status: "passage" as const, key: "passage", swatch: "passage" },
  { status: FloorMapStatus.COUNTING, key: "counting", swatch: "counting" },
  { status: FloorMapStatus.WARNING, key: "warning", swatch: "warning" },
  { status: FloorMapStatus.SEARCH_MATCH, key: "searchMatch", swatch: "search_match" },
  { status: FloorMapStatus.SELECTED, key: "selected", swatch: "selected" },
] as const;

export function WarehouseFloorMapLegend({ t }: { t: TFunction }) {
  return (
    <ul className="floor-legend" aria-label={t("floorMap.title")}>
      {LEGEND_ITEMS.map((item) => (
        <li key={item.key}>
          <span className={`floor-swatch floor-swatch--${item.swatch}`} />
          {item.key === "pillar" || item.key === "passage"
            ? t(`warehouse.structure.${item.key}`)
            : t(`floorMap.legend.${item.key}`)}
        </li>
      ))}
    </ul>
  );
}
