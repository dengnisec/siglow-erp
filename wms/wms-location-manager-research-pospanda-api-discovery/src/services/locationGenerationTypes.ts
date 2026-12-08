import type { LocationStatus } from "../db/types.js";

/** Input for batch location generation. Ranges are inclusive. */
export interface GenerateLocationsInput {
  warehouseId: number;
  aisleStart: string;
  aisleEnd: string;
  zoneStart: number;
  zoneEnd: number;
  levelStart: number;
  levelEnd: number;
  positionStart: number;
  positionEnd: number;
  status?: LocationStatus;
}

export interface GenerateLocationsPlan {
  warehouseId: number;
  aisleCount: number;
  zoneCount: number;
  levelCount: number;
  positionCount: number;
  plannedCount: number;
  aisles: string[];
  status: LocationStatus;
}

export interface GenerateLocationsResult {
  warehouseId: number;
  plannedCount: number;
  createdCount: number;
  skippedCount: number;
  status: LocationStatus;
  aisleStart: string;
  aisleEnd: string;
  zoneStart: number;
  zoneEnd: number;
  levelStart: number;
  levelEnd: number;
  positionStart: number;
  positionEnd: number;
}
