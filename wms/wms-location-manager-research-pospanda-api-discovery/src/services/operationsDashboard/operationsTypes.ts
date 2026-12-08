/** Stage 20.7 operations dashboard / alert types. */

export const OPS_SEVERITIES = ["critical", "error", "warning", "info"] as const;
export type OpsSeverity = (typeof OPS_SEVERITIES)[number];

export const OPS_ALERT_STATUSES = [
  "open",
  "acknowledged",
  "in_progress",
  "snoozed",
  "resolved",
  "closed",
  "reopened",
  "obsolete",
] as const;
export type OpsAlertStatus = (typeof OPS_ALERT_STATUSES)[number];

export const OPS_OPEN_STATUSES: OpsAlertStatus[] = [
  "open",
  "acknowledged",
  "in_progress",
  "snoozed",
  "reopened",
];

/** Business rule codes (subset always evaluated; policies can disable). */
export const OPS_RULE_CODES = [
  "OUT_OF_STOCK",
  "LOW_STOCK",
  "BELOW_SAFETY_STOCK",
  "EXCESS_STOCK",
  "NEGATIVE_AVAILABLE_RISK",
  "RESERVATION_EXCEEDS_AVAILABLE",
  "HIGH_DAYS_OF_SUPPLY",
  "ZERO_DEMAND_WITH_STOCK",
  "FAST_MOVING_LOW_STOCK",
  "ABC_A_OUT_OF_STOCK",
  "ABC_A_LOW_COVERAGE",
  "ABC_C_EXCESS_STOCK",
  "AGING_OVER_90_DAYS",
  "AGING_OVER_180_DAYS",
  "AGING_OVER_365_DAYS",
  "SLOW_MOVING_STOCK",
  "DEAD_STOCK",
  "EXPIRING_30_DAYS",
  "EXPIRING_60_DAYS",
  "EXPIRED_STOCK",
  "AGING_SOURCE_UNKNOWN",
  "AGING_LAYER_MISMATCH",
  "LOCATION_CAPACITY_EXCEEDED",
  "LOCATION_CAPACITY_UNKNOWN",
  "LOCATION_BLOCKED_WITH_STOCK",
  "LOCATION_INACTIVE_WITH_STOCK",
  "UNMAPPED_ACTIVE_LOCATION",
  "PICKING_TASK_OVERDUE",
  "PICKING_SHORT_RATE_HIGH",
  "PICKING_REALLOCATION_RATE_HIGH",
  "PICKING_CONGESTION_HIGH",
  "PUTAWAY_TASK_OVERDUE",
  "PUTAWAY_CAPACITY_CONFLICT",
  "PUTAWAY_NO_ELIGIBLE_LOCATION",
  "CYCLE_COUNT_OVERDUE",
  "ABC_A_COUNT_OVERDUE",
  "HIGH_VARIANCE_LOCATION",
  "RECOUNT_REQUIRED",
  "APPROVAL_PENDING",
  "COUNT_ACCURACY_BELOW_TARGET",
  "REPLENISHMENT_REQUIRED",
  "REPLENISHMENT_CRITICAL",
  "REPLENISHMENT_OVERDUE",
  "REPLENISHMENT_SOURCE_UNAVAILABLE",
  "PICK_FACE_STOCKOUT_RISK",
  "INVENTORY_ACCURACY_BELOW_TARGET",
  "REVISION_CONFLICT_RATE_HIGH",
  "ADJUSTMENT_RATE_HIGH",
  "UNKNOWN_SOURCE_STOCK_HIGH",
] as const;

export type OpsRuleCode = (typeof OPS_RULE_CODES)[number];

export type OpsModule =
  | "inventory"
  | "aging"
  | "capacity"
  | "picking"
  | "putaway"
  | "cycle_count"
  | "replenishment"
  | "accuracy"
  | "abc";

export interface OpsAlertCandidate {
  ruleCode: OpsRuleCode;
  module: OpsModule;
  severity: OpsSeverity;
  entityType: string;
  entityId: string;
  scopeKey: string;
  dedupeKey: string;
  title: string;
  message: string;
  currentMetric: number | null;
  thresholdMetric: number | null;
  metricUnit: string | null;
  evidence: Record<string, unknown>;
  recommendation?: {
    code: string;
    reason: string;
    suggestedAction: string;
    targetModule: string;
    targetNavigation: string;
  };
}

export interface OpsKpiBundle {
  inventory: Record<string, number | null>;
  space: Record<string, number | null>;
  putaway: Record<string, number | null>;
  picking: Record<string, number | null>;
  cycleCount: Record<string, number | null>;
  replenishment: Record<string, number | null>;
  accuracy: Record<string, number | null>;
  risk: Record<string, number | null>;
  dataQuality: string;
  generatedAt: string;
  timezone: string;
  amountMetricsEnabled: boolean;
  amountMetricsNote: string;
}

export type TimeRangePreset =
  | "today"
  | "yesterday"
  | "last_7_days"
  | "last_30_days"
  | "last_90_days"
  | "current_month"
  | "previous_month"
  | "custom";
