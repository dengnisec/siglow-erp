/** Stage 18.2: integration (ERP / external system) traceability foundations. No Stage 19 real API. */

export type IntegrationSourceType =
  | "erp"
  | "marketplace"
  | "customer_portal"
  | "manual_import"
  | "other";

export type IntegrationConnectionMode =
  | "api"
  | "folder"
  | "csv"
  | "xlsx"
  | "database_readonly"
  | "mock";

export interface IntegrationSource {
  id: number;
  source_code: string;
  source_name: string;
  source_type: IntegrationSourceType;
  connection_mode: IntegrationConnectionMode;
  is_active: number;
  /** Stage 19.0: adapter identifier (e.g. "folder_csv_sales_order"), null for pre-19.0 sources. */
  adapter_code: string | null;
  /** Stage 19.0: adapter-specific JSON config (paths, delimiter, schema version, status map, ...). */
  config_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateIntegrationSourceInput {
  sourceCode: string;
  sourceName: string;
  sourceType: IntegrationSourceType;
  connectionMode: IntegrationConnectionMode;
  adapterCode?: string | null;
  configJson?: string | null;
}

export type IntegrationJobDirection = "inbound" | "outbound";
export type IntegrationJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "completed_with_errors"
  | "failed"
  | "cancelled";
export type IntegrationJobTriggerType =
  | "manual"
  | "scheduled"
  | "api"
  | "folder"
  | "retry"
  | "system";

export interface IntegrationJob {
  id: number;
  job_no: string;
  source_id: number;
  direction: IntegrationJobDirection;
  entity_type: string;
  trigger_type: IntegrationJobTriggerType;
  status: IntegrationJobStatus;
  started_at: string | null;
  completed_at: string | null;
  received_count: number;
  created_count: number;
  updated_count: number;
  unchanged_count: number;
  ignored_count: number;
  conflict_count: number;
  failed_count: number;
  payload_hash: string | null;
  error_summary: string | null;
  created_by: string | null;
  created_at: string;
}

export interface CreateIntegrationJobInput {
  sourceId: number;
  direction: IntegrationJobDirection;
  entityType: string;
  triggerType: IntegrationJobTriggerType;
  createdBy?: string | null;
}

export interface JobCounts {
  receivedCount?: number;
  createdCount?: number;
  updatedCount?: number;
  unchangedCount?: number;
  ignoredCount?: number;
  conflictCount?: number;
  failedCount?: number;
}

export type ExternalLinkSyncStatus =
  | "created"
  | "updated"
  | "unchanged"
  | "ignored"
  | "conflict"
  | "failed"
  | "cancelled";

export interface ExternalEntityLink {
  id: number;
  source_id: number;
  external_entity_type: string;
  external_entity_id: string;
  external_ref: string | null;
  external_line_id: string | null;
  external_revision: string | null;
  external_status: string | null;
  wms_entity_type: string | null;
  wms_entity_id: number | null;
  wms_line_id: number | null;
  payload_hash: string | null;
  sync_status: ExternalLinkSyncStatus;
  first_synced_at: string;
  last_synced_at: string;
  last_job_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface UpsertExternalLinkInput {
  sourceId: number;
  externalEntityType: string;
  externalEntityId: string;
  externalRef?: string | null;
  externalLineId?: string | null;
  externalRevision?: string | null;
  externalStatus?: string | null;
  wmsEntityType?: string | null;
  wmsEntityId?: number | null;
  wmsLineId?: number | null;
  payload: unknown;
  jobId?: number | null;
  /** When the write is refused (e.g. order conflict), record 'conflict'/'failed' without mutating core fields. */
  forcedSyncStatus?: ExternalLinkSyncStatus;
}

export interface UpsertExternalLinkResult {
  link: ExternalEntityLink;
  syncStatus: ExternalLinkSyncStatus;
  /** True the first time this external doc/line was ever seen. */
  wasCreated: boolean;
}

export type IntegrationEventSeverity = "info" | "warning" | "error" | "critical";

export interface IntegrationEvent {
  id: number;
  integration_job_id: number;
  source_id: number;
  event_type: string;
  external_entity_type: string | null;
  external_entity_id: string | null;
  external_ref: string | null;
  external_line_id: string | null;
  wms_entity_type: string | null;
  wms_entity_id: number | null;
  wms_line_id: number | null;
  status: string;
  severity: IntegrationEventSeverity;
  message: string | null;
  payload_hash: string | null;
  metadata_json: string | null;
  created_at: string;
}

export interface AppendIntegrationEventInput {
  integrationJobId: number;
  sourceId: number;
  eventType: string;
  status: string;
  severity?: IntegrationEventSeverity;
  externalEntityType?: string | null;
  externalEntityId?: string | null;
  externalRef?: string | null;
  externalLineId?: string | null;
  wmsEntityType?: string | null;
  wmsEntityId?: number | null;
  wmsLineId?: number | null;
  message?: string | null;
  payloadHash?: string | null;
  metadata?: Record<string, unknown> | null;
}

export type IntegrationWritebackStatus =
  | "pending"
  | "sending"
  | "success"
  | "failed"
  | "retrying"
  | "dead_letter"
  | "cancelled";

export interface IntegrationWriteback {
  id: number;
  writeback_no: string;
  source_id: number;
  integration_job_id: number | null;
  external_entity_type: string;
  external_entity_id: string;
  external_ref: string | null;
  external_line_id: string | null;
  wms_entity_type: string | null;
  wms_entity_id: number | null;
  event_type: string;
  status: IntegrationWritebackStatus;
  attempt_count: number;
  payload_hash: string | null;
  last_attempt_at: string | null;
  next_retry_at: string | null;
  acknowledged_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateWritebackInput {
  sourceId: number;
  integrationJobId?: number | null;
  externalEntityType: string;
  externalEntityId: string;
  externalRef?: string | null;
  externalLineId?: string | null;
  wmsEntityType?: string | null;
  wmsEntityId?: number | null;
  eventType: string;
  payload: unknown;
}

/** Simulated ERP-tracked status, richer than the WMS OutboundOrderStatus model (dev/test fixture only). */
export type FixtureOrderStatus =
  | "draft"
  | "imported"
  | "ready"
  | "reserved"
  | "allocated"
  | "picking"
  | "partially_picked"
  | "shipped"
  | "completed"
  | "cancelled";

export type OrderConflictOutcome =
  | { outcome: "allow" }
  | { outcome: "allow_with_qty_check" }
  | { outcome: "conflict"; reason: string };

export interface MockErpSalesOrderLine {
  externalOrderId: string;
  externalLineId?: string | null;
  externalRevision?: string | null;
  /** Simulated ERP order status driving conflict-detection (defaults to "draft" for new orders). */
  orderStatus?: FixtureOrderStatus;
  wmsOutboundOrderId?: number | null;
  productReference?: string;
  quantity?: number;
  [key: string]: unknown;
}

export interface MockErpSalesOrderSyncInput {
  sourceCode?: string;
  createdBy?: string | null;
  lines: MockErpSalesOrderLine[];
}

export type LineSyncOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "ignored"
  | "conflict"
  | "failed";

export interface MockErpSalesOrderLineResult {
  externalOrderId: string;
  externalLineId: string;
  outcome: LineSyncOutcome;
  reason?: string;
  linkId: number;
}

export interface MockErpSalesOrderSyncResult {
  job: IntegrationJob;
  lines: MockErpSalesOrderLineResult[];
}
