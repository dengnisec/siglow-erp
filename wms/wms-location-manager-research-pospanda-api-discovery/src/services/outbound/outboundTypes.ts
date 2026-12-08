/** Stage 15 outbound order types. */

export type OutboundOrderStatus =
  | "draft"
  | "picking"
  | "completed"
  | "cancelled";

export type OutboundSourceType = "manual";

export interface OutboundOrder {
  id: number;
  order_no: string;
  status: OutboundOrderStatus;
  source_type: OutboundSourceType;
  source_ref: string | null;
  remark: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface OutboundOrderItem {
  id: number;
  order_id: number;
  product_id: number;
  location_id: number;
  batch_no: string | null;
  quantity: number;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

export interface OutboundOrderItemView extends OutboundOrderItem {
  product_reference: string;
  product_name: string;
  product_barcode: string | null;
  location_code: string;
  warehouse_code: string;
  location_status: string;
}

export interface OutboundOrderDetail {
  order: OutboundOrder;
  items: OutboundOrderItemView[];
}
