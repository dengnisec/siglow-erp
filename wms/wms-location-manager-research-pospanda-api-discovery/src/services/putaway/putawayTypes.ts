export type PutawaySourceType =
  | "receiving"
  | "initial_inventory"
  | "return"
  | "transfer_arrival"
  | "manual";

export type PutawayTaskStatus =
  | "pending"
  | "ready"
  | "recommended"
  | "in_progress"
  | "partially_completed"
  | "completed"
  | "blocked"
  | "cancelled"
  | "conflict";

export type UnknownDataStrategy =
  | "BLOCK_IF_UNKNOWN"
  | "ALLOW_WITH_WARNING"
  | "USE_CONFIGURED_FALLBACK";

export type PutawayOverrideReason =
  | "physical_obstruction"
  | "temporary_location_issue"
  | "operator_efficiency"
  | "location_label_problem"
  | "capacity_data_incorrect"
  | "supervisor_instruction"
  | "other";

export type KnowledgeState = "known" | "partial" | "unknown";

export interface PutawayPolicy {
  id: number;
  warehouseId: number;
  policyCode: string;
  topN: number;
  capacitySafetyMarginPercent: number;
  weightSameProduct: number;
  weightSameBatch: number;
  weightAbcProximity: number;
  weightPickingDistance: number;
  weightCapacityFit: number;
  weightEmptyLocation: number;
  weightLowFragmentation: number;
  weightLowLevelHeavy: number;
  weightExpiryAccess: number;
  unknownDimensionStrategy: UnknownDataStrategy;
  unknownWeightStrategy: UnknownDataStrategy;
  fallbackWeightG: number | null;
  fallbackVolumeCm3: number | null;
  allowMixedSku: boolean;
  allowMixedBatch: boolean;
  sameProductFirst: boolean;
  sameBatchFirst: boolean;
  recommendationTtlSeconds: number;
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PutawayPolicyInput {
  warehouseId: number;
  policyCode?: string;
  topN?: number;
  capacitySafetyMarginPercent?: number;
  weightSameProduct?: number;
  weightSameBatch?: number;
  weightAbcProximity?: number;
  weightPickingDistance?: number;
  weightCapacityFit?: number;
  weightEmptyLocation?: number;
  weightLowFragmentation?: number;
  weightLowLevelHeavy?: number;
  weightExpiryAccess?: number;
  unknownDimensionStrategy?: UnknownDataStrategy;
  unknownWeightStrategy?: UnknownDataStrategy;
  fallbackWeightG?: number | null;
  fallbackVolumeCm3?: number | null;
  allowMixedSku?: boolean;
  allowMixedBatch?: boolean;
  sameProductFirst?: boolean;
  sameBatchFirst?: boolean;
  recommendationTtlSeconds?: number;
  active?: boolean;
}

export interface PutawayTask {
  id: number;
  taskNo: string;
  warehouseId: number;
  sourceType: PutawaySourceType;
  sourceId: string | null;
  sourceLineId: string | null;
  inventoryRelationId: number | null;
  productId: number;
  batchNo: string | null;
  expiryDate: string | null;
  quantityToPutaway: number;
  quantityPutaway: number;
  remainingQuantity: number;
  currentLocationId: number;
  status: PutawayTaskStatus;
  priority: number;
  policyId: number | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  productReference?: string;
  productName?: string;
  currentLocationCode?: string;
  abcClass?: string | null;
  xyzClass?: string | null;
}

export interface PutawayTaskItem {
  id: number;
  taskId: number;
  executionNo: number;
  targetLocationId: number;
  quantity: number;
  recommendationRunId: number | null;
  recommendationId: number | null;
  inventoryTransactionOutId: number | null;
  inventoryTransactionInId: number | null;
  correlationId: string | null;
  operatorId: string | null;
  deviceId: string | null;
  clientEventId: string | null;
  createdAt: string;
  targetLocationCode?: string;
}

export interface ScoreBreakdown {
  CAPACITY_FIT: number;
  SAME_PRODUCT: number;
  SAME_BATCH: number;
  EXISTING_HOME: number;
  ABC_PROXIMITY: number;
  PICKING_DISTANCE: number;
  EMPTY_LOCATION: number;
  LOW_FRAGMENTATION: number;
  LOW_LEVEL_FOR_HEAVY: number;
  EXPIRY_ACCESSIBILITY: number;
  ZONE_PREFERENCE: number;
  OCCUPANCY_BALANCE: number;
  REPLENISHMENT_DISTANCE: number;
}

export interface PutawayCandidateView {
  id: number;
  runId: number;
  taskId: number;
  locationId: number;
  locationCode: string;
  locationRole: string;
  level: number;
  aisle: string;
  rank: number;
  totalScore: number;
  scoreBreakdown: ScoreBreakdown;
  positiveReasons: string[];
  warnings: string[];
  remainingUnits: number | null;
  remainingWeightG: number | null;
  remainingVolumeCm3: number | null;
  distanceEstimated: boolean;
  distanceScore: number | null;
}

export interface PutawayRecommendationRun {
  id: number;
  runNo: string;
  warehouseId: number;
  taskId: number | null;
  policyId: number;
  mode: "preview" | "batch_preview" | "commit_binding";
  status: "draft" | "preview" | "completed" | "completed_with_warning" | "failed" | "expired";
  inputHash: string | null;
  inventorySnapshotRevision: string | null;
  locationSnapshotHash: string | null;
  candidateCount: number;
  recommendedLocationId: number | null;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
  candidates?: PutawayCandidateView[];
  warnings?: string[];
}

export interface LocationOccupancy {
  locationId: number;
  currentUnits: number;
  currentWeightG: number;
  currentVolumeCm3: number;
  currentCartons: number;
  currentPallets: number;
  reservedUnits: number;
  reservedWeightG: number;
  reservedVolumeCm3: number;
}

export interface LocationCapacitySnapshot {
  locationId: number;
  locationCode: string;
  warehouseId: number;
  status: string;
  locationRole: string;
  level: number;
  aisle: string;
  zone: number;
  position: number;
  capacityMode: string;
  maxWeightG: number | null;
  maxVolumeCm3: number | null;
  maxUnits: number | null;
  maxCartons: number | null;
  maxPallets: number | null;
  maxLengthMm: number | null;
  maxWidthMm: number | null;
  maxHeightMm: number | null;
  occupancy: LocationOccupancy;
  remainingUnits: number | null;
  remainingWeightG: number | null;
  remainingVolumeCm3: number | null;
  remainingCartons: number | null;
  remainingPallets: number | null;
}

export interface ProductPutawayAttrs {
  productId: number;
  reference: string;
  name: string;
  barcode: string | null;
  weightG: number | null;
  volumeCm3: number | null;
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
  unitsPerCarton: number | null;
  isFragile: boolean;
  isHeavy: boolean;
  isHazardous: boolean;
  isHighValue: boolean;
  weightKnowledge: KnowledgeState;
  dimensionKnowledge: KnowledgeState;
}

export interface CreatePutawayTaskInput {
  warehouseId: number;
  sourceType: PutawaySourceType;
  sourceId?: string | null;
  sourceLineId?: string | null;
  inventoryRelationId?: number | null;
  productId: number;
  batchNo?: string | null;
  expiryDate?: string | null;
  quantityToPutaway: number;
  currentLocationId: number;
  priority?: number;
  policyId?: number | null;
  createdBy?: string | null;
}

export interface RecommendPreviewInput {
  taskId: number;
  quantity?: number | null;
  policyId?: number | null;
  actor?: string | null;
  topN?: number | null;
}

export interface BatchRecommendPreviewInput {
  warehouseId: number;
  taskIds: number[];
  policyId?: number | null;
  actor?: string | null;
  onProgress?: (done: number, total: number) => void;
}

export interface ExecutePutawayInput {
  taskId: number;
  targetLocationId: number;
  quantity: number;
  recommendationRunId?: number | null;
  candidateId?: number | null;
  overrideReasonCode?: PutawayOverrideReason | null;
  overrideReasonNote?: string | null;
  scannedSourceLocationId?: number | null;
  scannedProductId?: number | null;
  scannedBatchNo?: string | null;
  deviceId: string;
  clientEventId: string;
  operatorId?: string | null;
  operatorName?: string | null;
  role?: string | null;
}

export const BLOCKED_PUTAWAY_ROLES = new Set([
  "blocked",
  "quarantine",
  "damaged",
  "non_pickable",
  "quality_control",
]);

export const STAGING_ROLES = new Set(["receiving", "returns"]);

export const STORAGE_ROLES = new Set(["storage", "picking"]);
