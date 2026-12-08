import { escapeCsvField } from "../audit/auditCsv.js";
import type {
  InventoryImportCommitResult,
  InventoryImportPreviewRow,
} from "./inventoryImportTypes.js";

const UTF8_BOM = "\uFEFF";

export interface InventoryErrorCsvHeaders {
  row: string;
  reference: string;
  warehouse: string;
  locationCode: string;
  batchNo: string;
  quantity: string;
  errorCode: string;
  errorMessage: string;
}

export function buildInventoryImportTemplateCsv(
  headers: string[] = [
    "Reference",
    "Aisle",
    "Zone",
    "Level",
    "Position",
    "Quantity",
  ],
): string {
  return `${UTF8_BOM}${headers.map(escapeCsvField).join(",")}\r\n`;
}

export function buildInventoryErrorCsv(
  errorRows: Array<
    Pick<
      InventoryImportPreviewRow,
      | "rowNumber"
      | "reference"
      | "warehouseCode"
      | "locationCode"
      | "batchNo"
      | "quantity"
      | "errors"
    >
  >,
  headers: InventoryErrorCsvHeaders,
  formatError: (code: string, detail?: string) => string,
): string {
  const lines = [
    [
      headers.row,
      headers.reference,
      headers.warehouse,
      headers.locationCode,
      headers.batchNo,
      headers.quantity,
      headers.errorCode,
      headers.errorMessage,
    ]
      .map(escapeCsvField)
      .join(","),
  ];

  for (const row of errorRows) {
    for (const err of row.errors) {
      lines.push(
        [
          String(row.rowNumber),
          row.reference,
          row.warehouseCode,
          row.locationCode,
          row.batchNo ?? "",
          String(row.quantity),
          err.code,
          formatError(err.code, err.detail),
        ]
          .map(escapeCsvField)
          .join(","),
      );
    }
  }

  return UTF8_BOM + lines.join("\r\n") + "\r\n";
}

export function commitErrorRowsFromPreview(
  rows: InventoryImportPreviewRow[],
): InventoryImportCommitResult["errorRows"] {
  return rows
    .filter((r) => r.status === "error")
    .map((r) => ({
      rowNumber: r.rowNumber,
      reference: r.reference,
      warehouseCode: r.warehouseCode,
      locationCode: r.locationCode,
      batchNo: r.batchNo,
      quantity: r.quantity,
      errors: r.errors,
    }));
}
