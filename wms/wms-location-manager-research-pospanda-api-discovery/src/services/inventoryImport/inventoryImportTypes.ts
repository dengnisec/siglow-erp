/** Stage 12 initial inventory import types. */

export type InventoryImportMode =
  | "first_init"
  | "increment"
  | "replace";

export type InventoryImportRowStatus =
  | "create"
  | "increment"
  | "replace"
  | "unchanged"
  | "error"
  | "warning";

/** Server-side preview row filter (applied before pagination). */
export type InventoryImportRowFilter =
  | "all"
  | "error"
  | "warning"
  | "create"
  | "increment"
  | "replace"
  | "unchanged";

export type InventoryImportField =
  | "reference"
  | "aisle"
  | "zone"
  | "level"
  | "position"
  | "batchNo"
  | "quantity";

export type InventoryImportErrorCode =
  | "MISSING_REFERENCE"
  | "UNKNOWN_PRODUCT"
  | "MISSING_WAREHOUSE"
  | "UNKNOWN_WAREHOUSE"
  | "MISSING_LOCATION"
  | "UNKNOWN_LOCATION"
  | "LOCATION_WAREHOUSE_MISMATCH"
  | "LOCATION_NOT_ACTIVE"
  | "INVALID_QUANTITY"
  | "DUPLICATE_FILE_ROW"
  | "EXISTING_INVENTORY_NOT_ALLOWED"
  | "QUANTITY_OVERFLOW"
  | "MAPPING_REQUIRED"
  | "MAPPING_DUPLICATE_COLUMN"
  | "UNSUPPORTED_FORMAT"
  | "EMPTY_FILE"
  | "TOO_MANY_ROWS"
  | "FILE_READ_FAILED"
  | "NO_SESSION"
  | "SESSION_EXPIRED"
  | "SESSION_ALREADY_COMMITTED"
  | "SESSION_CANCELLED"
  | "NOTHING_TO_IMPORT"
  | "CONCURRENT_QUANTITY_CHANGED"
  | "FIRST_INIT_NOT_EMPTY";

/** Column mapping for file fields. Warehouse is chosen in UI, not mapped from file. */
export interface InventoryFieldMapping {
  reference: string | null;
  aisle: string | null;
  zone: string | null;
  level: string | null;
  position: string | null;
  batchNo: string | null;
  quantity: string | null;
}

export interface InventoryImportIssue {
  code: InventoryImportErrorCode;
  detail?: string;
}

export interface InventoryImportPreviewRow {
  rowNumber: number;
  reference: string;
  warehouseCode: string;
  locationCode: string;
  batchNo: string | null;
  quantity: number;
  status: InventoryImportRowStatus;
  errors: InventoryImportIssue[];
  warnings: InventoryImportIssue[];
  productId?: number;
  locationId?: number;
  existingProductLocationId?: number;
  /** Snapshot for replace concurrency / increment base. */
  expectedCurrentQuantity?: number;
}

export interface InventoryImportSummary {
  total: number;
  create: number;
  increment: number;
  replace: number;
  unchanged: number;
  error: number;
  warning: number;
  affectedProducts: number;
  affectedLocations: number;
  /** Net quantity delta (replace uses import - current). */
  quantityDelta: number;
}

export interface InventoryImportPreviewResult {
  importId: string;
  mode: InventoryImportMode;
  mapping: InventoryFieldMapping;
  /** Warehouse selected in UI for this preview. */
  warehouseCode: string;
  fileName: string;
  summary: InventoryImportSummary;
  rows: InventoryImportPreviewRow[];
  canCommit: boolean;
}

/** Paginated preview payload returned to Renderer (full rows stay in Main session). */
export interface InventoryImportPreviewPage {
  importId: string;
  mode: InventoryImportMode;
  mapping: InventoryFieldMapping;
  warehouseCode: string;
  fileName: string;
  summary: InventoryImportSummary;
  canCommit: boolean;
  page: number;
  pageSize: number;
  /** Unfiltered row count in the session preview. */
  totalRows: number;
  /** Rows matching the current statusFilter. */
  filteredTotal: number;
  pageCount: number;
  statusFilter: InventoryImportRowFilter;
  rows: InventoryImportPreviewRow[];
  firstInitBlocked?: boolean;
}

export interface InventoryImportCommitResult {
  created: number;
  incremented: number;
  replaced: number;
  unchanged: number;
  failed: number;
  durationMs: number;
  quantityDelta: number;
  errorRows: Array<{
    rowNumber: number;
    reference: string;
    warehouseCode: string;
    locationCode: string;
    batchNo: string | null;
    quantity: number;
    errors: InventoryImportIssue[];
  }>;
}

export interface InventoryImportParseResult {
  importId: string;
  fileName: string;
  format: "csv" | "xlsx";
  headers: string[];
  rowCount: number;
  suggestedMapping: InventoryFieldMapping;
  sampleRows: Array<{ rowNumber: number; cells: Record<string, string> }>;
}

export interface ParsedInventoryFile {
  fileName: string;
  format: "csv" | "xlsx";
  headers: string[];
  rows: Array<{ rowNumber: number; cells: Record<string, string> }>;
  suggestedMapping: InventoryFieldMapping;
}
