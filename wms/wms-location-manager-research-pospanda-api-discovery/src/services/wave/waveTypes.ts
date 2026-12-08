/** Stage 19.5 wave picking types. */

export type WaveType = "batch" | "cluster" | "zone" | "manual";
export type WaveStatus =
  | "draft"
  | "planned"
  | "released"
  | "in_progress"
  | "paused"
  | "completed"
  | "completed_with_shortage"
  | "cancelled"
  | "stale"
  | "conflict";

export type WaveStrategyCode =
  | "MANUAL"
  | "SAME_ROUTE"
  | "SAME_ZONE"
  | "SAME_PRODUCT"
  | "EARLIEST_SHIP_DATE"
  | "PRIORITY";

export type ShortAssignmentStrategy = "MANUAL" | "PRIORITY_FIRST" | "EARLIEST_SHIP_FIRST";

export interface WaveCandidateOrder {
  orderId: number;
  orderNo: string;
  warehouseId: number;
  status: string;
  priority: string;
  requiredShipDate: string | null;
  routeId: number;
  routeNo: string;
  stopCount: number;
  lineCount: number;
  totalQuantity: number;
  locationIds: number[];
  productIds: number[];
  eligible: boolean;
  hardFailures: string[];
  softWarnings: string[];
  score: number;
  scoreBreakdown: Record<string, number>;
}

export interface WavePreviewStop {
  sequenceNo: number;
  locationId: number | null;
  locationCode: string | null;
  zoneId: number | null;
  orderCount: number;
  itemCount: number;
  totalQuantity: number;
  items: Array<{
    orderId: number;
    orderLineId: number;
    allocationId: number;
    reservationId: number | null;
    routeId: number;
    routeStopId: number | null;
    productId: number;
    productReference: string;
    barcode: string | null;
    batchNo: string | null;
    quantity: number;
  }>;
}

export interface WavePreviewResult {
  warehouseId: number;
  waveType: WaveType;
  strategyCode: WaveStrategyCode;
  orders: WaveCandidateOrder[];
  stops: WavePreviewStop[];
  totals: {
    orderCount: number;
    lineCount: number;
    stopCount: number;
    totalQuantity: number;
    estimatedStopSavings: number;
  };
  warnings: string[];
  explanation: Record<string, unknown>;
}

export interface CreateWaveInput {
  warehouseId: number;
  orderIds: number[];
  waveType: WaveType;
  strategyCode?: WaveStrategyCode;
  shortAssignmentStrategy?: ShortAssignmentStrategy;
  actor?: string | null;
  /** Rejected if legacy bypass token. */
  source?: string;
}

export interface WaveDetail {
  wave: Record<string, unknown>;
  orders: Array<Record<string, unknown>>;
  stops: Array<Record<string, unknown>>;
  items: Array<Record<string, unknown>>;
  containers: Array<Record<string, unknown>>;
  pools: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  exceptions: Array<Record<string, unknown>>;
  current_stop: Record<string, unknown> | null;
}
