import type {
  AuditRuleId,
  AuditSeverityConst,
} from "./auditConstants.js";

export type AuditSeverity = AuditSeverityConst;

export type AuditNavigationTarget =
  | {
      type: "location";
      warehouseId: number;
      aisle: string;
      zone: number;
      locationId: number;
    }
  | {
      type: "product";
      productId: number;
      reference: string;
    }
  | {
      type: "none";
    };

export interface AuditIssue {
  id: string;
  ruleId: AuditRuleId;
  severity: AuditSeverity;
  title: string;
  message: string;

  warehouseId?: number;
  warehouseCode?: string;
  warehouseName?: string;

  productId?: number;
  reference?: string;
  barcode?: string | null;
  productName?: string;

  locationId?: number;
  locationCode?: string;
  aisle?: string;
  zone?: number;
  level?: number;
  position?: number;

  quantity?: number;
  batchNo?: string | null;

  navigationTarget: AuditNavigationTarget;
  details?: Record<string, string | number | boolean | null>;
}

export interface WarehouseAuditSummary {
  totalIssues: number;
  critical: number;
  error: number;
  warning: number;
  info: number;
  truncated: boolean;
  maxIssues: number;
}

export interface WarehouseAuditResult {
  runId: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  warehouseId?: number;
  /** all_warehouses = full DB; single_warehouse = location-scoped only */
  scope: "all_warehouses" | "single_warehouse";
  checkedRuleIds: AuditRuleId[];
  /** Global product rules skipped because they cannot be warehouse-scoped. */
  skippedRuleIds: AuditRuleId[];
  summary: WarehouseAuditSummary;
  issues: AuditIssue[];
}

export interface RunWarehouseAuditInput {
  warehouseId?: number;
  ruleIds?: AuditRuleId[];
}

export interface AuditExportCsvResult {
  cancelled: boolean;
  bytesWritten?: number;
}
