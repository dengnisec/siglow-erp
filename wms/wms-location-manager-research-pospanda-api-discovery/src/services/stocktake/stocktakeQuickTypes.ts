/** Stage 16.2 Quick Count (粗盘) types. */

import type {
  StocktakeOrder,
  StocktakeOrderDetail,
  StocktakeScopeSummary,
} from "./stocktakeTypes.js";

export type QuickSummaryStatus =
  | "match"
  | "surplus"
  | "shortage"
  | "unscanned"
  | "unexpected"
  | "changed_during_count";

export type QuickSummaryFilter =
  | "all"
  | "scanned"
  | "unscanned"
  | "match"
  | "surplus"
  | "shortage"
  | "unexpected"
  | "changed_during_count"
  | "needs_review";

export interface QuickScanInput {
  orderId: number;
  barcode: string;
  quantity?: number;
  remark?: string | null;
  createdBy?: string | null;
  deviceRef?: string | null;
  scannedAt?: string | null;
}

export interface QuickScanResult {
  entryId: number;
  productId: number;
  reference: string;
  barcode: string | null;
  productName: string;
  entryQuantity: number;
  accumulatedQuantity: number;
  scannedAt: string;
}

export interface QuickEntryView {
  id: number;
  stocktake_order_id: number;
  product_id: number;
  barcode: string;
  quantity: number;
  scanned_at: string;
  created_by: string | null;
  device_ref: string | null;
  remark: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_at: string;
  product_reference: string;
  product_name: string;
  product_barcode: string | null;
  accumulated_quantity: number;
}

export interface QuickEntriesPage {
  page: number;
  pageSize: number;
  totalRows: number;
  pageCount: number;
  rows: QuickEntryView[];
}

export interface QuickSummaryRow {
  productId: number;
  reference: string;
  barcode: string | null;
  productName: string;
  snapshotQuantity: number;
  currentQuantity: number;
  countedQuantity: number;
  difference: number;
  scanCount: number;
  lastScanTime: string | null;
  snapshotRevisionToken: string;
  currentRevisionToken: string;
  inventoryChangedDuringCount: boolean;
  status: QuickSummaryStatus;
  reviewRequired: boolean;
}

export interface QuickSummaryPage {
  page: number;
  pageSize: number;
  totalRows: number;
  filteredTotal: number;
  pageCount: number;
  filter: QuickSummaryFilter;
  query: string;
  rows: QuickSummaryRow[];
}

export interface QuickOverview {
  productCount: number;
  scannedProductCount: number;
  unscannedProductCount: number;
  matchCount: number;
  surplusCount: number;
  shortageCount: number;
  unexpectedCount: number;
  changedCount: number;
  needsReviewCount: number;
  entryCount: number;
  countedTotalQty: number;
}

export interface QuickOrderDetail extends StocktakeOrderDetail {
  overview: QuickOverview;
}

export interface CreateDetailedReviewInput {
  quickOrderId: number;
  productIds: number[];
  createdBy?: string | null;
  remark?: string | null;
}

export interface CreateDetailedReviewResult {
  detailedOrder: StocktakeOrder;
  locationCount: number;
  itemCount: number;
}

export { type StocktakeScopeSummary };
