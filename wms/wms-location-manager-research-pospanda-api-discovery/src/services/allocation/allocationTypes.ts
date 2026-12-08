/**
 * Stage 19.2 explainable allocation/reservation engine types.
 * `inventoryRelationId` always refers to `product_locations.id`.
 */

export type LocationRole =
  | "storage"
  | "picking"
  | "receiving"
  | "quality_control"
  | "quarantine"
  | "damaged"
  | "returns"
  | "blocked"
  | "non_pickable";

/** Only these two roles may ever be selected as an allocation source. */
export const PICKABLE_LOCATION_ROLES: ReadonlySet<LocationRole> = new Set([
  "storage",
  "picking",
]);

export type AllocationStrategyCode =
  | "FIFO"
  | "FEFO"
  | "MIN_SPLIT"
  | "LOCATION_PRIORITY"
  | "MANUAL"
  | "COMPOSITE";

export type ReservationStatus = "active" | "released" | "cancelled";
export type AllocationRowStatus = "active" | "released" | "superseded";
export type AllocationRunStatus = "completed" | "partial" | "shortage" | "failed" | "released";

export type CandidateRejectionReason =
  | "location_role_not_pickable"
  | "location_not_active"
  | "expired"
  | "zero_available"
  | "product_archived"
  | "not_needed";

/** One row of raw candidate stock for a product (+ optional batch) in the order's warehouse. */
export interface AvailabilityCandidate {
  inventoryRelationId: number;
  productId: number;
  locationId: number;
  locationCode: string;
  warehouseId: number;
  batchNo: string | null;
  onHand: number;
  reserved: number;
  available: number;
  receivedAt: string | null;
  createdAt: string;
  expiryDate: string | null;
  pickingPriority: number;
  locationRole: LocationRole;
  locationStatus: string;
  productIsActive: boolean;
  eligible: boolean;
  rejectionReason: CandidateRejectionReason | null;
}

export interface ListAvailabilityInput {
  warehouseId: number;
  productId: number;
  batchNo?: string | null;
  /** When true, include ineligible rows too (annotated) — used by preview for explainability. */
  includeIneligible?: boolean;
}

export interface CandidateExplanation {
  strategy: AllocationStrategyCode;
  rank: number;
  reasonCode:
    | "fefo_earliest_expiry"
    | "fifo_oldest_received"
    | "no_expiry_degraded_to_fifo"
    | "min_split_largest_available"
    | "location_priority"
    | "manual_override";
  locationCode: string;
  batchNo: string | null;
  expiryDate: string | null;
  receivedAt: string | null;
  pickingPriority: number;
  availableAtSelection: number;
}

export interface AllocationLineCandidateResult {
  inventoryRelationId: number | null;
  locationId: number | null;
  locationCode: string | null;
  batchNo: string | null;
  availableQuantity: number;
  candidateRank: number | null;
  selected: boolean;
  allocatedQuantity: number;
  rejectionReason: CandidateRejectionReason | "not_needed" | null;
  explanation: CandidateExplanation | null;
}

export interface AllocationLinePlan {
  orderLineId: number;
  productId: number;
  requestedQuantity: number;
  plannedQuantity: number;
  shortQuantity: number;
  candidates: AllocationLineCandidateResult[];
}

export interface AllocationPreviewResult {
  orderId: number;
  strategyCode: AllocationStrategyCode;
  allowPartial: boolean;
  lines: AllocationLinePlan[];
  totals: {
    requestedQuantity: number;
    plannedQuantity: number;
    shortQuantity: number;
  };
  wouldFullyAllocate: boolean;
}

export interface ManualAllocationOverride {
  orderLineId: number;
  inventoryRelationId: number;
  quantity: number;
}

export interface CommitAllocationInput {
  orderId: number;
  strategyCode: AllocationStrategyCode;
  allowPartial: boolean;
  /** Optimistic concurrency guard against the order row's updated_at seen by the caller. */
  expectedOrderUpdatedAt?: string | null;
  manualOverrides?: ManualAllocationOverride[];
  actor?: string | null;
}

export interface AllocationLineOutcome {
  orderLineId: number;
  requestedQuantity: number;
  allocatedQuantity: number;
  shortQuantity: number;
}

export interface CommitAllocationResult {
  outcome: "allocated" | "shortage";
  runId: number;
  runNo: string;
  orderId: number;
  orderStatus: string;
  lines: AllocationLineOutcome[];
  totals: {
    requestedQuantity: number;
    allocatedQuantity: number;
    shortageQuantity: number;
  };
}

export interface ReleaseAllocationInput {
  orderId: number;
  orderLineId?: number | null;
  actor?: string | null;
  reason?: string | null;
}

export interface ReleaseAllocationResult {
  orderId: number;
  releasedReservations: number;
  releasedQuantity: number;
}

export interface ReallocateInput {
  orderId: number;
  strategyCode: AllocationStrategyCode;
  allowPartial: boolean;
  expectedOrderUpdatedAt?: string | null;
  manualOverrides?: ManualAllocationOverride[];
  actor?: string | null;
  reason?: string | null;
}

export interface OutboundAllocationRow {
  id: number;
  allocation_no: string;
  run_id: number;
  order_id: number;
  order_line_id: number;
  inventory_relation_id: number;
  product_id: number;
  location_id: number;
  location_code: string;
  batch_no: string | null;
  quantity: number;
  status: AllocationRowStatus;
  reservation_id: number | null;
  strategy_code: AllocationStrategyCode;
  explanation: CandidateExplanation | null;
  released_at: string | null;
  released_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface OutboundAllocationRunRow {
  id: number;
  run_no: string;
  order_id: number;
  strategy_code: AllocationStrategyCode;
  status: AllocationRunStatus;
  allow_partial: boolean;
  requested_quantity_total: number;
  allocated_quantity_total: number;
  shortage_quantity_total: number;
  previous_run_id: number | null;
  actor: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface InventoryReservationRow {
  id: number;
  reservation_no: string;
  inventory_relation_id: number;
  product_id: number;
  location_id: number;
  batch_no: string | null;
  order_id: number;
  order_line_id: number;
  allocation_id: number | null;
  run_id: number;
  quantity: number;
  status: ReservationStatus;
  created_at: string;
  updated_at: string;
}

export interface OrderAllocationDetail {
  order_id: number;
  allocations: OutboundAllocationRow[];
  runs: OutboundAllocationRunRow[];
}
