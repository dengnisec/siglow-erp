/** Stage 14 transfer order types. */

export type TransferOrderStatus =
  | "draft"
  | "transferring"
  | "completed"
  | "cancelled";

export interface TransferOrder {
  id: number;
  order_no: string;
  status: TransferOrderStatus;
  remark: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface TransferOrderItem {
  id: number;
  order_id: number;
  product_id: number;
  source_location_id: number;
  target_location_id: number;
  batch_no: string | null;
  quantity: number;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

export interface TransferOrderItemView extends TransferOrderItem {
  product_reference: string;
  product_name: string;
  product_barcode: string | null;
  source_location_code: string;
  source_warehouse_code: string;
  source_location_status: string;
  target_location_code: string;
  target_warehouse_code: string;
  target_location_status: string;
}

export interface TransferOrderDetail {
  order: TransferOrder;
  items: TransferOrderItemView[];
}
