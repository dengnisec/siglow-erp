import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import { PRODUCT_IMPORT_SAMPLE_ROWS } from "./importConstants.js";
import { guessProductFieldMapping } from "./columnGuess.js";
import { parseProductCsv } from "./parseCsv.js";
import { parseProductXlsx } from "./parseXlsx.js";
import {
  assertCanCommit,
  buildProductImportPreview,
} from "./validateImport.js";
import type {
  ParsedProductFile,
  ProductFieldMapping,
  ProductImportCommitResult,
  ProductImportMode,
  ProductImportParseResult,
  ProductImportPreviewResult,
} from "./importTypes.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

function nowIso(): string {
  return new Date().toISOString();
}

export class ProductImportService {
  constructor(private readonly db: SqliteDatabase) {}

  async parseFilePath(filePath: string): Promise<{
    parsed: ParsedProductFile;
    result: ProductImportParseResult;
  }> {
    const fileName = path.basename(filePath);
    const ext = path.extname(fileName).toLowerCase();
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(filePath);
    } catch {
      throw new ValidationError("FILE_READ_FAILED");
    }

    let headers: string[];
    let rows: ParsedProductFile["rows"];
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

    const suggestedMapping = guessProductFieldMapping(headers);
    const parsed: ParsedProductFile = {
      fileName,
      format,
      headers,
      rows,
      suggestedMapping,
    };
    const importId = randomUUID();
    const result: ProductImportParseResult = {
      importId,
      fileName,
      format,
      headers,
      rowCount: rows.length,
      suggestedMapping,
      sampleRows: rows.slice(0, PRODUCT_IMPORT_SAMPLE_ROWS),
    };
    return { parsed, result };
  }

  preview(
    parsed: ParsedProductFile,
    mapping: ProductFieldMapping,
    mode: ProductImportMode,
    importId: string,
  ): ProductImportPreviewResult {
    return buildProductImportPreview(
      this.db,
      parsed,
      mapping,
      mode,
      importId,
    );
  }

  /**
   * Single transaction: batch INSERT + UPDATE. No per-row commits.
   * Re-validates from parsed file (never trusts renderer row list).
   */
  commit(
    parsed: ParsedProductFile,
    mapping: ProductFieldMapping,
    mode: ProductImportMode,
    importId: string,
  ): ProductImportCommitResult {
    const started = Date.now();
    const preview = this.preview(parsed, mapping, mode, importId);
    assertCanCommit(preview);

    const toCreate = preview.rows.filter((r) => r.status === "create");
    const toUpdate = preview.rows.filter((r) => r.status === "update");
    const skipped =
      preview.summary.skip +
      preview.summary.unchanged +
      (mode === "strict" ? 0 : preview.summary.error);
    const failed = mode === "strict" ? 0 : preview.summary.error;

    const insertStmt = this.db.prepare(
      `INSERT INTO products (reference, barcode, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const updateStmt = this.db.prepare(
      `UPDATE products
       SET barcode = ?, name = ?, updated_at = ?
       WHERE id = ?`,
    );

    const run = this.db.transaction(() => {
      const ts = nowIso();
      for (const row of toCreate) {
        insertStmt.run(row.reference, row.barcode, row.name, ts, ts);
      }
      for (const row of toUpdate) {
        if (row.existingProductId === undefined) {
          throw new ValidationError("NOTHING_TO_IMPORT");
        }
        updateStmt.run(row.barcode, row.name, ts, row.existingProductId);
      }
    });

    run();

    const durationMs = Date.now() - started;
    console.info(
      `[wms:import] products created=${toCreate.length} updated=${toUpdate.length} failed=${failed} durationMs=${durationMs}`,
    );

    return {
      created: toCreate.length,
      updated: toUpdate.length,
      skipped,
      failed,
      unchanged: preview.summary.unchanged,
      durationMs,
      errorRows: preview.rows
        .filter((r) => r.status === "error")
        .map((r) => ({
          rowNumber: r.rowNumber,
          reference: r.reference,
          errors: r.errors,
        })),
    };
  }
}

export function buildImportErrorCsv(
  errorRows: ProductImportCommitResult["errorRows"],
  languageHeaders: {
    rowNumber: string;
    reference: string;
    errors: string;
  },
  formatError: (code: string, detail?: string) => string,
): string {
  const BOM = "\uFEFF";
  const lines = [
    [languageHeaders.rowNumber, languageHeaders.reference, languageHeaders.errors]
      .map(escapeCsv)
      .join(","),
  ];
  for (const row of errorRows) {
    const msg = row.errors
      .map((e) => formatError(e.code, e.detail))
      .join("; ");
    lines.push(
      [String(row.rowNumber), row.reference, msg].map(escapeCsv).join(","),
    );
  }
  return BOM + lines.join("\r\n") + "\r\n";
}

function escapeCsv(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}
