/** Stage 19.6 reallocation types. */

export type ReallocationSourceType =
  | "short_pick"
  | "location_empty"
  | "stock_damaged"
  | "batch_mismatch"
  | "location_blocked"
  | "reservation_invalid"
  | "allocation_conflict"
  | "inventory_revision_changed"
  | "manual_supervisor_request"
  | "wave_shortage";

export type ReallocationStrategyCode =
  | "SAME_BATCH_FIRST"
  | "FEFO"
  | "FIFO"
  | "MIN_SPLIT"
  | "LOCATION_PRIORITY"
  | "NEAREST_ROUTE"
  | "MANUAL";

export type ReallocationDecisionType =
  | "approve_recommended"
  | "approve_selected"
  | "approve_partial"
  | "reject"
  | "accept_permanent_shortage";

export interface CreateReallocationRequestInput {
  sourceType: ReallocationSourceType;
  sourceId?: number | null;
  outboundOrderId: number;
  outboundOrderLineId: number;
  pickingTaskId?: number | null;
  pickingTaskItemId?: number | null;
  waveId?: number | null;
  waveItemId?: number | null;
  originalAllocationId: number;
  reasonCode?: string | null;
  allowBatchSubstitution?: boolean;
  strategyCode?: ReallocationStrategyCode;
  actor?: string | null;
  source?: string;
}

export interface ReallocationPreviewResult {
  requestId: number;
  runId: number;
  runNo: string;
  snapshotToken: string;
  recoveryRequired: number;
  allocatedQuantity: number;
  unmetQuantity: number;
  strategyCode: ReallocationStrategyCode;
  candidates: Array<Record<string, unknown>>;
  impact: Record<string, unknown>;
  explanation: Record<string, unknown>;
}
