/** Stage 16 stocktake / inventory count types. */

export type StocktakeOrderStatus =
  | "draft"
  | "counting"
  | "review"
  | "completed"
  | "cancelled";

export type StocktakeScopeType = "warehouse" | "aisle" | "locations";

export type StocktakeCountMode = "detailed" | "quick";

export type StocktakeItemFilter =
  | "all"
  | "uncounted"
  | "counted"
  | "match"
  | "surplus"
  | "shortage"
  | "conflict";

export interface StocktakeAisleScopePayload {
  aisles: string[];
}

export interface StocktakeLocationsScopePayload {
  locationIds: number[];
}

export type StocktakeScopePayload =
  | Record<string, never>
  | StocktakeAisleScopePayload
  | StocktakeLocationsScopePayload;

export interface StocktakeOrder {
  id: number;
  order_no: string;
  status: StocktakeOrderStatus;
  count_mode: StocktakeCountMode;
  scope_type: StocktakeScopeType;
  warehouse_id: number;
  scope_payload: string;
  remark: string | null;
  created_by: string | null;
  source_type: string | null;
  source_ref: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface StocktakeItem {
  id: number;
  stocktake_order_id: number;
  product_id: number;
  location_id: number;
  batch_no: string | null;
  snapshot_quantity: number;
  counted_quantity: number | null;
  difference_quantity: number | null;
  snapshot_revision: number;
  remark: string | null;
  counted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StocktakeItemView extends StocktakeItem {
  product_reference: string;
  product_name: string;
  product_barcode: string | null;
  location_code: string;
  warehouse_code: string;
  location_status: string;
  aisle: string;
  /** Live stock when conflict check requested; otherwise null. */
  current_quantity?: number | null;
  has_conflict?: boolean;
}

export interface StocktakeScopeSummary {
  locationCount: number;
  relationCount: number;
  batchCount: number;
  totalQuantity: number;
}

export interface StocktakeSummary {
  totalItems: number;
  countedItems: number;
  uncountedItems: number;
  matchItems: number;
  surplusItems: number;
  shortageItems: number;
  surplusQty: number;
  shortageQty: number;
  netDifference: number;
}

export interface StocktakeOrderDetail {
  order: StocktakeOrder;
  warehouse_code: string;
  warehouse_name: string;
  scopeSummary: StocktakeScopeSummary;
  summary: StocktakeSummary;
  parsedScope: {
    scopeType: StocktakeScopeType;
    aisles: string[];
    locationIds: number[];
  };
}

export interface StocktakeItemsPage {
  page: number;
  pageSize: number;
  totalRows: number;
  filteredTotal: number;
  pageCount: number;
  filter: StocktakeItemFilter;
  rows: StocktakeItemView[];
}

export interface StocktakeConflict {
  itemId: number;
  productId: number;
  productReference: string;
  productName: string;
  locationId: number;
  locationCode: string;
  batchNo: string | null;
  snapshotQuantity: number;
  currentQuantity: number;
  snapshotRevision: number;
  currentRevision: number;
}

export class StocktakeConcurrencyError extends Error {
  readonly code = "STOCK_CHANGED_DURING_COUNT" as const;
  constructor(public readonly conflicts: StocktakeConflict[]) {
    super("STOCK_CHANGED_DURING_COUNT");
    this.name = "StocktakeConcurrencyError";
  }
}

export interface StocktakeCompleteResult {
  outcome: "completed" | "conflict";
  detail: StocktakeOrderDetail;
  conflicts?: StocktakeConflict[];
  adjustedLines?: number;
}
