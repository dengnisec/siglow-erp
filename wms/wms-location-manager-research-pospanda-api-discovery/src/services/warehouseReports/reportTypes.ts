export type ReportCategory =
  | "inventory"
  | "aging"
  | "abc_turnover"
  | "space"
  | "inbound_putaway"
  | "picking"
  | "cycle_count"
  | "replenishment"
  | "operations";

export type ReportFormat = "csv" | "xlsx" | "pdf";

export type DataQuality =
  | "ok"
  | "partial"
  | "estimated"
  | "unknown"
  | "unavailable"
  | "no_activity"
  | "not_applicable";

export type DatePreset =
  | "today"
  | "yesterday"
  | "last_7_days"
  | "last_30_days"
  | "last_90_days"
  | "current_month"
  | "previous_month"
  | "current_year"
  | "custom";

export interface ReportQuery {
  warehouseIds: number[];
  datePreset?: DatePreset;
  dateFrom?: string | null;
  dateTo?: string | null;
  timezone?: string;
  productIds?: number[];
  references?: string[];
  barcodes?: string[];
  batches?: string[];
  locationIds?: number[];
  zones?: string[];
  aisles?: string[];
  abc?: string[];
  xyz?: string[];
  agingBuckets?: string[];
  status?: string[];
  severity?: string[];
  operators?: string[];
  taskTypes?: string[];
  columns?: string[];
  sort?: Array<{ field: string; dir: "asc" | "desc" }>;
  groupBy?: string[];
  pageSize?: number;
  cursor?: { createdAt: string; id: number } | null;
  includeCost?: boolean;
  includeBlindCountSnapshot?: boolean;
  includeOperatorMetrics?: boolean;
}

export interface ReportColumn {
  key: string;
  labelKey: string;
  type: "string" | "number" | "date" | "boolean";
  sensitive?: "cost" | "blind_count" | "operator" | "sensitive";
}

export interface DatasetResult {
  columns: ReportColumn[];
  rows: Array<Record<string, unknown>>;
  nextCursor: { createdAt: string; id: number } | null;
  rowCount: number;
  estimatedTotal: number | null;
  dataQuality: DataQuality;
  sourceCoverage: string;
  datasetVersion: string;
  estimatedFields: string[];
  unknownFields: string[];
  warnings: string[];
  summary?: Record<string, unknown>;
}

export interface ReportDefinitionMeta {
  reportCode: string;
  nameKey: string;
  descriptionKey: string;
  category: ReportCategory;
  datasetVersion: string;
  allowedDimensions: string[];
  allowedMeasures: string[];
  allowedFilters: string[];
  defaultColumns: string[];
  defaultSort: Array<{ field: string; dir: "asc" | "desc" }>;
  supportedFormats: ReportFormat[];
  permissionCode: string;
  supportsKeyset: boolean;
  builderKey: string;
}

export const ALL_REPORT_CODES = [
  "INVENTORY_BALANCE",
  "INVENTORY_BY_WAREHOUSE",
  "INVENTORY_BY_LOCATION",
  "INVENTORY_BY_PRODUCT",
  "INVENTORY_BY_BATCH",
  "INVENTORY_AVAILABLE_RESERVED",
  "INVENTORY_TRANSACTION_LEDGER",
  "INVENTORY_ADJUSTMENT_HISTORY",
  "INVENTORY_DAILY",
  "INVENTORY_MONTHLY",
  "INVENTORY_AGING",
  "AGING_BY_BUCKET",
  "SLOW_MOVING",
  "DEAD_STOCK",
  "EXPIRING_STOCK",
  "EXPIRED_STOCK",
  "UNKNOWN_AGING_SOURCE",
  "ABC_CLASSIFICATION",
  "ABC_XYZ_MATRIX",
  "INVENTORY_TURNOVER",
  "DAYS_OF_SUPPLY",
  "HIGH_STOCK_LOW_MOVEMENT",
  "LOW_STOCK_HIGH_MOVEMENT",
  "LOCATION_OCCUPANCY",
  "CAPACITY_UTILIZATION",
  "UNMAPPED_LOCATIONS",
  "OVER_CAPACITY_LOCATIONS",
  "WAREHOUSE_HEATMAP_DATA",
  "INBOUND_SUMMARY",
  "PUTAWAY_PERFORMANCE",
  "PUTAWAY_OVERRIDE",
  "PUTAWAY_FAILURE",
  "RECEIVING_TO_PUTAWAY_TIME",
  "PICKING_PERFORMANCE",
  "PICKING_TASK_DETAIL",
  "WAVE_PERFORMANCE",
  "SHORT_PICK",
  "REALLOCATION",
  "ROUTE_DISTANCE",
  "FULL_CASE_PICK_RATE",
  "CYCLE_COUNT_PLAN",
  "CYCLE_COUNT_RESULT",
  "COUNT_VARIANCE",
  "COUNT_ACCURACY",
  "RECOUNT",
  "INVENTORY_ADJUSTMENT_FROM_COUNT",
  "REPLENISHMENT_TASK",
  "REPLENISHMENT_PERFORMANCE",
  "PICK_FACE_STOCKOUT",
  "WAVE_BLOCKED_BY_REPLENISHMENT",
  "OPERATIONS_KPI",
  "OPERATIONS_ALERTS",
  "ALERT_RESOLUTION",
  "WAREHOUSE_DAILY_SUMMARY",
  "WAREHOUSE_MONTHLY_SUMMARY",
] as const;

export type ReportCode = (typeof ALL_REPORT_CODES)[number];
