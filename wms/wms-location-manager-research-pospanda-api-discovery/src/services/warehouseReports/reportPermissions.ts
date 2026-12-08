import { ValidationError } from "../../db/validation.js";

export const REPORT_PERMISSIONS = [
  "reports.view",
  "reports.preview",
  "reports.export-csv",
  "reports.export-xlsx",
  "reports.export-pdf",
  "reports.print",
  "reports.save-private",
  "reports.save-shared",
  "reports.manage-definitions",
  "reports.view-sensitive",
  "reports.view-cost",
  "reports.view-blind-count",
  "reports.supervise",
] as const;

export type ReportPermission = (typeof REPORT_PERMISSIONS)[number];

const ALL = new Set<string>(REPORT_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "reports.view",
  "reports.preview",
  "reports.export-csv",
  "reports.save-private",
]);

export function assertReportPermission(
  permission: ReportPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}

export const REPORT_LIMITS = {
  MAX_PREVIEW_ROWS: 100,
  MAX_CSV_ROWS: 1_000_000,
  MAX_XLSX_ROWS: 500_000,
  MAX_PDF_ROWS: 5_000,
  DEFAULT_PAGE_SIZE: 50,
  DEFAULT_TIMEZONE: "Europe/Rome",
} as const;
