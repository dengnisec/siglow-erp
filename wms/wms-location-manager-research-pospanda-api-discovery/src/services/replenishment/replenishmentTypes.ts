export type ReplenishmentTriggerType =
  | "MIN_MAX"
  | "SAFETY_STOCK"
  | "ORDER_DRIVEN"
  | "WAVE_DRIVEN"
  | "SHORT_PICK_RECOVERY"
  | "MANUAL"
  | "SCHEDULED_REVIEW";

export type ReplenishmentTaskStatus =
  | "draft"
  | "ready"
  | "assigned"
  | "in_progress"
  | "partially_completed"
  | "completed"
  | "cancelled"
  | "blocked"
  | "conflict"
  | "stale";

export type ReplenishmentPriorityCode =
  | "critical"
  | "urgent"
  | "high"
  | "normal"
  | "low";

export type ReplenishmentAgingStrategy = "FIFO" | "FEFO" | "SAME_BATCH_FIRST";

export type WaveShortageStrategy =
  | "BLOCK_WAVE_UNTIL_REPLENISHED"
  | "ALLOW_RESERVE_LOCATION_PICK"
  | "ALLOW_PARTIAL_WAVE";

export type UnknownCapacityStrategy =
  | "BLOCK_IF_UNKNOWN"
  | "ALLOW_WITH_WARNING"
  | "USE_FALLBACK";

export const DEFAULT_SOURCE_ROLES = ["storage"] as const;

export const EXCLUDED_SOURCE_ROLES = new Set([
  "picking",
  "receiving",
  "quality_control",
  "quarantine",
  "damaged",
  "returns",
  "blocked",
  "non_pickable",
]);

export interface ReplenishmentPolicy {
  id: number;
  policyNo: string;
  warehouseId: number;
  name: string;
  version: number;
  isActive: boolean;
  defaultMinimum: number;
  defaultMaximum: number;
  defaultSafetyStock: number;
  defaultTarget: number | null;
  abcADaysOfSupply: number;
  abcBDaysOfSupply: number;
  abcCDaysOfSupply: number;
  fullCaseFirst: boolean;
  agingStrategy: ReplenishmentAgingStrategy;
  sameBatchFirst: boolean;
  preferFewSources: boolean;
  weightFifoFefo: number;
  weightSameBatch: number;
  weightFullCase: number;
  weightSourceEmpty: number;
  weightFewSources: number;
  weightDistance: number;
  weightCongestion: number;
  weightCapacityFit: number;
  allowReserveDirectPick: boolean;
  waveShortageStrategy: WaveShortageStrategy;
  unknownCapacityStrategy: UnknownCapacityStrategy;
  fallbackMaxUnits: number | null;
  topN: number;
  taskMaxLines: number;
  recommendationTtlSeconds: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReplenishmentPolicyInput {
  warehouseId: number;
  name?: string;
  defaultMinimum?: number;
  defaultMaximum?: number;
  defaultSafetyStock?: number;
  defaultTarget?: number | null;
  abcADaysOfSupply?: number;
  abcBDaysOfSupply?: number;
  abcCDaysOfSupply?: number;
  fullCaseFirst?: boolean;
  agingStrategy?: ReplenishmentAgingStrategy;
  sameBatchFirst?: boolean;
  preferFewSources?: boolean;
  weightFifoFefo?: number;
  weightSameBatch?: number;
  weightFullCase?: number;
  weightSourceEmpty?: number;
  weightFewSources?: number;
  weightDistance?: number;
  weightCongestion?: number;
  weightCapacityFit?: number;
  allowReserveDirectPick?: boolean;
  waveShortageStrategy?: WaveShortageStrategy;
  unknownCapacityStrategy?: UnknownCapacityStrategy;
  fallbackMaxUnits?: number | null;
  topN?: number;
  taskMaxLines?: number;
  recommendationTtlSeconds?: number;
  createdBy?: string | null;
  isActive?: boolean;
}

export interface PickingFaceProfile {
  id: number;
  warehouseId: number;
  productId: number;
  locationId: number;
  isPrimary: boolean;
  minimumQuantity: number;
  maximumQuantity: number;
  safetyStockQuantity: number;
  targetQuantity: number | null;
  reorderPoint: number | null;
  preferredReplenishmentQuantity: number | null;
  caseQuantity: number | null;
  priority: number;
  policyId: number | null;
  active: boolean;
  batchConstraint: string | null;
  createdAt: string;
  updatedAt: string;
  productReference?: string | undefined;
  locationCode?: string | undefined;
}

export interface PickingFaceProfileInput {
  warehouseId: number;
  productId: number;
  locationId: number;
  isPrimary?: boolean;
  minimumQuantity: number;
  maximumQuantity: number;
  safetyStockQuantity?: number;
  targetQuantity?: number | null;
  reorderPoint?: number | null;
  preferredReplenishmentQuantity?: number | null;
  caseQuantity?: number | null;
  priority?: number;
  policyId?: number | null;
  active?: boolean;
  batchConstraint?: string | null;
}

export interface DemandSnapshot {
  onHandPicking: number;
  reservedPicking: number;
  availablePicking: number;
  openDemand: number;
  waveDemand: number;
  activeReplenishmentIn: number;
  activeReplenishmentOut: number;
  projectedAvailable: number;
  replenishmentNeed: number;
  targetQuantity: number;
  minimumQuantity: number;
  maximumQuantity: number;
  safetyStockQuantity: number;
  triggerType: ReplenishmentTriggerType;
  reasons: string[];
  warnings: string[];
}

export interface SourceCandidateScore {
  sourceLocationId: number;
  locationCode: string;
  inventoryRelationId: number;
  agingLayerId: number | null;
  batchNo: string | null;
  quantity: number;
  availableQuantity: number;
  totalScore: number;
  scoreBreakdown: Record<string, number>;
  distanceQuality: number | null;
  reasons: string[];
  warnings: string[];
}

export interface ReplenishmentPreviewResult {
  runId: number;
  runNo: string;
  inputHash: string;
  mode: "preview" | "batch_preview";
  status: string;
  suggestions: Array<Record<string, unknown>>;
  expiresAt: string | null;
}

export interface ReplenishmentCommitResult {
  runId: number;
  runNo: string;
  inputHash: string;
  taskIds: number[];
  suggestionCount: number;
  duplicate: boolean;
}
