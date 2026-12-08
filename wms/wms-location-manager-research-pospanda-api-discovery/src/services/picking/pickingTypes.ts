/** Stage 19.4 PDA picking types. */

export type PickingTaskStatus =
  | "created"
  | "assigned"
  | "in_progress"
  | "paused"
  | "completed"
  | "completed_with_shortage"
  | "cancelled"
  | "stale"
  | "conflict";

export type PickingStopStatus =
  | "pending"
  | "active"
  | "completed"
  | "partially_completed"
  | "skipped"
  | "blocked";

export type PickingItemStatus =
  | "pending"
  | "in_progress"
  | "picked"
  | "short"
  | "skipped"
  | "conflict";

export type ShortReasonCode =
  | "insufficient_stock"
  | "damaged"
  | "location_empty"
  | "batch_mismatch"
  | "product_missing"
  | "barcode_unreadable"
  | "other";

export type PauseReasonCode =
  | "break"
  | "device_issue"
  | "location_blocked"
  | "stock_issue"
  | "supervisor_request"
  | "other";

export type InputMethod = "scan" | "manual" | "system";

export interface CreatePickingTaskInput {
  outboundOrderId: number;
  routeId?: number | null;
  allowSkipStop?: boolean;
  actor?: string | null;
}

export interface AssignPickingTaskInput {
  taskId: number;
  operatorId: string;
  operatorName: string;
  deviceId: string;
  containerCode?: string | null;
  actor?: string | null;
}

export interface ClientEventMeta {
  clientEventId: string;
  deviceId: string;
  operatorId?: string | null;
  operatorName?: string | null;
  occurredAt?: string | null;
  inputMethod?: InputMethod;
}

export interface ScanLocationInput extends ClientEventMeta {
  taskId: number;
  scannedValue: string;
}

export interface ScanProductInput extends ClientEventMeta {
  taskId: number;
  scannedValue: string;
  allowReferenceMatch?: boolean;
}

export interface ConfirmQuantityInput extends ClientEventMeta {
  taskId: number;
  itemId: number;
  quantity: number;
  confirmationMethod?: "scan" | "manual";
}

export interface ReportShortInput extends ClientEventMeta {
  taskId: number;
  itemId: number;
  shortQuantity: number;
  reasonCode: ShortReasonCode;
  remark?: string | null;
}

export interface PickingTaskDetail {
  task: Record<string, unknown>;
  stops: Array<Record<string, unknown>>;
  items: Array<Record<string, unknown>>;
  exceptions: Array<Record<string, unknown>>;
  recent_events: Array<Record<string, unknown>>;
  recent_scans: Array<Record<string, unknown>>;
  current_stop: Record<string, unknown> | null;
}
