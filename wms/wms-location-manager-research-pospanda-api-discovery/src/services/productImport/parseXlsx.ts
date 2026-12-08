import ExcelJS from "exceljs";
import { ValidationError } from "../../db/validation.js";
import { MAX_PRODUCT_IMPORT_ROWS } from "./importConstants.js";
import type { ParsedProductRow } from "./importTypes.js";

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") {
      return value.text.trim();
    }
    if ("result" in value && value.result !== undefined && value.result !== null) {
      return String(value.result).trim();
    }
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((p) => p.text).join("").trim();
    }
  }
  return String(value).trim();
}

export async function parseProductXlsx(buffer: Buffer): Promise<{
  headers: string[];
  rows: ParsedProductRow[];
}> {
  const workbook = new ExcelJS.Workbook();
  // exceljs typings expect Buffer-like; Node Buffer is fine at runtime.
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new ValidationError("EMPTY_FILE");
  }

  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  const used = new Map<string, number>();
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const raw = cellToString(cell.value);
    const base = raw === "" ? `Column_${colNumber}` : raw;
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    headers[colNumber - 1] = count === 0 ? base : `${base}_${count + 1}`;
  });

  // Compact sparse header array
  const compactHeaders = headers.filter((h) => h !== undefined);
  if (compactHeaders.length === 0) {
    throw new ValidationError("EMPTY_FILE");
  }

  const rows: ParsedProductRow[] = [];
  const maxRow = sheet.rowCount;
  for (let r = 2; r <= maxRow; r += 1) {
    const row = sheet.getRow(r);
    const record: Record<string, string> = {};
    let any = false;
    for (let c = 0; c < compactHeaders.length; c += 1) {
      const header = compactHeaders[c]!;
      const value = cellToString(row.getCell(c + 1).value);
      record[header] = value;
      if (value !== "") any = true;
    }
    if (!any) continue;
    rows.push({ rowNumber: r, cells: record });
    if (rows.length > MAX_PRODUCT_IMPORT_ROWS) {
      throw new ValidationError("TOO_MANY_ROWS");
    }
  }

  if (rows.length === 0) {
    throw new ValidationError("EMPTY_FILE");
  }

  return { headers: compactHeaders, rows };
}
