import { OccupancyStatus } from "../shared/occupancy.js";
import type { ActiveOccupancyStatus } from "../shared/occupancy.js";

const KEYS: Record<ActiveOccupancyStatus, string> = {
  [OccupancyStatus.EMPTY]: "warehouse.occupancyEmpty",
  [OccupancyStatus.OCCUPIED]: "warehouse.occupancyStocked",
  [OccupancyStatus.EXCEPTION]: "warehouse.occupancyAbnormal",
};

export function occupancyLabel(
  status: ActiveOccupancyStatus,
  t: (key: string) => string,
): string {
  return t(KEYS[status]);
}
