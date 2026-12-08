export type InventoryAuditIntegrity =
  | "complete"
  | "partial"
  | "unknown_origin"
  | "broken";

export interface InventoryAuditFilter {
  /** When true, do not apply default 30-day window. */
  allTime?: boolean | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  warehouseId?: number | null;
  productId?: number | null;
  locationId?: number | null;
  batchNo?: string | null;
  transactionType?: string | null;
  sourceType?: string | null;
  sourceRef?: string | null;
  transactionNo?: string | null;
  operatorId?: string | null;
  deviceRef?: string | null;
  correlationId?: string | null;
  productReference?: string | null;
  barcode?: string | null;
  productName?: string | null;
  /** Filter by signed delta. */
  deltaSign?: "increase" | "decrease" | null;
  query?: string | null;
}

export type InventoryAuditSortField =
  | "created_at"
  | "transaction_no"
  | "quantity_delta"
  | "product_reference"
  | "location_code";

export interface InventoryAuditSort {
  field: InventoryAuditSortField;
  direction: "asc" | "desc";
}

export interface InventoryAuditTransactionRow {
  id: number;
  transaction_no: string | null;
  transaction_type: string | null;
  product_id: number;
  product_reference: string;
  product_name: string;
  warehouse_id: number | null;
  warehouse_code: string | null;
  location_id: number;
  location_code: string;
  batch_no: string | null;
  quantity_before: number | null;
  quantity_delta: number;
  quantity_after: number;
  revision_before: number | null;
  revision_after: number | null;
  source_type: string;
  source_id: number | null;
  source_ref: string;
  source_line_id: number | null;
  correlation_id: string | null;
  operator_id: string | null;
  operator_name_snapshot: string | null;
  device_ref: string | null;
  reason: string | null;
  remark: string | null;
  created_at: string;
}

export interface KeysetCursor {
  createdAt: string;
  id: number;
}

export interface PageResult<T> {
  rows: T[];
  page: number;
  pageSize: number;
  totalRows: number;
  pageCount: number;
  /** Only populated when paginationMode "keyset" was used. */
  nextCursor?: KeysetCursor | null;
  prevCursor?: KeysetCursor | null;
  hasMore?: boolean;
}

export type InventoryAuditPaginationMode = "offset" | "keyset";

export interface InventoryAuditPaginationOptions {
  cursor?: KeysetCursor | null;
  direction?: "next" | "prev";
  paginationMode?: InventoryAuditPaginationMode;
}

export interface InventoryAuditEventRow {
  key: string;
  grouping: "correlation" | "source" | "single";
  correlation_id: string | null;
  source_type: string;
  source_id: number | null;
  source_ref: string;
  transaction_count: number;
  product_count: number;
  total_quantity_delta: number;
  first_created_at: string;
  last_created_at: string;
  operator_name_snapshot: string | null;
}

export interface InventoryAuditEventDetail extends InventoryAuditEventRow {
  transactions: InventoryAuditTransactionRow[];
  navigation: InventoryAuditNavigation;
}

export interface InventoryAuditTimelineRow extends InventoryAuditTransactionRow {
  continuity: "ok" | "gap" | "unknown_origin";
}

export interface InventoryAuditTimelineResult
  extends PageResult<InventoryAuditTimelineRow> {
  integrity: InventoryAuditIntegrity;
  gapCount: number;
  unknownOrigin: boolean;
}

export interface InventoryAuditRelationshipSummary {
  integrity: InventoryAuditIntegrity;
  transactionCount: number;
  firstQuantity: number | null;
  currentQuantity: number | null;
  gapCount: number;
  unknownOrigin: boolean;
}

export interface InventoryAuditFilterOptions {
  warehouses: Array<{ id: number; code: string; name: string }>;
  products: Array<{ id: number; reference: string; name: string }>;
  locations: Array<{ id: number; location_code: string; warehouse_id: number }>;
  transactionTypes: string[];
  sourceTypes: string[];
  operators: Array<{ id: string | null; name: string | null }>;
}

/**
 * Integration (ERP / external source) traceability status for a transaction, distinct from
 * inventory_traceability_status (internal ledger continuity). "not_applicable" covers source
 * types that are never synced externally (e.g. manual_adjustment, layout_clear, correction).
 */
export type IntegrationTraceabilityStatus =
  | "not_applicable"
  | "complete"
  | "partial"
  | "conflict"
  | "failed";

export interface InventoryAuditExternalSourceInfo {
  integrationSourceId: number;
  externalEntityType: string;
  externalEntityId: string;
  externalRef: string | null;
  externalLineId: string | null;
  syncStatus: string;
  lastSyncedAt: string;
}

export interface InventoryAuditTransactionDetail extends InventoryAuditTransactionRow {
  navigation: InventoryAuditNavigation;
  /** Ledger continuity for this product/location/batch chain (existing Stage 18.1 concept). */
  inventoryTraceabilityStatus: InventoryAuditIntegrity;
  /** External (ERP/integration) traceability for the transaction's source document. */
  integrationTraceabilityStatus: IntegrationTraceabilityStatus;
  externalSources: InventoryAuditExternalSourceInfo[];
}

export interface InventoryAuditNavigation {
  kind:
    | "inbound"
    | "outbound"
    | "transfer"
    | "stocktake"
    | "quick_stocktake"
    | "inventory_import"
    | "none";
  id?: number;
  ref?: string;
}
