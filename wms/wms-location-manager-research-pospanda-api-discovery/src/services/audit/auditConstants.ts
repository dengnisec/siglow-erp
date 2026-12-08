/** Stage 7 warehouse audit constants. */

export const MAX_AUDIT_ISSUES = 10_000;
export const AUDIT_PAGE_SIZE = 50;
export const MAX_AUDIT_EXPORT_ISSUES = 10_000;
export const MAX_AUDIT_STRING_LENGTH = 2_000;

export const AUDIT_SEVERITIES = [
  "critical",
  "error",
  "warning",
  "info",
] as const;

export type AuditSeverityConst = (typeof AUDIT_SEVERITIES)[number];

/** Lower number = higher priority in default sort. */
export const AUDIT_SEVERITY_WEIGHT: Record<AuditSeverityConst, number> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

export const AUDIT_RULE_IDS = [
  "PRODUCT_WITHOUT_LOCATION",
  "ZERO_QUANTITY_PRODUCT_LOCATION",
  "NEGATIVE_QUANTITY",
  "ORPHAN_PRODUCT_LOCATION_PRODUCT",
  "ORPHAN_PRODUCT_LOCATION_LOCATION",
  "DUPLICATE_PRODUCT_REFERENCE",
  "DUPLICATE_PRODUCT_BARCODE",
  "DUPLICATE_LOCATION_COORDINATES",
  "DUPLICATE_LOCATION_CODE",
  "LOCATION_CODE_MISMATCH",
  "INVALID_LOCATION_COORDINATES",
  "INVALID_LOCATION_STATUS",
  "INACTIVE_LOCATION_WITH_STOCK",
  "NON_NORMALIZED_BATCH_NO",
  "NON_NORMALIZED_REFERENCE",
  "NON_NORMALIZED_BARCODE",
  "DUPLICATE_PRODUCT_LOCATION_BATCH",
  "WAREHOUSE_WITHOUT_LOCATIONS",
] as const;

export type AuditRuleId = (typeof AUDIT_RULE_IDS)[number];

/**
 * Global product-master rules that cannot be attributed to one warehouse.
 * Skipped automatically during single-warehouse audits.
 */
export const GLOBAL_PRODUCT_AUDIT_RULE_IDS = [
  "PRODUCT_WITHOUT_LOCATION",
  "DUPLICATE_PRODUCT_REFERENCE",
  "DUPLICATE_PRODUCT_BARCODE",
  "NON_NORMALIZED_REFERENCE",
  "NON_NORMALIZED_BARCODE",
] as const satisfies readonly AuditRuleId[];

export type GlobalProductAuditRuleId =
  (typeof GLOBAL_PRODUCT_AUDIT_RULE_IDS)[number];

export function isGlobalProductAuditRule(ruleId: AuditRuleId): boolean {
  return (GLOBAL_PRODUCT_AUDIT_RULE_IDS as readonly string[]).includes(ruleId);
}

export const AUDIT_RULE_TITLES: Record<AuditRuleId, string> = {
  PRODUCT_WITHOUT_LOCATION: "产品未分配货位",
  ZERO_QUANTITY_PRODUCT_LOCATION: "零库存货位关系",
  NEGATIVE_QUANTITY: "负库存",
  ORPHAN_PRODUCT_LOCATION_PRODUCT: "孤立库存关系（产品缺失）",
  ORPHAN_PRODUCT_LOCATION_LOCATION: "孤立库存关系（货位缺失）",
  DUPLICATE_PRODUCT_REFERENCE: "重复产品 Reference",
  DUPLICATE_PRODUCT_BARCODE: "重复产品 Barcode",
  DUPLICATE_LOCATION_COORDINATES: "重复货位坐标",
  DUPLICATE_LOCATION_CODE: "重复 location_code",
  LOCATION_CODE_MISMATCH: "location_code 与坐标不一致",
  INVALID_LOCATION_COORDINATES: "非法货位坐标",
  INVALID_LOCATION_STATUS: "非法货位状态",
  INACTIVE_LOCATION_WITH_STOCK: "不可用货位仍有库存",
  NON_NORMALIZED_BATCH_NO: "批次号未规范化",
  NON_NORMALIZED_REFERENCE: "Reference 未规范化",
  NON_NORMALIZED_BARCODE: "Barcode 未规范化",
  DUPLICATE_PRODUCT_LOCATION_BATCH: "重复产品货位批次组合",
  WAREHOUSE_WITHOUT_LOCATIONS: "仓库没有货位",
};

export const AUDIT_RULE_DEFAULT_SEVERITY: Record<
  AuditRuleId,
  AuditSeverityConst
> = {
  PRODUCT_WITHOUT_LOCATION: "warning",
  ZERO_QUANTITY_PRODUCT_LOCATION: "info",
  NEGATIVE_QUANTITY: "critical",
  ORPHAN_PRODUCT_LOCATION_PRODUCT: "critical",
  ORPHAN_PRODUCT_LOCATION_LOCATION: "critical",
  DUPLICATE_PRODUCT_REFERENCE: "critical",
  DUPLICATE_PRODUCT_BARCODE: "critical",
  DUPLICATE_LOCATION_COORDINATES: "critical",
  DUPLICATE_LOCATION_CODE: "critical",
  LOCATION_CODE_MISMATCH: "error",
  INVALID_LOCATION_COORDINATES: "error",
  INVALID_LOCATION_STATUS: "warning",
  INACTIVE_LOCATION_WITH_STOCK: "error",
  NON_NORMALIZED_BATCH_NO: "warning",
  NON_NORMALIZED_REFERENCE: "error",
  NON_NORMALIZED_BARCODE: "warning",
  DUPLICATE_PRODUCT_LOCATION_BATCH: "critical",
  WAREHOUSE_WITHOUT_LOCATIONS: "info",
};

export const AUDIT_CSV_COLUMNS = [
  "run_id",
  "checked_at",
  "severity",
  "rule_id",
  "rule_title",
  "warehouse_code",
  "warehouse_name",
  "reference",
  "barcode",
  "product_name",
  "location_code",
  "aisle",
  "zone",
  "level",
  "position",
  "quantity",
  "batch_no",
  "message",
] as const;
