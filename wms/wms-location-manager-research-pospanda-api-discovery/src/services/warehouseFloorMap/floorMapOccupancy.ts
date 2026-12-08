import { LocationOperationalStatus } from "../../shared/occupancy.js";
import {
  FloorMapStatus,
  type FloorMapStatistics,
  type ServerFloorMapStatus,
} from "./types.js";

/**
 * Resolves one location's floor-map status.
 *
 * Priority (highest first) — DISABLED and WARNING can both stem from an
 * inactive/blocked location per the product spec, so a single deterministic
 * order is used to avoid ambiguity:
 *   0. DISABLED — structure_kind is pillar/passage (not storable).
 *   1. DISABLED — status is inactive or blocked (structural, always wins).
 *   2. WARNING  — status is active but the stock aggregate is invalid
 *      (negative or non-integer quantity/product count).
 *   3. COUNTING — active location currently included in an in-progress
 *      (status = 'counting') stocktake order.
 *   4. OCCUPIED — total quantity > 0.
 *   5. EMPTY    — default.
 */
export function resolveFloorMapStatus(input: {
  status: string;
  totalQuantity: number;
  productCount: number;
  isCounting: boolean;
  structureKind?: string | null;
}): ServerFloorMapStatus {
  if (
    input.structureKind === "pillar" ||
    input.structureKind === "passage"
  ) {
    return FloorMapStatus.DISABLED;
  }
  if (
    input.status === LocationOperationalStatus.BLOCKED ||
    input.status === LocationOperationalStatus.INACTIVE
  ) {
    return FloorMapStatus.DISABLED;
  }
  const invalidAggregate =
    !Number.isInteger(input.totalQuantity) ||
    input.totalQuantity < 0 ||
    !Number.isInteger(input.productCount) ||
    input.productCount < 0;
  if (invalidAggregate) {
    return FloorMapStatus.WARNING;
  }
  if (input.isCounting) {
    return FloorMapStatus.COUNTING;
  }
  if (input.totalQuantity > 0) {
    return FloorMapStatus.OCCUPIED;
  }
  return FloorMapStatus.EMPTY;
}

export function computeFloorMapStatistics(
  statuses: ServerFloorMapStatus[],
): FloorMapStatistics {
  let empty = 0;
  let occupied = 0;
  let disabled = 0;
  let counting = 0;
  let warning = 0;
  for (const status of statuses) {
    if (status === FloorMapStatus.EMPTY) empty += 1;
    else if (status === FloorMapStatus.OCCUPIED) occupied += 1;
    else if (status === FloorMapStatus.DISABLED) disabled += 1;
    else if (status === FloorMapStatus.COUNTING) counting += 1;
    else if (status === FloorMapStatus.WARNING) warning += 1;
  }
  const totalLocations = statuses.length;
  return {
    totalLocations,
    empty,
    occupied,
    disabled,
    counting,
    warning,
    occupancyRate: totalLocations > 0 ? occupied / totalLocations : 0,
  };
}
