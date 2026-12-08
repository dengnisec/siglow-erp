import { AUDIT_CSV_COLUMNS } from "../services/audit/auditConstants.js";
import { translate } from "./translate.js";
import type { LanguageCode } from "./types.js";

const CSV_HEADER_KEYS: Record<(typeof AUDIT_CSV_COLUMNS)[number], string> = {
  run_id: "csv.runId",
  checked_at: "csv.checkedAt",
  severity: "csv.severity",
  rule_id: "csv.ruleId",
  rule_title: "csv.ruleTitle",
  warehouse_code: "csv.warehouseCode",
  warehouse_name: "csv.warehouseName",
  reference: "csv.reference",
  barcode: "csv.barcode",
  product_name: "csv.productName",
  location_code: "csv.locationCode",
  aisle: "csv.aisle",
  zone: "csv.zone",
  level: "csv.level",
  position: "csv.position",
  quantity: "csv.quantity",
  batch_no: "csv.batchNo",
  message: "csv.message",
};

export function auditCsvHeaderRow(language: LanguageCode): string {
  return AUDIT_CSV_COLUMNS.map((col) =>
    translate(language, CSV_HEADER_KEYS[col]),
  ).join(",");
}
