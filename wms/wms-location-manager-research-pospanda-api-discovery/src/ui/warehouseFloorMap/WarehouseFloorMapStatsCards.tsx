import { memo } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  FloorMapStatistics,
  ServerFloorMapStatus,
} from "../../services/warehouseFloorMap/types.js";
import { FloorMapStatus } from "../../services/warehouseFloorMap/types.js";

interface WarehouseFloorMapStatsCardsProps {
  stats: FloorMapStatistics;
  activeFilter: ServerFloorMapStatus | null;
  onToggleFilter: (status: ServerFloorMapStatus) => void;
  t: TFunction;
}

const CARDS: Array<{ key: ServerFloorMapStatus | "total"; labelKey: string }> = [
  { key: "total", labelKey: "floorMap.stats.total" },
  { key: FloorMapStatus.EMPTY, labelKey: "floorMap.stats.empty" },
  { key: FloorMapStatus.OCCUPIED, labelKey: "floorMap.stats.occupied" },
  { key: FloorMapStatus.DISABLED, labelKey: "floorMap.stats.disabled" },
  { key: FloorMapStatus.COUNTING, labelKey: "floorMap.stats.counting" },
  { key: FloorMapStatus.WARNING, labelKey: "floorMap.stats.warning" },
];

export const WarehouseFloorMapStatsCards = memo(function WarehouseFloorMapStatsCards({
  stats,
  activeFilter,
  onToggleFilter,
  t,
}: WarehouseFloorMapStatsCardsProps) {
  return (
    <ul className="floor-stats" aria-label={t("floorMap.title")}>
      {CARDS.map((card) => {
        const value =
          card.key === "total"
            ? stats.totalLocations
            : stats[card.key as keyof Omit<FloorMapStatistics, "occupancyRate" | "totalLocations">];
        const isFilterable = card.key !== "total";
        const isActive = isFilterable && activeFilter === card.key;
        return (
          <li key={card.key}>
            <button
              type="button"
              className={[
                "floor-stat-card",
                `floor-stat-card--${card.key}`,
                isActive ? "is-active" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              disabled={!isFilterable}
              onClick={() => {
                if (isFilterable) onToggleFilter(card.key as ServerFloorMapStatus);
              }}
            >
              <span className="floor-stat-card__label">{t(card.labelKey)}</span>
              <span className="floor-stat-card__value">{value}</span>
            </button>
          </li>
        );
      })}
      <li>
        <div className="floor-stat-card floor-stat-card--rate">
          <span className="floor-stat-card__label">{t("floorMap.stats.occupancyRate")}</span>
          <span className="floor-stat-card__value">
            {(stats.occupancyRate * 100).toFixed(1)}%
          </span>
        </div>
      </li>
    </ul>
  );
});
