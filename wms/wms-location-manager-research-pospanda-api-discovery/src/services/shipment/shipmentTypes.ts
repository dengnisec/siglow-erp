/** Stage 19.7 shipment confirmation types. */

export type ShipmentPartialPolicy = "FULL_ONLY" | "ALLOW_PARTIAL";

export type ShipmentStatus =
  | "draft"
  | "ready"
  | "confirming"
  | "confirmed"
  | "partially_confirmed"
  | "cancelled"
  | "conflict"
  | "failed";

export interface CreateShipmentInput {
  outboundOrderId: number;
  partialPolicy?: ShipmentPartialPolicy;
  actor?: string | null;
  role?: string | null;
}

export interface ShipmentPreviewResult {
  shipmentId: number;
  shipmentNo: string;
  snapshotToken: string;
  outboundOrderId: number;
  partialPolicy: ShipmentPartialPolicy;
  confirmableQuantityTotal: number;
  requestedShipQuantityTotal: number;
  orderedQuantityTotal: number;
  pickedQuantityTotal: number;
  alreadyShippedTotal: number;
  shortQuantityTotal: number;
  remainingQuantityTotal: number;
  canConfirmFull: boolean;
  requiresPartialApproval: boolean;
  items: Array<Record<string, unknown>>;
  inventoryImpact: Array<Record<string, unknown>>;
  warnings: string[];
  conflicts: string[];
}

export interface ConfirmShipmentInput {
  shipmentId: number;
  idempotencyKey: string;
  snapshotToken?: string | null;
  mode?: "full" | "partial";
  actor?: string | null;
  role?: string | null;
  /** Optional per-item overrides; Main revalidates against confirmable. */
  itemQuantities?: Array<{ shipmentItemId: number; quantity: number }>;
}
