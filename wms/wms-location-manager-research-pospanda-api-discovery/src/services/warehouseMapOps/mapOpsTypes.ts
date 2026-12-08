export const HEATMAP_METRIC_TYPES = [
  "occupancy_units",
  "capacity_utilization",
  "stock_quantity",
  "available_quantity",
  "reserved_quantity",
  "stock_value",
  "avg_age_days",
  "oldest_age_days",
  "slow_moving",
  "expiry_risk",
  "abc_distribution",
  "pick_frequency",
  "putaway_frequency",
  "congestion",
  "exceptions",
  "count_variance",
  "replenishment_need",
  "replenishment_frequency",
  "replenishment_delay",
] as const;

export type HeatmapMetricType = (typeof HEATMAP_METRIC_TYPES)[number];

export type PeriodCode = "7d" | "30d" | "90d" | "365d" | "custom";

export type DataQuality =
  | "known"
  | "partial"
  | "estimated"
  | "unknown"
  | "reconstructed"
  | "zero"
  | "no_activity"
  | "no_capacity"
  | "no_cost"
  | "unmapped"
  | "not_applicable";

export type HeatmapRunStatus =
  | "preview"
  | "running"
  | "completed"
  | "completed_with_warning"
  | "failed"
  | "expired";

export type NormalizationMethod =
  | "absolute_thresholds"
  | "min_max"
  | "percentile"
  | "log_scale";

export interface LegendBand {
  code: string;
  labelZh: string;
  labelIt: string;
  min: number | null;
  max: number | null;
  color: string;
  pattern: "solid" | "hatch" | "dots" | "cross";
}

