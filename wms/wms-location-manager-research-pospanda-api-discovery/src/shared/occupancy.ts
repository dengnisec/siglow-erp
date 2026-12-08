/** Central occupancy statuses for Warehouse Map. No magic strings in UI. */
export const OccupancyStatus = {
  EMPTY: "empty",
  OCCUPIED: "occupied",
  /** Reserved — products have no safety stock field yet; Stage 4 never emits this. */
  LOW_STOCK: "low_stock",
  EXCEPTION: "exception",
} as const;

export type OccupancyStatusValue =
  (typeof OccupancyStatus)[keyof typeof OccupancyStatus];

/** Emitted by Stage 4 map queries (low_stock intentionally excluded). */
export type ActiveOccupancyStatus = Exclude<
  OccupancyStatusValue,
  typeof OccupancyStatus.LOW_STOCK
>;

export const LocationOperationalStatus = {
  ACTIVE: "active",
  INACTIVE: "inactive",
  BLOCKED: "blocked",
} as const;
