import {
  MAX_AUDIT_EXPORT_ISSUES,
  MAX_AUDIT_STRING_LENGTH,
} from "./auditConstants.js";
import type { AuditIssue, WarehouseAuditResult } from "./auditTypes.js";
import { ValidationError } from "../../db/validation.js";
import {
  auditCsvHeaderRow,
  auditRuleTitle,
  formatAuditIssueMessage,
  isLanguageCode,
  translate,
  type LanguageCode,
} from "../../i18n/index.js";
import { DEFAULT_LANGUAGE } from "../../i18n/types.js";

const UTF8_BOM = "\uFEFF";

/**
 * Escape a CSV field: quote when needed; neutralize formula injection.
 */
export function escapeCsvField(value: string | number | null | undefined): string {
  let text =
    value === null || value === undefined ? "" : String(value);

  if (text.length > MAX_AUDIT_STRING_LENGTH) {
    text = text.slice(0, MAX_AUDIT_STRING_LENGTH);
  }

  // Formula injection guard for Excel / LibreOffice.
  if (/^[=+\-@]/.test(text) || text.startsWith("\t")) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildAuditCsv(
  result: WarehouseAuditResult,
  language: LanguageCode = DEFAULT_LANGUAGE,
): string {
  if (result.issues.length > MAX_AUDIT_EXPORT_ISSUES) {
    throw new ValidationError(
      `audit export exceeds maximum of ${MAX_AUDIT_EXPORT_ISSUES} issues`,
    );
  }

  const lang = isLanguageCode(language) ? language : DEFAULT_LANGUAGE;

  const lines: string[] = [auditCsvHeaderRow(lang)];
  for (const issue of result.issues) {
    lines.push(issueToCsvRow(result, issue, lang));
  }
  return UTF8_BOM + lines.join("\r\n") + "\r\n";
}

function issueToCsvRow(
  result: WarehouseAuditResult,
  issue: AuditIssue,
  language: LanguageCode,
): string {
  const title = auditRuleTitle(language, issue.ruleId);
  const t: import("../../i18n/provider.js").TFunction = (key, params) =>
    translate(language, key, params);
  const message = formatAuditIssueMessage(issue, t);
  const values: Array<string | number | null | undefined> = [
    result.runId,
    result.completedAt,
    issue.severity,
    issue.ruleId,
    title,
    issue.warehouseCode,
    issue.warehouseName,
    issue.reference,
    issue.barcode,
    issue.productName,
    issue.locationCode,
    issue.aisle,
    issue.zone,
    issue.level,
    issue.position,
    issue.quantity,
    issue.batchNo,
    message,
  ];
  return values.map(escapeCsvField).join(",");
}

/**
 * Validate a serializable audit result payload from the renderer before export.
 */
export function parseAuditResultForExport(raw: unknown): WarehouseAuditResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("audit result must be an object");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.runId !== "string" || obj.runId.length === 0) {
    throw new ValidationError("runId is required");
  }
  if (typeof obj.completedAt !== "string") {
    throw new ValidationError("completedAt is required");
  }
  if (!Array.isArray(obj.issues)) {
    throw new ValidationError("issues must be an array");
  }
  if (obj.issues.length > MAX_AUDIT_EXPORT_ISSUES) {
    throw new ValidationError(
      `audit export exceeds maximum of ${MAX_AUDIT_EXPORT_ISSUES} issues`,
    );
  }

  // Trust structure after shallow checks; rebuild a plain object.
  const result: WarehouseAuditResult = {
    runId: obj.runId,
    startedAt: String(obj.startedAt ?? obj.completedAt),
    completedAt: obj.completedAt,
    durationMs: Number(obj.durationMs ?? 0),
    scope:
      obj.scope === "single_warehouse" ? "single_warehouse" : "all_warehouses",
    checkedRuleIds: Array.isArray(obj.checkedRuleIds)
      ? (obj.checkedRuleIds as WarehouseAuditResult["checkedRuleIds"])
      : [],
    skippedRuleIds: Array.isArray(obj.skippedRuleIds)
      ? (obj.skippedRuleIds as WarehouseAuditResult["skippedRuleIds"])
      : [],
    summary: (obj.summary as WarehouseAuditResult["summary"]) ?? {
      totalIssues: obj.issues.length,
      critical: 0,
      error: 0,
      warning: 0,
      info: 0,
      truncated: false,
      maxIssues: MAX_AUDIT_EXPORT_ISSUES,
    },
    issues: obj.issues as AuditIssue[],
  };
  if (typeof obj.warehouseId === "number") {
    result.warehouseId = obj.warehouseId;
  }
  return result;
}
