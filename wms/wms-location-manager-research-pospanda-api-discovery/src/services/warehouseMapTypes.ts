import type { ActiveOccupancyStatus } from "../shared/occupancy.js";
import type { LocationStructureKind } from "../db/types.js";

export type { LocationStructureKind };

export interface WarehouseMapWarehouse {
  id: number;
  code: string;
  name: string;
}

export interface WarehouseMapPosition {
  locationId: number;
  locationCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  status: string;
  structureKind: LocationStructureKind;
  totalQuantity: number;
  productCount: number;
  occupancyStatus: ActiveOccupancyStatus;
}

export interface WarehouseMapLevel {
  level: number;
  positions: WarehouseMapPosition[];
}

export interface WarehouseMapZoneView {
  warehouse: WarehouseMapWarehouse;
  aisle: string;
  zone: number;
  /** Sorted descending for display (top = highest level). */
  levels: WarehouseMapLevel[];
  /**
   * Union of position numbers present in this zone (ascending).
   * Used for grid alignment; missing cells are absent, not empty.
   */
  positionColumns: number[];
  stats: WarehouseMapStats;
}

export interface WarehouseMapStats {
  totalLocations: number;
  emptyLocations: number;
  occupiedLocations: number;
  exceptionLocations: number;
}

export interface WarehouseMapLocationDetailLine {
  productLocationId: number;
  productId: number;
  reference: string;
  barcode: string | null;
  name: string;
  quantity: number;
  batchNo: string | null;
  /** Display text; null batch becomes e.g. "无批次". */
  batchLabel: string;
}

export interface WarehouseMapLocationDetail {
  locationId: number;
  locationCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  status: string;
  structureKind: LocationStructureKind;
  occupancyStatus: ActiveOccupancyStatus;
  totalQuantity: number;
  productCount: number;
  lines: WarehouseMapLocationDetailLine[];
}

export const EMPTY_BATCH_LABEL = "无批次";
