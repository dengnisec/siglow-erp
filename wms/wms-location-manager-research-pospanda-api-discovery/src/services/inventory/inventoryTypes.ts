/** Shared inventory mutation / ledger types (Stage 13+ / 18.1 audit). */

/** Canonical ledger transaction types (new writes). */
export type InventoryTransactionType =
  | "initial_import"
  | "inbound"
  | "outbound"
  | "transfer_out"
  | "transfer_in"
  | "stocktake_adjustment"
  | "manual_adjustment"
  | "return_in"
  | "return_out"
  | "correction"
  | "outbound_shipment"
  /** Legacy values still present in historical rows / query compatibility. */
  | "transfer"
  | "adjustment"
  | "import"
  | "stocktake";

/** Business document source types (new writes). */
export type InventorySourceType =
  | "initial_inventory_import"
  | "inbound_order"
  | "outbound_order"
  | "transfer_order"
  | "stocktake_order"
  | "manual_adjustment"
  | "return_order"
  | "correction"
  | "layout_clear"
  | "shipment"
  /** Legacy source_type values on historical rows. */
  | "inbound"
  | "outbound"
  | "transfer"
  | "stocktake"
  | "adjustment"
  | "import";

/** @deprecated Prefer InventoryTransactionType + InventorySourceType. */
export type InventoryTransactionSourceType =
  | InventoryTransactionType
  | InventorySourceType;

export interface InventoryAuditContext {
  /** Canonical transaction type. */
  transactionType: InventoryTransactionType;
  /** Business document type. */
  sourceType: InventorySourceType;
  /** User-readable document number (snapshot). */
  sourceRef: string;
  /** Internal document id. */
  sourceId?: number | null;
  /** Internal line id. */
  sourceLineId?: number | null;
  /** Shared across multi-row business ops (Main-generated). */
  correlationId?: string | null;
  operatorId?: string | null;
  operatorNameSnapshot?: string | null;
  deviceRef?: string | null;
  reason?: string | null;
  remark?: string | null;
}

export interface IncreaseInventoryInput {
  productId: number;
  locationId: number;
  batchNo?: string | null;
  quantity: number;
  /** Preferred Stage 18.1 audit context. */
  audit?: InventoryAuditContext;
  /** @deprecated use audit */
  sourceType?: InventoryTransactionSourceType;
  sourceRef?: string;
  remark?: string | null;
  /** Stage 20.0 aging — receipt / expiry / cost (optional). */
  receivedAt?: string | null;
  expiryDate?: string | null;
  unitCost?: number | null;
  /** Skip automatic aging layer create (rebuild / internal). */
  skipAgingLayer?: boolean;
}

export interface DecreaseInventoryInput {
  productId: number;
  locationId: number;
  batchNo?: string | null;
  quantity: number;
  audit?: InventoryAuditContext;
  sourceType?: InventoryTransactionSourceType;
  sourceRef?: string;
  remark?: string | null;
}

/** Stage 19.7 formal outbound shipment deduction — always uses outbound_shipment ledger type. */
export interface ShipOutboundInput {
  inventoryRelationId: number;
  quantity: number;
  /** When set, must match current product_locations.revision. */
  expectedRevision?: number | null;
  shipmentId: number;
  shipmentItemId: number;
  shipmentNo: string;
  outboundOrderId: number;
  allocationId?: number | null;
  reservationId?: number | null;
  /** Main-generated; used for ledger correlation + duplicate detection. */
  idempotencyKey: string;
  operatorId?: string | null;
  operatorNameSnapshot?: string | null;
  deviceRef?: string | null;
  reason?: string | null;
  remark?: string | null;
}

export interface ShipOutboundResult {
  productLocation: { id: number; quantity: number; revision: number };
  transactionId: number;
  quantityBefore: number;
  quantityAfter: number;
  revisionBefore: number;
  revisionAfter: number;
  duplicate: boolean;
}

export interface TransferInventoryInput {
  productId: number;
  sourceLocationId: number;
  targetLocationId: number;
  batchNo?: string | null;
  quantity: number;
  sourceRef: string;
  sourceId?: number | null;
  sourceLineId?: number | null;
  correlationId?: string | null;
  operatorId?: string | null;
  operatorNameSnapshot?: string | null;
  deviceRef?: string | null;
  remark?: string | null;
  /** Layer consume order. Defaults to FIFO for backward compatibility. */
  agingStrategy?: "FIFO" | "FEFO";
}

export interface AdjustInventoryToQuantityInput {
  productId: number;
  locationId: number;
  batchNo?: string | null;
  expectedCurrentQuantity: number;
  targetQuantity: number;
  audit?: InventoryAuditContext;
  sourceType?: InventoryTransactionSourceType;
  sourceRef?: string;
  remark?: string | null;
}

export interface InventoryTransaction {
  id: number;
  transaction_no: string | null;
  transaction_type: string | null;
  product_id: number;
  warehouse_id: number | null;
  location_id: number;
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

/** Map legacy short source_type to canonical transaction_type. */
export function legacySourceToTransactionType(
  sourceType: string,
  quantityDelta: number,
): InventoryTransactionType {
  switch (sourceType) {
    case "inbound":
      return "inbound";
    case "outbound":
      return "outbound";
    case "transfer":
      return quantityDelta < 0 ? "transfer_out" : "transfer_in";
    case "stocktake":
      return "stocktake_adjustment";
    case "import":
      return "initial_import";
    case "adjustment":
      return "manual_adjustment";
    default:
      return sourceType as InventoryTransactionType;
  }
}

export function newCorrelationId(): string {
  return crypto.randomUUID();
}

/** Stage 18.2: correction / reverse of a posted inventory transaction. */
export type CorrectionMode = "reverse" | "correction";

export interface PreviewCorrectionInput {
  originalTransactionId: number;
}

export interface CorrectionPreviewResult {
  original: InventoryTransaction;
  /** Current stock at the original transaction's product/location/batch (may differ from original.quantity_after). */
  currentQuantity: number;
  currentRevision: number;
  alreadyReversed: boolean;
  reverseTransactionId: number | null;
  /** delta that a reverse would apply: -original.quantity_delta. */
  proposedDeltaForReverse: number;
}

export interface CreateCorrectionInput {
  originalTransactionId: number;
  mode: CorrectionMode;
  /** Required for mode "correction"; ignored for "reverse" (delta is derived). */
  requestedDelta?: number;
  reasonCode: string;
  remark?: string | null;
  operatorId?: string | null;
  operatorNameSnapshot?: string | null;
  deviceRef?: string | null;
}

export interface CorrectionResult {
  transactionId: number;
  quantityDelta: number;
  quantityAfter: number;
  revisionAfter: number;
  relationType: "reverses" | "corrects";
}
