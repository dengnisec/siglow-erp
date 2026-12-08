import type { KeysetCursor, PageResult } from "../inventoryAudit/inventoryAuditTypes.js";

export type StagingOrderStatus =
  | "imported"
  | "validating"
  | "needs_review"
  | "ready"
  | "conflict"
  | "cancelled"
  | "rejected"
  | "promoted";

export type WarehouseMatchSource = "explicit" | "source_default" | "manual_review";

export type LineMatchStatus =
  | "matched"
  | "product_not_found"
  | "reference_barcode_conflict"
  | "product_archived"
  | "duplicate_barcode"
  | "duplicate_reference"
  | "manual_matched"
  | "pending";

export type LineStatus = "active" | "cancelled";

export interface StagingOutboundOrder {
  id: number;
  order_no: string;
  source_id: number;
  external_order_id: string;
  external_order_no: string;
  external_revision: string | null;
  external_status: string | null;
  status: StagingOrderStatus;
  order_date: string | null;
  required_ship_date: string | null;
  warehouse_id: number | null;
  warehouse_match_source: WarehouseMatchSource | null;
  customer_code: string | null;
  customer_name: string | null;
  shipping_name: string | null;
  shipping_address_1: string | null;
  shipping_address_2: string | null;
  shipping_city: string | null;
  shipping_postcode: string | null;
  shipping_province: string | null;
  shipping_country: string | null;
  shipping_phone: string | null;
  shipping_email: string | null;
  notes: string | null;
  payload_hash: string;
  first_import_job_id: number | null;
  last_import_job_id: number | null;
  first_imported_at: string;
  last_imported_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_reason: string | null;
  internal_remark: string | null;
  /** Stage 19.1: set once this staging order has been promoted into a formal outbound order. */
  promoted_at: string | null;
  promoted_by: string | null;
  promoted_outbound_order_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface StagingOutboundOrderLine {
  id: number;
  staging_order_id: number;
  external_line_id: string;
  line_no: number;
  product_id: number | null;
  product_reference_snapshot: string | null;
  barcode_snapshot: string | null;
  description_snapshot: string | null;
  ordered_quantity: number;
  unit_of_measure: string | null;
  match_status: LineMatchStatus;
  line_status: LineStatus;
  review_reason: string | null;
  payload_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface StagingOutboundOrderDetail extends StagingOutboundOrder {
  lines: StagingOutboundOrderLine[];
}

export type StagingUpsertOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "ignored"
  | "cancelled"
  | "conflict"
  | "rejected";

export interface StagingUpsertResult {
  outcome: StagingUpsertOutcome;
  order: StagingOutboundOrder | null;
  reason?: string;
}

export interface StagingOrderFilter {
  sourceId?: number;
  status?: StagingOrderStatus;
  warehouseId?: number;
  search?: string;
}

export interface ListStagingOrdersOptions {
  filter?: StagingOrderFilter;
  cursor?: KeysetCursor | null;
  pageSize?: number;
}

export type StagingOrderPage = PageResult<StagingOutboundOrder>;

export interface ManualReviewLineMatch {
  lineId: number;
  productId: number | null;
}

export interface ManualReviewInput {
  orderId: number;
  warehouseId?: number | null;
  lineMatches?: ManualReviewLineMatch[];
  reviewedBy: string;
  reason?: string | null;
}

export interface CancelLineInput {
  orderId: number;
  lineId: number;
  cancelledBy: string;
  reason?: string | null;
}
