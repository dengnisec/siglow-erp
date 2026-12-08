/** Stage 20.1 ABC & turnover analysis types. */

export type AbcClassificationMethod =
  | "OUTBOUND_QUANTITY"
  | "OUTBOUND_FREQUENCY"
  | "OUTBOUND_VALUE"
  | "CURRENT_STOCK_VALUE"
  | "COMPOSITE_SCORE";

export type AbcClass = "A" | "B" | "C" | "UNCLASSIFIED";
export type XyzClass = "X" | "Y" | "Z" | "UNCLASSIFIED";
export type DataQuality = "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
export type LifecycleFlag =
  | "NEW"
  | "ACTIVE"
  | "SLOW"
  | "DORMANT"
  | "DISCONTINUED"
  | "NO_HISTORY";

export type AbcRunMode = "dry-run" | "preview" | "commit";
export type AbcRunStatus =
  | "draft"
  | "preview"
  | "running"
  | "completed"
  | "completed_with_warning"
  | "failed"
  | "cancelled";

export interface AbcPolicy {
  id: number;
  warehouseId: number;
  policyCode: string;
  analysisPeriodDays: number;
  comparisonPeriodDays: number | null;
  classificationMethod: AbcClassificationMethod;
  metricWeightQuantity: number;
  metricWeightFrequency: number;
  metricWeightValue: number;
  metricWeightMargin: number;
  aThresholdPercent: number;
  bThresholdPercent: number;
  xyzXMaxCv: number;
  xyzYMaxCv: number;
  minimumHistoryDays: number;
  minimumTransactionCount: number;
  includeReturns: boolean;
  includeReversals: boolean;
  includeAdjustments: boolean;
  excludeCancelled: boolean;
  highDosDays: number;
  lowDosDays: number;
  lowMovementOutboundDays: number;
  timezone: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AbcPolicyInput {
  warehouseId: number;
  policyCode?: string;
  analysisPeriodDays?: number;
  classificationMethod?: AbcClassificationMethod;
  metricWeightQuantity?: number;
  metricWeightFrequency?: number;
  metricWeightValue?: number;
  metricWeightMargin?: number;
  aThresholdPercent?: number;
  bThresholdPercent?: number;
  xyzXMaxCv?: number;
  xyzYMaxCv?: number;
  minimumHistoryDays?: number;
  minimumTransactionCount?: number;
  includeReturns?: boolean;
  includeReversals?: boolean;
  includeAdjustments?: boolean;
  excludeCancelled?: boolean;
  highDosDays?: number;
  lowDosDays?: number;
  lowMovementOutboundDays?: number;
  timezone?: string;
  active?: boolean;
}

export interface AbcCalculationRun {
  id: number;
  runNo: string;
  warehouseId: number;
  policyId: number;
  mode: AbcRunMode;
  status: AbcRunStatus;
  periodStart: string;
  periodEnd: string;
  classificationMethod: AbcClassificationMethod;
  aThresholdPercent: number;
  bThresholdPercent: number;
  payloadHash: string | null;
  productCount: number;
  classifiedCount: number;
  unclassifiedCount: number;
  warningCount: number;
  dataQuality: DataQuality;
  sourceCoverage: number | null;
  averageInventoryMethod: string;
  previewJson: string | null;
  errorMessage: string | null;
  classificationVersion: number | null;
  startedBy: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AbcProductMetricRow {
  productId: number;
  productReference: string;
  productName: string;
  warehouseId: number;
  currentOnHand: number;
  availableQuantity: number;
  reservedQuantity: number;
  outboundQuantityPeriod: number;
  outboundOrderCount: number;
  outboundShipmentCount: number;
  outboundActiveDays: number;
  averageDailyOutbound: number | null;
  lastOutboundAt: string | null;
  lastInboundAt: string | null;
  daysSinceLastOutbound: number | null;
  daysSinceLastMovement: number | null;
  netOutboundQuantity: number;
  inventoryAgeWeightedAverage: number | null;
  oldestStockAgeDays: number | null;
  unitCost: number | null;
  currentStockValue: number | null;
  averageInventoryQuantity: number | null;
  averageInventoryEstimated: boolean;
  inventoryTurnover: number | null;
  daysInventoryOutstanding: number | null;
  daysOfSupplyAvailable: number | null;
  daysOfSupplyStatus: string | null;
  turnoverStatus: string | null;
  metricScore: number | null;
  cumulativeContributionPercent: number | null;
  abcClass: AbcClass;
  xyzClass: XyzClass;
  abcXyz: string;
  lifecycleFlag: LifecycleFlag;
  dataQuality: DataQuality;
  recommendations: string[];
}

export interface AbcDashboard {
  warehouseId: number;
  runId: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  calculatedAt: string | null;
  dataQuality: DataQuality;
  sourceCoverage: number | null;
  countA: number;
  countB: number;
  countC: number;
  countUnclassified: number;
  avgInventoryTurnover: number | null;
  avgDaysInventoryOutstanding: number | null;
  noTurnoverSkuCount: number;
  highStockLowMovementCount: number;
  lowStockHighMovementCount: number;
  aOutOfStockCount: number;
  cAgedOver180Count: number;
  dataIncompleteCount: number;
  sellThroughSkuRate: number | null;
  distribution: Array<{ abcClass: string; count: number; outboundShare: number }>;
  xyzMatrix: Array<{ abcXyz: string; count: number }>;
}

export interface AbcAnalysisFilter {
  warehouseId: number;
  runId?: number | null;
  abcClass?: AbcClass | null;
  xyzClass?: XyzClass | null;
  lifecycle?: LifecycleFlag | null;
  dataQuality?: DataQuality | null;
  noMovement?: boolean;
  page?: number;
  pageSize?: number;
}
