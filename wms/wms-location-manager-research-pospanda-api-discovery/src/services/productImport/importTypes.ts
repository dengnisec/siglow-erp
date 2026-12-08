/** Stage 10 product master import types. */

export type ProductImportMode = "insert_only" | "upsert" | "strict";

export type ProductImportRowStatus =
  | "create"
  | "update"
  | "unchanged"
  | "skip"
  | "error";

export type ProductImportField = "reference" | "barcode" | "name";

export type ProductImportErrorCode =
  | "REFERENCE_REQUIRED"
  | "NAME_REQUIRED"
  | "DUPLICATE_REFERENCE_IN_FILE"
  | "DUPLICATE_BARCODE_IN_FILE"
  | "BARCODE_OWNED_BY_OTHER"
  | "MAPPING_REFERENCE_REQUIRED"
  | "MAPPING_NAME_REQUIRED"
  | "UNSUPPORTED_FORMAT"
  | "EMPTY_FILE"
  | "TOO_MANY_ROWS"
  | "FILE_READ_FAILED"
  | "STRICT_BLOCKED"
  | "NO_SESSION"
  | "NOTHING_TO_IMPORT";

export interface ProductFieldMapping {
  reference: string | null;
  barcode: string | null;
  name: string | null;
}

export interface ParsedProductRow {
  /** 1-based spreadsheet row number (header is usually row 1). */
  rowNumber: number;
  cells: Record<string, string>;
}

export interface ParsedProductFile {
  fileName: string;
  format: "csv" | "xlsx";
  headers: string[];
  rows: ParsedProductRow[];
  suggestedMapping: ProductFieldMapping;
}

export interface ProductImportIssue {
  code: ProductImportErrorCode;
  /** Optional free-text detail (e.g. conflicting reference). */
  detail?: string;
}

export interface ProductImportPreviewRow {
  rowNumber: number;
  reference: string;
  barcode: string | null;
  name: string;
  status: ProductImportRowStatus;
  errors: ProductImportIssue[];
  warnings: ProductImportIssue[];
  existingProductId?: number;
}

export interface ProductImportSummary {
  total: number;
  create: number;
  update: number;
  unchanged: number;
  skip: number;
  error: number;
  warning: number;
}

export interface ProductImportPreviewResult {
  importId: string;
  mode: ProductImportMode;
  mapping: ProductFieldMapping;
  fileName: string;
  summary: ProductImportSummary;
  rows: ProductImportPreviewRow[];
  /** False when mapping incomplete, or strict mode has errors. */
  canCommit: boolean;
}

export interface ProductImportCommitResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  unchanged: number;
  durationMs: number;
  errorRows: Array<{
    rowNumber: number;
    reference: string;
    errors: ProductImportIssue[];
  }>;
}

export interface ProductImportParseResult {
  importId: string;
  fileName: string;
  format: "csv" | "xlsx";
  headers: string[];
  rowCount: number;
  suggestedMapping: ProductFieldMapping;
  sampleRows: ParsedProductRow[];
}
