import type { KeysetCursor, PageResult } from "../inventoryAudit/inventoryAuditTypes.js";

/**
 * Stage 19.1 formal outbound order lifecycle. draft/picking/completed/cancelled are the
 * legacy Stage 15 values (still used by OutboundService); the rest support staging
 * promotion, ERP conflicts, and the future Stage 19.2 allocation/picking/shipping stages.
 */
export type OutboundOrderCoreStatus =
  | "draft"
  | "ready"
  | "planning"
  | "allocated"
  | "picking"
  | "partially_picked"
  | "picked"
  | "shipping"
  | "partially_shipped"
  | "shipped"
  | "completed"
  | "on_hold"
  | "cancelled"
  | "conflict";

export type OutboundOrderType = "manual" | "promoted";
export type OutboundOrderPriority = "low" | "normal" | "high" | "urgent";
export type OutboundOrderLineStatus = "open" | "on_hold" | "cancelled";

export interface OutboundOrderCore {
  id: number;
  order_no: string;
  status: OutboundOrderCoreStatus;
  order_type: OutboundOrderType;
  priority: OutboundOrderPriority;
  source_type: string;
  source_ref: string | null;
  warehouse_id: number | null;
  order_date: string | null;
  required_ship_date: string | null;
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
  internal_notes: string | null;
  remark: string | null;
  source_id: number | null;
  source_system_id: string | null;
  external_order_id: string | null;
  external_order_no: string | null;
  staging_order_id: number | null;
  /** Original ERP drop filename (e.g. YGO2608190173.xls), resolved from staging ingest. */
  import_filename: string | null;
  total_lines: number;
  total_ordered_quantity: number;
  on_hold_at: string | null;
  on_hold_by: string | null;
  on_hold_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancelled_reason: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface OutboundOrderCoreItem {
  id: number;
  order_id: number;
  product_id: number;
  location_id: number | null;
  batch_no: string | null;
  quantity: number;
  line_no: number | null;
  external_line_id: string | null;
  product_reference_snapshot: string | null;
  barcode_snapshot: string | null;
  description_snapshot: string | null;
  unit_of_measure: string | null;
  ordered_quantity: number;
  cancelled_quantity: number;
  planned_quantity: number;
  allocated_quantity: number;
  picked_quantity: number;
  shipped_quantity: number;
  short_quantity: number;
  line_status: OutboundOrderLineStatus;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

export interface OutboundOrderCoreItemView extends OutboundOrderCoreItem {
  product_reference: string;
  product_name: string;
  product_barcode: string | null;
}

/** Append-only — never updated or deleted. */
export interface OutboundOrderCoreEvent {
  id: number;
  outbound_order_id: number;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  actor: string | null;
  message: string | null;
  metadata_json: string | null;
  created_at: string;
}

export interface OutboundOrderCoreRelation {
  id: number;
  outbound_order_id: number;
  from_entity_type: string;
  from_entity_id: number;
  to_entity_type: string;
  to_entity_id: number;
  relation_type: string;
  created_at: string;
}

export interface OutboundOrderCoreDetail {
  order: OutboundOrderCore;
  items: OutboundOrderCoreItemView[];
  events: OutboundOrderCoreEvent[];
  relations: OutboundOrderCoreRelation[];
}

export interface OutboundOrderCoreLineInput {
  productId: number;
  orderedQuantity: number;
  externalLineId?: string | null;
  lineNo?: number | null;
  unitOfMeasure?: string | null;
  remark?: string | null;
}

export interface CreateManualOutboundOrderInput {
  warehouseId: number;
  priority?: OutboundOrderPriority;
  orderDate?: string | null;
  requiredShipDate?: string | null;
  customerCode?: string | null;
  customerName?: string | null;
  shippingName?: string | null;
  shippingAddress1?: string | null;
  shippingAddress2?: string | null;
  shippingCity?: string | null;
  shippingPostcode?: string | null;
  shippingProvince?: string | null;
  shippingCountry?: string | null;
  shippingPhone?: string | null;
  shippingEmail?: string | null;
  notes?: string | null;
  internalNotes?: string | null;
  lines: OutboundOrderCoreLineInput[];
  createdBy?: string | null;
}

export interface UpdateOutboundOrderCoreInput {
  id: number;
  priority?: OutboundOrderPriority;
  orderDate?: string | null;
  requiredShipDate?: string | null;
  customerCode?: string | null;
  customerName?: string | null;
  shippingName?: string | null;
  shippingAddress1?: string | null;
  shippingAddress2?: string | null;
  shippingCity?: string | null;
  shippingPostcode?: string | null;
  shippingProvince?: string | null;
  shippingCountry?: string | null;
  shippingPhone?: string | null;
  shippingEmail?: string | null;
  notes?: string | null;
  internalNotes?: string | null;
  updatedBy?: string | null;
}

export interface OutboundOrderCoreFilter {
  status?: OutboundOrderCoreStatus;
  orderType?: OutboundOrderType;
  warehouseId?: number;
  search?: string;
  /** Convenience filter: status = 'conflict'. */
  conflictOnly?: boolean;
}

export interface ListOutboundOrderCoreOptions {
  filter?: OutboundOrderCoreFilter;
  cursor?: KeysetCursor | null;
  pageSize?: number;
}

export type OutboundOrderCorePage = PageResult<OutboundOrderCore>;
