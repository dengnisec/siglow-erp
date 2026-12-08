/**
 * Stage 19.0: adapter contract for pulling ERP sales orders into WMS staging.
 * Adapters never write to the database — they only discover/read/validate/normalize
 * files and acknowledge outcomes back to the source (e.g. moving files, writing result
 * files). All DB writes happen in IntegrationService / StagingOutboundService.
 */

/** Action derived from mapping an ERP order's external_status via the source's status map. */
export type MappedOrderAction = "upsert" | "cancel" | "ignore";

export interface NormalizedSalesOrderLine {
  externalLineId: string;
  lineNo: number;
  productReference: string | null;
  barcode: string | null;
  description: string | null;
  /** Integer only — inventory quantities never carry decimals. */
  orderedQuantity: number;
  unitOfMeasure: string | null;
}

export interface NormalizedSalesOrder {
  externalOrderId: string;
  externalOrderNo: string;
  externalRevision: string | null;
  externalStatus: string | null;
  mappedAction: MappedOrderAction;
  orderDate: string | null;
  requiredShipDate: string | null;
  warehouseCode: string | null;
  customerCode: string | null;
  customerName: string | null;
  shippingName: string | null;
  shippingAddress1: string | null;
  shippingAddress2: string | null;
  shippingCity: string | null;
  shippingPostcode: string | null;
  shippingProvince: string | null;
  shippingCountry: string | null;
  shippingPhone: string | null;
  shippingEmail: string | null;
  notes: string | null;
  lines: NormalizedSalesOrderLine[];
  /** Canonical payload used for idempotency hashing (sorted-key JSON). */
  rawPayload: unknown;
}

/** A row-level or order-level problem found while validating/normalizing a discovered file. */
export interface OrderValidationIssue {
  externalOrderId: string | null;
  externalLineId: string | null;
  code: string;
  message: string;
}

export interface DiscoveredFile {
  fileName: string;
  absolutePath: string;
  size: number;
  mtimeMs: number;
}

export interface ReadFileResult {
  fileName: string;
  /** Path of the file at read time (already moved into processing/). */
  processingPath: string;
  fileHash: string;
  fileSize: number;
  rowCount: number;
  rows: Array<Record<string, string>>;
}

export interface ValidatedFile {
  fileName: string;
  processingPath: string;
  fileHash: string;
  fileSize: number;
  rowCount: number;
  schemaVersion: string;
  orders: NormalizedSalesOrder[];
  issues: OrderValidationIssue[];
}

export type FileOutcome = "processed" | "failed" | "duplicate" | "conflict";

export interface AcknowledgeOrderResult {
  externalOrderId: string;
  externalOrderNo: string;
  status: string;
  message?: string | null;
}

export interface AcknowledgeInput {
  fileName: string;
  processingPath: string;
  outcome: FileOutcome;
  orderResults: AcknowledgeOrderResult[];
  errorSummary?: string | null;
}

export interface AcknowledgeResult {
  finalPath: string;
  resultFileRelPath: string | null;
}

/**
 * Contract every ERP order adapter implements. Adapters are pure I/O + parsing —
 * no DB access. `discover` lists candidate files; the orchestrator applies the
 * stability window before calling `read`.
 */
export interface ErpOrderAdapter {
  readonly adapterCode: string;
  readonly schemaVersion: string;
  discover(): Promise<DiscoveredFile[]>;
  read(file: DiscoveredFile): Promise<ReadFileResult>;
  validate(read: ReadFileResult): ValidatedFile;
  normalize(validated: ValidatedFile): NormalizedSalesOrder[];
  acknowledge(input: AcknowledgeInput): Promise<AcknowledgeResult>;
}
