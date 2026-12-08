export type CycleCountType =
  | "FULL"
  | "CYCLE"
  | "SPOT"
  | "BLIND"
  | "RECOUNT"
  | "QUICK"
  | "DETAILED"
  | "EXCEPTION_DRIVEN";

export type CycleCountPlanStatus =
  | "draft"
  | "preview"
  | "published"
  | "in_progress"
  | "completed"
  | "cancelled"
  | "conflict";

export type CycleCountTaskStatus =
  | "pending"
  | "assigned"
  | "in_progress"
  | "pending_review"
  | "recount_required"
  | "pending_approval"
  | "adjustment_pending"
  | "completed"
  | "cancelled"
  | "conflict";

export type ConflictStrategy =
  | "SNAPSHOT_ONLY"
  | "CONFLICT_ON_CHANGE"
  | "SOFT_FREEZE"
  | "HARD_FREEZE";

export interface RiskWeights {
  abc_weight: number;
  value_weight: number;
  movement_weight: number;
  historical_variance_weight: number;
  aging_weight: number;
  short_pick_weight: number;
  reallocation_weight: number;
  location_exception_weight: number;
  days_since_last_count_weight: number;
}

export const DEFAULT_RISK_WEIGHTS: RiskWeights = {
  abc_weight: 30,
  value_weight: 15,
  movement_weight: 15,
  historical_variance_weight: 20,
  aging_weight: 10,
  short_pick_weight: 5,
  reallocation_weight: 5,
  location_exception_weight: 10,
  days_since_last_count_weight: 20,
};

export interface RecountRules {
  absolute_qty_threshold: number;
  percent_threshold: number;
  high_value_any_diff: boolean;
  abc_a_any_diff: boolean;
}

export const DEFAULT_RECOUNT_RULES: RecountRules = {
  absolute_qty_threshold: 5,
  percent_threshold: 5,
  high_value_any_diff: true,
  abc_a_any_diff: true,
};

export interface ApprovalRules {
  abc_a_any_diff: boolean;
  abc_b_percent: number;
  abc_c_percent: number;
  absolute_qty_threshold: number;
  value_threshold: number | null;
}

export const DEFAULT_APPROVAL_RULES: ApprovalRules = {
  abc_a_any_diff: true,
  abc_b_percent: 5,
  abc_c_percent: 10,
  absolute_qty_threshold: 10,
  value_threshold: null,
};

export interface CycleCountPolicy {
  id: number;
  policy_no: string;
  warehouse_id: number | null;
  name: string;
  version: number;
  is_active: number;
  abc_period_a_days: number;
  abc_period_b_days: number;
  abc_period_c_days: number;
  xyz_period_x_days: number;
  xyz_period_y_days: number;
  xyz_period_z_days: number;
  high_value_threshold: number | null;
  risk_weights: RiskWeights;
  recount_rules: RecountRules;
  approval_rules: ApprovalRules;
  blind_default: number;
  conflict_strategy: ConflictStrategy;
  task_max_sku: number;
  task_max_locations: number;
  recount_require_different_operator: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RiskBreakdown {
  abc: number;
  value: number;
  movement: number;
  historical_variance: number;
  aging: number;
  short_pick: number;
  reallocation: number;
  location_exception: number;
  days_since_last_count: number;
  total: number;
}

export interface PlanCandidate {
  product_id: number;
  location_id: number;
  batch_no: string | null;
  product_reference?: string;
  location_code?: string;
  abc_class: string | null;
  xyz_class: string | null;
  risk_score: number;
  risk_breakdown: RiskBreakdown;
  recommend_reasons: string[];
  last_count_at: string | null;
  historical_variance_rate: number | null;
  movement_frequency: number | null;
  aging_days: number | null;
  inventory_value: number | null;
  exception_codes: string[];
  estimated_minutes: number;
  snapshot_quantity?: number;
}

export interface CycleCountPlan {
  id: number;
  plan_no: string;
  warehouse_id: number;
  policy_id: number;
  policy_version: number;
  period_start: string;
  period_end: string;
  status: CycleCountPlanStatus;
  scope_type: string;
  planned_item_count: number;
  planned_location_count: number;
  estimated_duration_minutes: number | null;
  risk_threshold: number;
  created_by: string | null;
  created_at: string;
  published_at: string | null;
}

export interface CycleCountTask {
  id: number;
  task_no: string;
  plan_id: number;
  warehouse_id: number;
  stocktake_order_id: number | null;
  count_type: CycleCountType;
  is_blind: number;
  status: CycleCountTaskStatus;
  zone: string | null;
  aisle: string | null;
  priority: number;
  estimated_minutes: number | null;
  item_count: number;
  location_count: number;
  due_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  parent_task_id: number | null;
}

export interface CycleCountDashboard {
  planned_count: number;
  completed_count: number;
  overdue_count: number;
  pending_recount: number;
  pending_approval: number;
  variance_sku_count: number;
  gain_quantity: number;
  loss_quantity: number;
  item_accuracy_rate: number | null;
  recount_rate: number | null;
  adjustment_rate: number | null;
  high_risk_uncounted_locations: number;
  abc_a_overdue_skus: number;
}

/** Accuracy formulas (completed items only in denominator):
 * item_accuracy_rate = exact_match_completed / completed_items
 * quantity_accuracy_rate = 1 - sum(|diff|) / sum(snapshot) for completed with snapshot>0
 * location_accuracy_rate = locations_with_zero_net_diff / completed_locations
 * first_count_accuracy = first_exact / completed_with_first
 * recount_rate = recount_items / completed_items
 * adjustment_rate = adjusted_items / completed_items
 * conflict_rate = conflict_items / (completed_items + conflict_items)
 */
export interface CycleCountMetricsView {
  item_accuracy_rate: number | null;
  quantity_accuracy_rate: number | null;
  location_accuracy_rate: number | null;
  first_count_accuracy: number | null;
  recount_rate: number | null;
  adjustment_rate: number | null;
  conflict_rate: number | null;
  completed_item_count: number;
  variance_item_count: number;
  recount_item_count: number;
  adjusted_item_count: number;
  conflict_item_count: number;
  gain_quantity: number;
  loss_quantity: number;
}
