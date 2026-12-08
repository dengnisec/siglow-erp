/**
 * Reuses Stage 10 CSV/XLSX parsers (format only — no product business rules).
 */
import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../../db/validation.js";
import { MAX_INVENTORY_IMPORT_ROWS } from "./inventoryImportConstants.js";
import { guessInventoryFieldMapping } from "./inventoryImportMapping.js";
import type { ParsedInventoryFile } from "./inventoryImportTypes.js";
import { parseProductCsv } from "../productImport/parseCsv.js";
import { parseProductXlsx } from "../productImport/parseXlsx.js";

export async function parseInventoryFilePath(
  filePath: string,
): Promise<ParsedInventoryFile> {
  const fileName = path.basename(filePath);
  const ext = path.extname(fileName).toLowerCase();
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(filePath);
  } catch {
    throw new ValidationError("FILE_READ_FAILED");
  }

  let headers: string[];
  let rows: ParsedInventoryFile["rows"];
  let format: "csv" | "xlsx";

  if (ext === ".csv") {
    format = "csv";
    const parsed = parseProductCsv(buffer.toString("utf8"));
    headers = parsed.headers;
    rows = parsed.rows;
  } else if (ext === ".xlsx") {
    format = "xlsx";
    const parsed = await parseProductXlsx(buffer);
    headers = parsed.headers;
    rows = parsed.rows;
  } else {
    throw new ValidationError("UNSUPPORTED_FORMAT");
  }

  if (rows.length > MAX_INVENTORY_IMPORT_ROWS) {
    throw new ValidationError("TOO_MANY_ROWS");
  }

  return {
    fileName,
    format,
    headers,
    rows,
    suggestedMapping: guessInventoryFieldMapping(headers),
  };
}