/** Centralized colors — never scatter in components. Colorblind-safe-ish palette. */
export const HEATMAP_LEGENDS: Record<string, LegendBand[]> = {
  capacity_utilization: [
    { code: "unknown", labelZh: "容量未知", labelIt: "Capacità sconosciuta", min: null, max: null, color: "#9CA3AF", pattern: "dots" },
    { code: "0", labelZh: "0%", labelIt: "0%", min: 0, max: 0, color: "#E5E7EB", pattern: "solid" },
    { code: "1_25", labelZh: "1–25%", labelIt: "1–25%", min: 0.01, max: 25, color: "#BFDBFE", pattern: "solid" },
    { code: "26_50", labelZh: "26–50%", labelIt: "26–50%", min: 26, max: 50, color: "#93C5FD", pattern: "solid" },
    { code: "51_75", labelZh: "51–75%", labelIt: "51–75%", min: 51, max: 75, color: "#FCD34D", pattern: "solid" },
    { code: "76_90", labelZh: "76–90%", labelIt: "76–90%", min: 76, max: 90, color: "#F59E0B", pattern: "solid" },
    { code: "91_100", labelZh: "91–100%", labelIt: "91–100%", min: 91, max: 100, color: "#EA580C", pattern: "hatch" },
    { code: "over", labelZh: ">100% 异常", labelIt: ">100% anomalia", min: 100.01, max: null, color: "#DC2626", pattern: "cross" },
  ],
  stock_quantity: [
    { code: "zero", labelZh: "0", labelIt: "0", min: 0, max: 0, color: "#F3F4F6", pattern: "solid" },
    { code: "low", labelZh: "低", labelIt: "Basso", min: 1, max: null, color: "#A7F3D0", pattern: "solid" },
    { code: "mid", labelZh: "中", labelIt: "Medio", min: null, max: null, color: "#34D399", pattern: "solid" },
    { code: "high", labelZh: "高", labelIt: "Alto", min: null, max: null, color: "#059669", pattern: "hatch" },
    { code: "unknown", labelZh: "未知", labelIt: "Sconosciuto", min: null, max: null, color: "#9CA3AF", pattern: "dots" },
  ],
  avg_age_days: [
    { code: "fresh", labelZh: "0–30 天", labelIt: "0–30 gg", min: 0, max: 30, color: "#A7F3D0", pattern: "solid" },
    { code: "warm", labelZh: "31–90 天", labelIt: "31–90 gg", min: 31, max: 90, color: "#FCD34D", pattern: "solid" },
    { code: "aging", labelZh: "91–365 天", labelIt: "91–365 gg", min: 91, max: 365, color: "#F59E0B", pattern: "hatch" },
    { code: "old", labelZh: ">365 天", labelIt: ">365 gg", min: 366, max: null, color: "#DC2626", pattern: "cross" },
    { code: "empty", labelZh: "无库存", labelIt: "Vuoto", min: null, max: null, color: "#E5E7EB", pattern: "dots" },
  ],
  abc_distribution: [
    { code: "A", labelZh: "A 类为主", labelIt: "Prevalenza A", min: null, max: null, color: "#2563EB", pattern: "solid" },
    { code: "B", labelZh: "B 类为主", labelIt: "Prevalenza B", min: null, max: null, color: "#7C3AED", pattern: "solid" },
    { code: "C", labelZh: "C 类为主", labelIt: "Prevalenza C", min: null, max: null, color: "#9CA3AF", pattern: "solid" },
    { code: "UNCLASSIFIED", labelZh: "未分类", labelIt: "Non classificato", min: null, max: null, color: "#D1D5DB", pattern: "dots" },
    { code: "empty", labelZh: "无库存", labelIt: "Vuoto", min: null, max: null, color: "#F3F4F6", pattern: "solid" },
  ],
  pick_frequency: [
    { code: "no_activity", labelZh: "无拣货活动", labelIt: "Nessuna attività", min: 0, max: 0, color: "#F3F4F6", pattern: "solid" },
    { code: "low", labelZh: "低", labelIt: "Bassa", min: 1, max: null, color: "#C7D2FE", pattern: "solid" },
    { code: "mid", labelZh: "中", labelIt: "Media", min: null, max: null, color: "#818CF8", pattern: "solid" },
    { code: "high", labelZh: "高", labelIt: "Alta", min: null, max: null, color: "#4F46E5", pattern: "hatch" },
    { code: "unknown", labelZh: "无历史数据", labelIt: "Nessun dato storico", min: null, max: null, color: "#9CA3AF", pattern: "dots" },
  ],
  congestion: [
    { code: "none", labelZh: "无拥堵", labelIt: "Nessuna congestione", min: 0, max: 0, color: "#E5E7EB", pattern: "solid" },
    { code: "low", labelZh: "低（估算）", labelIt: "Bassa (stimata)", min: 1, max: null, color: "#FDE68A", pattern: "solid" },
    { code: "high", labelZh: "高（估算）", labelIt: "Alta (stimata)", min: null, max: null, color: "#EF4444", pattern: "hatch" },
  ],
  exceptions: [
    { code: "none", labelZh: "正常", labelIt: "Normale", min: 0, max: 0, color: "#E5E7EB", pattern: "solid" },
    { code: "warn", labelZh: "警告", labelIt: "Avviso", min: 1, max: null, color: "#FBBF24", pattern: "hatch" },
    { code: "error", labelZh: "异常", labelIt: "Anomalia", min: null, max: null, color: "#DC2626", pattern: "cross" },
  ],
  count_variance: [
    { code: "zero", labelZh: "无差异", labelIt: "Nessuna differenza", min: 0, max: 0, color: "#E5E7EB", pattern: "solid" },
    { code: "gain", labelZh: "盘盈", labelIt: "Eccedenza", min: 0.01, max: null, color: "#34D399", pattern: "solid" },
    { code: "loss", labelZh: "盘亏", labelIt: "Mancanza", min: null, max: -0.01, color: "#F87171", pattern: "solid" },
    { code: "conflict", labelZh: "冲突", labelIt: "Conflitto", min: null, max: null, color: "#A855F7", pattern: "hatch" },
    { code: "no_data", labelZh: "无数据", labelIt: "Nessun dato", min: null, max: null, color: "#9CA3AF", pattern: "dots" },
  ],
  replenishment_need: [
    { code: "none", labelZh: "无需补货", labelIt: "Nessun fabbisogno", min: 0, max: 0, color: "#E5E7EB", pattern: "solid" },
    { code: "low", labelZh: "低缺口", labelIt: "Basso", min: 1, max: null, color: "#FDE68A", pattern: "solid" },
    { code: "mid", labelZh: "中缺口", labelIt: "Medio", min: null, max: null, color: "#F59E0B", pattern: "solid" },
    { code: "high", labelZh: "高缺口", labelIt: "Alto", min: null, max: null, color: "#DC2626", pattern: "hatch" },
    { code: "no_data", labelZh: "无配置", labelIt: "Nessun profilo", min: null, max: null, color: "#9CA3AF", pattern: "dots" },
  ],
  replenishment_frequency: [
    { code: "no_activity", labelZh: "无补货活动", labelIt: "Nessuna attività", min: 0, max: 0, color: "#F3F4F6", pattern: "solid" },
    { code: "low", labelZh: "低", labelIt: "Bassa", min: 1, max: null, color: "#C7D2FE", pattern: "solid" },
    { code: "mid", labelZh: "中", labelIt: "Media", min: null, max: null, color: "#818CF8", pattern: "solid" },
    { code: "high", labelZh: "高", labelIt: "Alta", min: null, max: null, color: "#4F46E5", pattern: "hatch" },
  ],
  replenishment_delay: [
    { code: "none", labelZh: "无延迟", labelIt: "Nessun ritardo", min: 0, max: 0, color: "#E5E7EB", pattern: "solid" },
    { code: "low", labelZh: "短延迟", labelIt: "Ritardo breve", min: 1, max: null, color: "#FDE68A", pattern: "solid" },
    { code: "high", labelZh: "长延迟", labelIt: "Ritardo lungo", min: null, max: null, color: "#EF4444", pattern: "hatch" },
  ],
};

