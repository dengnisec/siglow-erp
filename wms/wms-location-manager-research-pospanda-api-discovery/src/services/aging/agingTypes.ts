/** Stage 20.0 Inventory Aging types. */

export type AgingSourceType =
  | "RECEIVING"
  | "INITIAL_INVENTORY"
  | "INVENTORY_ADJUSTMENT"
  | "INVENTORY_TRANSFER"
  | "RETURN"
  | "REVERSAL"
  | "BATCH_RECEIPT"
  | "INVENTORY_TRANSACTION"
  | "AGING_SOURCE_UNKNOWN";

export type AgingConsumeStrategy = "FIFO" | "FEFO";

export type AgingAnomalyType =
  | "aging_source_missing"
  | "aging_layer_quantity_mismatch"
  | "aging_layer_negative_quantity"
  | "aging_layer_exceeds_on_hand"
  | "aging_expiry_before_receipt"
  | "aging_unknown_receipt_date"
  | "aging_outbound_layer_missing"
  | "aging_rebuild_conflict"
  | "aging_cost_missing";

export type SlowMovingRuleKind =
  | "NO_OUTBOUND_DAYS"
  | "NO_MOVEMENT_DAYS"
  | "AGE_DAYS"
  | "HIGH_QUANTITY";

export type ExpiryBucketCode =
  | "EXPIRED"
  | "0_30"
  | "31_60"
  | "61_90"
  | "90_PLUS"
  | "NO_EXPIRY";

export interface AgingLayer {
  id: number;
  layerNo: string;
  inventoryRelationId: number;
  warehouseId: number;
  locationId: number;
  productId: number;
  batchNo: string | null;
  sourceType: AgingSourceType;
  sourceId: string | null;
  sourceTransactionId: number | null;
  receivedAt: string | null;
  originalQuantity: number;
  remainingQuantity: number;
  unitCost: number | null;
  expiryDate: string | null;
  consumeStrategy: AgingConsumeStrategy;
  rebuildRunId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAgingLayerInput {
  inventoryRelationId: number;
  warehouseId: number;
  locationId: number;
  productId: number;
  batchNo?: string | null;
  sourceType: AgingSourceType;
  sourceId?: string | null;
  sourceTransactionId?: number | null;
  receivedAt?: string | null;
  quantity: number;
  unitCost?: number | null;
  expiryDate?: string | null;
  consumeStrategy?: AgingConsumeStrategy;
  rebuildRunId?: number | null;
  /** When true, allow received_at NULL (UNKNOWN source). */
  allowUnknownReceiptDate?: boolean;
}

export interface ConsumeAgingLayersInput {
  inventoryRelationId: number;
  quantity: number;
  strategy?: AgingConsumeStrategy;
  inventoryTransactionId?: number | null;
  sourceType: string;
  sourceId?: string | null;
  correlationId?: string | null;
  /** Stage 20.3: consume these layers first (reservation binding). */
  preferredLayerIds?: number[] | null;
}

export interface ConsumeAgingLayersResult {
  consumed: Array<{ layerId: number; quantity: number }>;
  missingQuantity: number;
  strategy: AgingConsumeStrategy;
}

export interface AgingBucketConfig {
  id: number;
  code: string;
  labelZh: string;
  labelIt: string;
  minDays: number;
  maxDays: number | null;
  sortOrder: number;
  active: boolean;
}

export interface SlowMovingRule {
  id: number;
  code: string;
  ruleKind: SlowMovingRuleKind;
  thresholdDays: number | null;
  thresholdQuantity: number | null;
  labelZh: string;
  labelIt: string;
  active: boolean;
  sortOrder: number;
}

export interface AgingAnalysisFilter {
  warehouseId?: number | null;
  zone?: number | null;
  aisle?: string | null;
  locationId?: number | null;
  productId?: number | null;
  batchNo?: string | null;
  ageBucketCode?: string | null;
  expiryBucketCode?: ExpiryBucketCode | null;
  slowMovingRuleCode?: string | null;
  sourceType?: AgingSourceType | null;
  unknownSourceOnly?: boolean;
  page?: number;
  pageSize?: number;
  asOf?: string | null;
}

export interface AgingDashboardMetrics {
  totalQuantity: number;
  qtyOver90: number;
  qtyOver180: number;
  qtyOver365: number;
  slowMovingSkuCount: number;
  expiringSkuCount: number;
  expiredSkuCount: number;
  unknownSourceQuantity: number;
  quantityByAgeBucket: Array<{ code: string; quantity: number; percentage: number }>;
}

export interface AgingRelationMetrics {
  inventoryRelationId: number;
  warehouseId: number;
  locationId: number;
  locationCode: string;
  zone: number | null;
  aisle: string | null;
  productId: number;
  productReference: string;
  productName: string;
  batchNo: string | null;
  currentQuantity: number;
  oldestStockAgeDays: number | null;
  youngestStockAgeDays: number | null;
  weightedAverageAgeDays: number | null;
  quantityByAgeBucket: Record<string, number>;
  percentageByAgeBucket: Record<string, number>;
  slowMovingFlags: string[];
  isAgeOld: boolean;
  isNoOutbound: boolean;
  isNoMovement: boolean;
  isHighQuantity: boolean;
  slowMovingQuantity: number;
  deadStockQuantity: number;
  expiringQuantity: number;
  expiredQuantity: number;
  expiryBucket: ExpiryBucketCode;
  daysToExpiry: number | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  lastMovementAt: string | null;
  daysSinceLastMovement: number | null;
  stockValue: number | null;
  agedStockValue: number | null;
  deadStockValue: number | null;
  unknownSourceQuantity: number;
  status: string;
  receivedAtDisplay: string | null;
}

export interface AgingRebuildScope {
  warehouseId?: number | null;
  productId?: number | null;
  locationId?: number | null;
  inventoryRelationIds?: number[];
}

export interface AgingRebuildRun {
  id: number;
  runNo: string;
  mode: "dry-run" | "preview" | "commit";
  status: string;
  scopeJson: string | null;
  checkpointRelationId: number | null;
  relationsTotal: number;
  relationsDone: number;
  layersCreated: number;
  layersUnknown: number;
  mismatches: number;
  previewJson: string | null;
  errorMessage: string | null;
  actor: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgingReconcileIssue {
  anomalyType: AgingAnomalyType;
  severity: "info" | "warning" | "error" | "critical";
  inventoryRelationId: number;
  productId: number;
  locationId: number;
  batchNo: string | null;
  onHand: number;
  layeredRemaining: number;
  details: Record<string, unknown>;
}

/** Whether Stage 19.2 Allocation selects true receipt layers. */
export const ALLOCATION_AGING_GRAIN = "inventory_relation_batch" as const;
export const ALLOCATION_AGING_NOTE =
  "FIFO/FEFO currently ranks product_locations.received_at/expiry_date (synced from aging layers). Selection remains relation/batch grain — not per Aging Layer. True layer-level pick is a follow-up.";
