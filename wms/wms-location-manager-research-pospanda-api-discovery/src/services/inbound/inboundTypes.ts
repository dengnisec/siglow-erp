/** Stage 13 inbound order types. */

export type InboundOrderStatus =
  | "draft"
  | "receiving"
  | "completed"
  | "cancelled";

export type InboundSourceType = "manual";

export type {
  IncreaseInventoryInput,
  InventoryTransaction,
  InventoryTransactionSourceType,
} from "../inventory/inventoryTypes.js";

export interface InboundOrder {
  id: number;
  order_no: string;
  status: InboundOrderStatus;
  source_type: InboundSourceType;
  source_ref: string | null;
  remark: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface InboundOrderItem {
  id: number;
  order_id: number;
  product_id: number;
  location_id: number;
  batch_no: string | null;
  expected_qty: number;
  received_qty: number;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

export interface InboundOrderItemView extends InboundOrderItem {
  product_reference: string;
  product_name: string;
  product_barcode: string | null;
  location_code: string;
  warehouse_code: string;
  location_status: string;
}

export interface InboundPutawayTaskRef {
  id: number;
  taskNo: string;
  status: string;
  remainingQuantity: number;
}

export interface InboundOrderDetail {
  order: InboundOrder;
  items: InboundOrderItemView[];
  putawayTasks: InboundPutawayTaskRef[];
}