export interface HeatmapCellView {
  locationId: number;
  mapBlockId: number | null;
  metricValue: number | null;
  normalizedValue: number | null;
  bucket: string;
  unit: string | null;
  dataQuality: DataQuality;
  warningCodes: string[];
  details: Record<string, unknown>;
}

export interface HeatmapRunView {
  id: number;
  runNo: string;
  warehouseId: number;
  layoutId: number | null;
  layoutVersionId: number | null;
  mapContentHash: string | null;
  metricType: HeatmapMetricType;
  periodStart: string | null;
  periodEnd: string | null;
  periodCode: string | null;
  status: HeatmapRunStatus;
  inputHash: string;
  dataQuality: DataQuality;
  normalization: NormalizationMethod;
  unit: string | null;
  cellCount: number;
  warningCount: number;
  legend: LegendBand[];
  warnings: string[];
  generatedBy: string | null;
  generatedAt: string;
  expiresAt: string | null;
  cells: HeatmapCellView[];
}

export interface LocationOpsDetail {
  locationId: number;
  locationCode: string;
  locationRole: string | null;
  status: string;
  warehouseId: number;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  mapped: boolean;
  mapBlockId: number | null;
  capacity: {
    mode: string | null;
    maxUnits: number | null;
    usedUnits: number;
    remainingUnits: number | null;
    utilizationPercent: number | null;
    dataQuality: DataQuality;
  };
  inventory: {
    skuCount: number;
    totalQty: number;
    availableQty: number;
    reservedQty: number;
    batchCount: number;
  };
  aging: {
    weightedAvgAgeDays: number | null;
    oldestAgeDays: number | null;
    dataQuality: DataQuality;
  };
  abc: { a: number; b: number; c: number; unclassified: number };
  activity: {
    lastPutawayAt: string | null;
    lastPickAt: string | null;
    lastTransferAt: string | null;
    lastCountDiffAt: string | null;
  };
  exceptions: string[];
}

export interface SkuLocateHit {
  productId: number;
  reference: string;
  name: string;
  barcode: string | null;
  locationId: number;
  locationCode: string;
  batchNo: string | null;
  quantity: number;
  reservedQty: number;
  availableQty: number;
  agingLayerIds: number[];
  mapBlockId: number | null;
}
