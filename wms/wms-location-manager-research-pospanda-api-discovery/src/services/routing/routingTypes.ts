/** Stage 19.3 routing engine shared types. */

export type RouteStrategyCode =
  | "LOCATION_SEQUENCE"
  | "ZONE_AISLE"
  | "NEAREST_NEIGHBOR"
  | "SHORTEST_PATH"
  | "S_SHAPE"
  | "RETURN"
  | "MANUAL";

/** Strategies that are fully implemented and may be shown as formal options. */
export const IMPLEMENTED_ROUTE_STRATEGIES: ReadonlySet<RouteStrategyCode> = new Set([
  "LOCATION_SEQUENCE",
  "ZONE_AISLE",
  "NEAREST_NEIGHBOR",
  "SHORTEST_PATH",
  "MANUAL",
]);

export type LocationMappingStatus =
  | "mapped"
  | "virtual_mapped"
  | "unmapped"
  | "inactive_node"
  | "ambiguous";

export type RouteWarningCode =
  | "heuristic_route"
  | "virtual_start_node"
  | "missing_start_node"
  | "missing_end_node"
  | "location_node_missing"
  | "location_node_ambiguous"
  | "route_unreachable"
  | "route_edge_blocked"
  | "warehouse_map_missing"
  | "fefo_degraded"
  | "strategy_degraded"
  | "incomplete_allocation"
  | "estimated_cost_only";

export type RouteConflictCode =
  | "location_node_missing"
  | "location_node_ambiguous"
  | "route_unreachable"
  | "warehouse_map_changed"
  | "allocation_snapshot_changed"
  | "reservation_released"
  | "location_inactive"
  | "location_warehouse_mismatch"
  | "duplicate_route_stop"
  | "missing_allocation_in_route"
  | "route_order_invalid"
  | "order_not_allocated"
  | "legacy_routing_bypass_attempt"
  | "strategy_not_implemented";

export interface AllocationSnapshotItem {
  allocationId: number;
  reservationId: number | null;
  orderLineId: number;
  productId: number;
  locationId: number;
  locationCode: string;
  batchNo: string | null;
  quantity: number;
  inventoryRelationId: number;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  pickingPriority: number;
  locationStatus: string;
  warehouseId: number;
}

export interface MappedPickStop {
  locationId: number;
  locationCode: string;
  nodeId: number | null;
  mappingStatus: LocationMappingStatus;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  pickingPriority: number;
  x: number | null;
  y: number | null;
  sequenceHint: number;
  allocations: AllocationSnapshotItem[];
  totalQuantity: number;
}

export interface PlannedRouteStop {
  sequenceNo: number;
  stopType: "start" | "pick" | "transition" | "packing" | "end";
  locationId: number | null;
  locationCode: string | null;
  nodeId: number | null;
  zoneId: number | null;
  allocationCount: number;
  totalQuantity: number;
  estimatedArrivalCost: number | null;
  instruction: string;
  explanation: Record<string, unknown>;
  allocations: AllocationSnapshotItem[];
}

export interface RoutePreviewResult {
  orderId: number;
  warehouseId: number;
  strategyCode: RouteStrategyCode;
  routeProfileId: number | null;
  mapVersion: string;
  allocationSnapshotHash: string;
  previewToken: string;
  heuristic: boolean;
  usesRealMap: boolean;
  estimatedCost: number | null;
  estimatedDistance: number | null;
  stopCount: number;
  locationCount: number;
  stops: PlannedRouteStop[];
  warnings: Array<{ code: RouteWarningCode; message: string }>;
  conflicts: Array<{ code: RouteConflictCode; message: string }>;
  explanation: Record<string, unknown>;
  incomplete: boolean;
}

export interface CommitRouteInput {
  orderId: number;
  strategyCode: RouteStrategyCode;
  routeProfileId?: number | null;
  previewToken?: string | null;
  manualStopOrder?: number[] | null;
  actor?: string | null;
  triggerType?: "manual" | "automatic" | "recalculate" | "allocation_changed" | "map_changed" | "system";
}

export interface CommitRouteResult {
  routeId: number;
  routeNo: string;
  runId: number;
  runNo: string;
  status: string;
  stopCount: number;
  allocationSnapshotHash: string;
  mapVersion: string;
}

export interface OrderRouteDetail {
  order_id: number;
  routing_status: string;
  routes: Array<Record<string, unknown>>;
  runs: Array<Record<string, unknown>>;
  active_route: Record<string, unknown> | null;
  stops: Array<Record<string, unknown>>;
  stop_allocations: Array<Record<string, unknown>>;
}
