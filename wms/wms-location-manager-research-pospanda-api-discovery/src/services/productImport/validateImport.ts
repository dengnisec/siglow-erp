import type { SqliteDatabase } from "../../db/connection.js";
import {
  normalizeBarcode,
  normalizeProductName,
  normalizeProductReference,
  ValidationError,
} from "../../db/validation.js";
import type {
  ProductFieldMapping,
  ProductImportIssue,
  ProductImportMode,
  ProductImportPreviewResult,
  ProductImportPreviewRow,
  ProductImportRowStatus,
  ProductImportSummary,
  ParsedProductFile,
} from "./importTypes.js";

interface ExistingProduct {
  id: number;
  reference: string;
  barcode: string | null;
  name: string;
}

function issue(
  code: ProductImportIssue["code"],
  detail?: string,
): ProductImportIssue {
  return detail ? { code, detail } : { code };
}

function cellValue(
  cells: Record<string, string>,
  header: string | null,
): string {
  if (!header) return "";
  return cells[header] ?? "";
}

export function validateMapping(mapping: ProductFieldMapping): ProductImportIssue[] {
  const errors: ProductImportIssue[] = [];
  if (!mapping.reference) errors.push(issue("MAPPING_REFERENCE_REQUIRED"));
  if (!mapping.name) errors.push(issue("MAPPING_NAME_REQUIRED"));
  return errors;
}

function loadExisting(db: SqliteDatabase): {
  byReference: Map<string, ExistingProduct>;
  byBarcode: Map<string, ExistingProduct>;
} {
  const rows = db
    .prepare(`SELECT id, reference, barcode, name FROM products`)
    .all() as ExistingProduct[];
  const byReference = new Map<string, ExistingProduct>();
  const byBarcode = new Map<string, ExistingProduct>();
  for (const row of rows) {
    byReference.set(row.reference, row);
    if (row.barcode) byBarcode.set(row.barcode, row);
  }
  return { byReference, byBarcode };
}

/**
 * Build per-row preview statuses against current DB snapshot (no writes).
 */
export function buildProductImportPreview(
  db: SqliteDatabase,
  parsed: ParsedProductFile,
  mapping: ProductFieldMapping,
  mode: ProductImportMode,
  importId: string,
): ProductImportPreviewResult {
  const mappingErrors = validateMapping(mapping);
  const { byReference, byBarcode } = loadExisting(db);

  const refFirstRow = new Map<string, number>();
  const barcodeFirstRow = new Map<string, number>();
  const rows: ProductImportPreviewRow[] = [];

  for (const raw of parsed.rows) {
    const errors: ProductImportIssue[] = [...mappingErrors];
    const warnings: ProductImportIssue[] = [];
    let reference = "";
    let name = "";
    let barcode: string | null = null;
    let status: ProductImportRowStatus = "error";
    let existingProductId: number | undefined;

    if (mappingErrors.length === 0) {
      try {
        reference = normalizeProductReference(
          cellValue(raw.cells, mapping.reference),
        );
      } catch {
        errors.push(issue("REFERENCE_REQUIRED"));
      }

      try {
        name = normalizeProductName(cellValue(raw.cells, mapping.name));
      } catch {
        errors.push(issue("NAME_REQUIRED"));
      }

      try {
        barcode = normalizeBarcode(cellValue(raw.cells, mapping.barcode));
      } catch {
        // normalizeBarcode only rejects non-string; treat as empty.
        barcode = null;
      }
    }

    if (reference && errors.every((e) => e.code !== "REFERENCE_REQUIRED")) {
      const first = refFirstRow.get(reference);
      if (first !== undefined) {
        errors.push(
          issue("DUPLICATE_REFERENCE_IN_FILE", `firstRow=${first}`),
        );
      } else {
        refFirstRow.set(reference, raw.rowNumber);
      }
    }

    if (barcode) {
      const first = barcodeFirstRow.get(barcode);
      if (first !== undefined) {
        errors.push(issue("DUPLICATE_BARCODE_IN_FILE", `firstRow=${first}`));
      } else {
        barcodeFirstRow.set(barcode, raw.rowNumber);
      }
    }

    const existing = reference ? byReference.get(reference) : undefined;
    if (existing) existingProductId = existing.id;

    if (barcode) {
      const owner = byBarcode.get(barcode);
      if (owner && owner.id !== existing?.id) {
        errors.push(issue("BARCODE_OWNED_BY_OTHER", owner.reference));
      }
    }

    if (errors.length > 0) {
      status = "error";
    } else if (existing) {
      if (mode === "insert_only") {
        status = "skip";
      } else if (
        existing.name === name &&
        existing.barcode === barcode
      ) {
        status = "unchanged";
      } else {
        status = "update";
      }
    } else {
      status = "create";
    }

    rows.push({
      rowNumber: raw.rowNumber,
      reference,
      barcode,
      name,
      status,
      errors,
      warnings,
      ...(existingProductId !== undefined ? { existingProductId } : {}),
    });
  }

  const summary = summarize(rows);
  const canCommit =
    mappingErrors.length === 0 &&
    summary.create + summary.update > 0 &&
    (mode !== "strict" || summary.error === 0);

  return {
    importId,
    mode,
    mapping,
    fileName: parsed.fileName,
    summary,
    rows,
    canCommit,
  };
}

function summarize(rows: ProductImportPreviewRow[]): ProductImportSummary {
  const summary: ProductImportSummary = {
    total: rows.length,
    create: 0,
    update: 0,
    unchanged: 0,
    skip: 0,
    error: 0,
    warning: 0,
  };
  for (const row of rows) {
    summary[row.status] += 1;
    if (row.warnings.length > 0) summary.warning += 1;
  }
  return summary;
}

export function assertCanCommit(
  preview: ProductImportPreviewResult,
): void {
  if (validateMapping(preview.mapping).length > 0) {
    throw new ValidationError("MAPPING_REFERENCE_REQUIRED");
  }
  if (preview.mode === "strict" && preview.summary.error > 0) {
    throw new ValidationError("STRICT_BLOCKED");
  }
  if (preview.summary.create + preview.summary.update === 0) {
    throw new ValidationError("NOTHING_TO_IMPORT");
  }
}
