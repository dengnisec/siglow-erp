export type AgingMode = "FIFO" | "FEFO";
export type FefoNullExpiryMode = "AFTER_DATED" | "BLOCK" | "TREAT_AS_FIFO";
export type UnknownCaseMode = "SKIP_FULL_CASE" | "BLOCK_IF_REQUIRED";
export type RouteMode =
  | "ORIGINAL"
  | "LOCATION_SORT"
  | "NEAREST_NEIGHBOR"
  | "DIJKSTRA"
  | "ZONE_AISLE";
export type DistanceQuality = "exact" | "estimated" | "unavailable";

export interface PickingPolicy {
  id: number;
  warehouseId: number;
  policyCode: string;
  active: boolean;
  currentVersion: number;
  versionId: number;
  version: number;
  primaryAgingMode: AgingMode;
  fullCaseFirst: boolean;
  agingBeforeFullCase: boolean;
  allowPartialAllocation: boolean;
  fefoNullExpiryMode: FefoNullExpiryMode;
  unknownCaseMode: UnknownCaseMode;
  topN: number;
  previewTtlSeconds: number;
  weightDistance: number;
  weightLocationCount: number;
  weightBatchCount: number;
  weightLayerCount: number;
  weightSplitCase: number;
  weightFragmentation: number;
  weightCongestion: number;
  weightOperatorLoad: number;
  weightFullCaseBonus: number;
  weightSameAisleBonus: number;
  weightCompleteLayerBonus: number;
  weightPriorityBonus: number;
  routeMode: RouteMode;
  createdAt: string;
  updatedAt: string;
}

export interface PickingPolicyInput {
  warehouseId: number;
  policyCode?: string;
  primaryAgingMode?: AgingMode;
  fullCaseFirst?: boolean;
  agingBeforeFullCase?: boolean;
  allowPartialAllocation?: boolean;
  fefoNullExpiryMode?: FefoNullExpiryMode;
  unknownCaseMode?: UnknownCaseMode;
  topN?: number;
  previewTtlSeconds?: number;
  weightDistance?: number;
  weightLocationCount?: number;
  weightBatchCount?: number;
  weightLayerCount?: number;
  weightSplitCase?: number;
  weightFragmentation?: number;
  weightCongestion?: number;
  weightOperatorLoad?: number;
  weightFullCaseBonus?: number;
  weightSameAisleBonus?: number;
  weightCompleteLayerBonus?: number;
  weightPriorityBonus?: number;
  routeMode?: RouteMode;
  createdBy?: string | null;
  active?: boolean;
}

export interface LayerCandidate {
  agingLayerId: number;
  inventoryRelationId: number;
  productId: number;
  locationId: number;
  locationCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  locationRole: string;
  batchNo: string | null;
  receivedAt: string | null;
  expiryDate: string | null;
  remainingQuantity: number;
  reservedLayerQuantity: number;
  availableLayerQuantity: number;
  relationOnHand: number;
  relationReserved: number;
  relationAvailable: number;
  unitsPerCarton: number | null;
  eligible: boolean;
  rejectionReason: string | null;
}

export interface PlannedPickLine {
  orderLineId: number;
  productId: number;
  inventoryRelationId: number;
  agingLayerId: number;
  locationId: number;
  locationCode: string;
  aisle: string;
  batchNo: string | null;
  receivedAt: string | null;
  expiryDate: string | null;
  quantity: number;
  fullCaseQuantity: number;
  looseUnitQuantity: number;
  routeSequence: number;
  distanceFromPrev: number;
  distanceQuality: DistanceQuality;
  score: number;
  reasons: string[];
}

export interface ScoreBreakdown {
  aging_violation_penalty: number;
  expiry_penalty: number;
  distance_cost: number;
  location_count_cost: number;
  batch_count_cost: number;
  layer_count_cost: number;
  split_case_cost: number;
  fragmentation_cost: number;
  congestion_cost: number;
  operator_load_cost: number;
  full_case_bonus: number;
  complete_layer_bonus: number;
  same_aisle_bonus: number;
  priority_bonus: number;
}

export interface PlanCandidateView {
  id: number;
  planRank: number;
  strategyLabel: string;
  totalScore: number;
  totalDistance: number | null;
  distanceQuality: DistanceQuality;
  locationCount: number;
  batchCount: number;
  layerCount: number;
  fullCaseQuantity: number;
  looseUnitQuantity: number;
  splitCount: number;
  allocatedQuantity: number;
  shortageQuantity: number;
  estimatedSeconds: number | null;
  congestionScore: number | null;
  positiveReasons: string[];
  warnings: string[];
  scoreBreakdown: ScoreBreakdown;
  lines: PlannedPickLine[];
  selected: boolean;
}

export interface OptimizationRunView {
  id: number;
  runNo: string;
  warehouseId: number;
  scopeType: "order" | "wave";
  orderId: number | null;
  waveId: number | null;
  policyId: number;
  policyVersion: number;
  mode: string;
  status: string;
  inputHash: string | null;
  candidatePlanCount: number;
  selectedPlanId: number | null;
  createdAt: string;
  expiresAt: string | null;
  committedAt: string | null;
  plans: PlanCandidateView[];
  comparisons?: Array<Record<string, unknown>>;
  warnings?: string[];
}

export interface SmartPickingDashboard {
  pendingOptimizeOrders: number;
  pendingOptimizeWaves: number;
  avgLocations: number | null;
  avgBatches: number | null;
  avgDistance: number | null;
  avgSplits: number | null;
  fullCasePickRatio: number | null;
  shortPickRate: number | null;
  reallocationSuccessRate: number | null;
  highCongestionTasks: number;
  expiredPreviews: number;
  dataIncompleteSkus: number;
}
