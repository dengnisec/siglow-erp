/** Mobile QuickCount LAN API types (Stage 16.3). */

export type MobileUploadStatus =
  | "RECEIVED"
  | "IMPORTED"
  | "NEEDS_REVIEW"
  | "PARTIALLY_MATCHED"
  | "FAILED"
  | "COMPLETED";

export type MobileMatchStatus =
  | "matched"
  | "unmatched"
  | "ambiguous"
  | "invalid"
  | "ignored"
  | "resolved";

export type MobileResolutionAction =
  | "link_existing"
  | "add_alias_barcode"
  | "ignore"
  | "keep_pending"
  | "choose_product";

export interface MobileApiSettings {
  enabled: boolean;
  listenHost: "127.0.0.1" | "0.0.0.0";
  port: number;
  apiToken: string;
  requireToken: boolean;
  defaultWarehouseId: number | null;
  maxBodyBytes: number;
  maxItems: number;
  requestTimeoutMs: number;
  allowedDeviceIds: string[];
}

export const DEFAULT_MOBILE_API_SETTINGS: MobileApiSettings = {
  enabled: false,
  listenHost: "127.0.0.1",
  port: 8080,
  apiToken: "",
  requireToken: false,
  defaultWarehouseId: null,
  maxBodyBytes: 2_000_000,
  maxItems: 20_000,
  requestTimeoutMs: 60_000,
  allowedDeviceIds: [],
};

export interface MobileUploadItemInput {
  barcode: string;
  quantity: number;
  firstScannedAt?: string | null;
  lastScannedAt?: string | null;
}

export interface MobileUploadTransactionInput {
  transactionUuid?: string | null;
  barcode: string;
  quantityDelta: number;
  operationType?: string | null;
  source?: string | null;
  note?: string | null;
  createdAt?: string | null;
  isReversed?: boolean;
  reversedTransactionId?: string | null;
}

export interface MobileUploadWarning {
  code: string;
  message: string;
}

export interface MobileUploadRequest {
  schemaVersion?: number;
  sessionId?: string | null;
  sessionCode: string;
  sessionName?: string | null;
  operatorName?: string | null;
  deviceId?: string | null;
  appVersion?: string | null;
  createdAt?: string | null;
  completedAt?: string | null;
  revision?: number;
  jobId?: string | null;
  assignmentId?: string | null;
  assignmentRevision?: number | null;
  catalogVersion?: string | null;
  comparisonMode?: "EXPECTED_COMPARISON" | "ACTUAL_ONLY" | null;
  checksum?: string | null;
  differenceSummary?: {
    matched?: number;
    shortage?: number;
    overage?: number;
    missing?: number;
    unexpected?: number;
    unknown?: number;
    totalDifferenceQty?: number;
    checksum?: string;
    lines?: Array<{
      barcode: string;
      kind?: string;
      expectedQuantity?: number;
      actualQuantity?: number;
      difference?: number;
    }>;
  } | null;
  actualEntries?: Array<{
    barcode: string;
    quantity: number;
    undone?: boolean;
    note?: string | null;
  }> | null;
  unknownProducts?: Array<{
    barcode: string;
    tempName?: string | null;
    quantity?: number;
  }> | null;
  summary?: {
    distinctBarcodeCount?: number;
    totalQuantity?: number;
  };
  items: MobileUploadItemInput[];
  transactions?: MobileUploadTransactionInput[];
}

export interface MobileUploadSuccessResponse {
  ok: true;
  duplicate: boolean;
  uploadId: string;
  stocktakeOrderId: number | null;
  stocktakeOrderCode: string | null;
  receivedItems: number;
  matchedItems: number;
  unmatchedItems: number;
  ambiguousItems: number;
  receivedTransactions: number;
  status: MobileUploadStatus;
  warnings: MobileUploadWarning[];
}

export interface MobileErrorDetail {
  field?: string;
  message: string;
}

export interface MobileErrorResponse {
  ok: false;
  code: string;
  message: string;
  details?: MobileErrorDetail[];
  requestId: string;
}

export interface MobileCountUploadRow {
  id: number;
  upload_uuid: string;
  idempotency_key: string;
  device_id: string;
  mobile_session_id: string | null;
  mobile_session_code: string;
  mobile_session_name: string | null;
  mobile_revision: number;
  payload_hash: string;
  operator_name: string | null;
  app_version: string | null;
  stocktake_order_id: number | null;
  status: MobileUploadStatus;
  received_item_count: number;
  received_transaction_count: number;
  matched_item_count: number;
  unmatched_item_count: number;
  ambiguous_item_count: number;
  total_quantity: number;
  request_id: string | null;
  last_error: string | null;
  raw_metadata_json: string | null;
  previous_upload_id?: number | null;
  created_at: string;
  completed_at: string | null;
  updated_at: string;
  order_no?: string | null;
}

export interface MobileUploadItemRow {
  id: number;
  upload_id: number;
  barcode: string;
  quantity: number;
  first_scanned_at: string | null;
  last_scanned_at: string | null;
  match_status: MobileMatchStatus;
  product_id: number | null;
  resolution: string | null;
  resolution_product_id: number | null;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_note: string | null;
  created_at: string;
  product_reference?: string | null;
  product_name?: string | null;
}

export class MobileApiError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details: MobileErrorDetail[] | undefined;

  constructor(
    code: string,
    message: string,
    httpStatus = 400,
    details?: MobileErrorDetail[],
  ) {
    super(message);
    this.name = "MobileApiError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}
