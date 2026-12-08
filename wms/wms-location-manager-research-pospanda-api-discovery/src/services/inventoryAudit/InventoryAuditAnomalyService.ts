import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError, validatePositiveInt } from "../../db/validation.js";
import type {
  AuditAnomaly,
  AuditAnomalyFilter,
  AuditAnomalyPage,
  AuditAnomalyPaginationOptions,
  AuditAnomalySeverity,
  AuditAnomalyStatus,
  AuditAnomalyType,
  AuditScanRun,
  RunScanBatchResult,
  StartScanInput,
} from "./inventoryAuditAnomalyTypes.js";

const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;

/** Business source types that are expected to always carry a source_id (link back to a WMS order). */
const SOURCE_ID_REQUIRED_TYPES: ReadonlySet<string> = new Set([
  "inbound_order",
  "outbound_order",
  "transfer_order",
  "stocktake_order",
]);

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function mapScanRun(row: Record<string, unknown>): AuditScanRun {
  return {
    id: Number(row.id),
    scan_no: String(row.scan_no),
    scan_type: row.scan_type as AuditScanRun["scan_type"],
    scope_type: String(row.scope_type),
    scope_id: (row.scope_id as string | null) ?? null,
    status: row.status as AuditScanRun["status"],
    started_at: (row.started_at as string | null) ?? null,
    completed_at: (row.completed_at as string | null) ?? null,
    scanned_count: Number(row.scanned_count),
    anomaly_count: Number(row.anomaly_count),
    error_count: Number(row.error_count),
    last_transaction_id: row.last_transaction_id == null ? null : Number(row.last_transaction_id),
    cancel_requested: Number(row.cancel_requested),
    created_by: (row.created_by as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

function mapAnomaly(row: Record<string, unknown>): AuditAnomaly {
  return {
    id: Number(row.id),
    scan_run_id: row.scan_run_id == null ? null : Number(row.scan_run_id),
    anomaly_type: row.anomaly_type as AuditAnomalyType,
    severity: row.severity as AuditAnomalySeverity,
    status: row.status as AuditAnomalyStatus,
    entity_type: (row.entity_type as string | null) ?? null,
    entity_id: row.entity_id == null ? null : Number(row.entity_id),
    product_id: row.product_id == null ? null : Number(row.product_id),
    warehouse_id: row.warehouse_id == null ? null : Number(row.warehouse_id),
    location_id: row.location_id == null ? null : Number(row.location_id),
    batch_no: (row.batch_no as string | null) ?? null,
    transaction_id: row.transaction_id == null ? null : Number(row.transaction_id),
    source_type: (row.source_type as string | null) ?? null,
    source_id: row.source_id == null ? null : Number(row.source_id),
    source_ref: (row.source_ref as string | null) ?? null,
    integration_source_id:
      row.integration_source_id == null ? null : Number(row.integration_source_id),
    external_ref: (row.external_ref as string | null) ?? null,
    detected_at: String(row.detected_at),
    first_detected_at: String(row.first_detected_at),
    last_detected_at: String(row.last_detected_at),
    details_json: (row.details_json as string | null) ?? null,
    recommended_action: (row.recommended_action as string | null) ?? null,
    resolved_at: (row.resolved_at as string | null) ?? null,
    resolution_note: (row.resolution_note as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

interface DetectedAnomaly {
  anomalyType: AuditAnomalyType;
  severity: AuditAnomalySeverity;
  entityType?: string | null;
  entityId?: number | null;
  productId?: number | null;
  warehouseId?: number | null;
  locationId?: number | null;
  batchNo?: string | null;
  transactionId?: number | null;
  sourceType?: string | null;
  sourceId?: number | null;
  sourceRef?: string | null;
  integrationSourceId?: number | null;
  externalRef?: string | null;
  details?: Record<string, unknown> | null;
  recommendedAction?: string | null;
}

/**
 * Read-only inventory / integration anomaly detection (Stage 18.2). Never mutates stock or
 * ledger rows — only ever writes to audit_scan_runs / audit_anomalies. Scans process
 * inventory_transactions in bounded batches (never loading the whole table into memory) so
 * callers can poll progress and request cancellation between batches.
 */
export class InventoryAuditAnomalyService {
  constructor(private readonly db: SqliteDatabase) {}

  // ------------------------------------------------------------- scan runs

  private allocateScanNo(): string {
    const day = dayStamp();
    this.db
      .prepare(
        `INSERT INTO audit_scan_run_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db
        .prepare(`SELECT last_seq AS s FROM audit_scan_run_sequences WHERE day = ?`)
        .get(day) as { s: number }
    ).s;
    return `ASCAN-${day}-${String(seq).padStart(6, "0")}`;
  }

  startScan(input: StartScanInput): AuditScanRun {
    const scanNo = this.allocateScanNo();
    const now = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO audit_scan_runs (
           scan_no, scan_type, scope_type, scope_id, status, started_at, created_by, created_at
         ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
      )
      .run(
        scanNo,
        input.scanType,
        input.scopeType ?? "all",
        input.scopeId ?? null,
        now,
        input.createdBy ?? null,
        now,
      );
    return this.getScanRun(Number(result.lastInsertRowid))!;
  }

  getScanRun(id: number): AuditScanRun | null {
    const row = this.db
      .prepare("SELECT * FROM audit_scan_runs WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapScanRun(row) : null;
  }

  listScanRuns(limit = 50): AuditScanRun[] {
    const rows = this.db
      .prepare("SELECT * FROM audit_scan_runs ORDER BY id DESC LIMIT ?")
      .all(Math.min(Math.max(1, limit), 500)) as Record<string, unknown>[];
    return rows.map(mapScanRun);
  }

  /** Sets cancel_requested; the running scan honors it at the start of its next batch. */
  cancelScan(id: number): AuditScanRun {
    const scan = this.getScanRun(id);
    if (!scan) throw new ValidationError("SCAN_RUN_NOT_FOUND");
    this.db
      .prepare("UPDATE audit_scan_runs SET cancel_requested = 1 WHERE id = ?")
      .run(id);
    return this.getScanRun(id)!;
  }

  /**
   * Processes at most `batchSize` inventory_transactions rows (by id, ascending — resumable and
   * never re-scans a row twice per run). When the transaction range is exhausted, runs the
   * set-based rules (batch_normalization_conflict, inventory_without_transaction, integration
   * link conflicts/failures) once, then marks the run completed. Call repeatedly until
   * `done: true`; check `cancel_requested` via getScanRun between calls to offer a Cancel button.
   */
  runScanBatch(scanRunId: number, batchSize = DEFAULT_BATCH_SIZE): RunScanBatchResult {
    const id = validatePositiveInt("scanRunId", scanRunId);
    const scan = this.getScanRun(id);
    if (!scan) throw new ValidationError("SCAN_RUN_NOT_FOUND");
    if (scan.status !== "running") {
      return { scanRun: scan, done: true, anomaliesThisBatch: 0 };
    }
    if (scan.cancel_requested) {
      const cancelled = this.finishScan(id, "cancelled");
      return { scanRun: cancelled, done: true, anomaliesThisBatch: 0 };
    }

    const size = Math.min(Math.max(1, batchSize), 5000);
    const sinceId = scan.last_transaction_id ?? 0;
    const rows = this.db
      .prepare(
        `SELECT t.*,
           (SELECT quantity_after FROM inventory_transactions t2
            WHERE t2.product_id = t.product_id AND t2.location_id = t.location_id
              AND ifnull(t2.batch_no, '') = ifnull(t.batch_no, '')
              AND (t2.created_at < t.created_at OR (t2.created_at = t.created_at AND t2.id < t.id))
            ORDER BY t2.created_at DESC, t2.id DESC LIMIT 1) AS prev_quantity_after
         FROM inventory_transactions t
         WHERE t.id > ?
         ORDER BY t.id ASC
         LIMIT ?`,
      )
      .all(sinceId, size) as Array<Record<string, unknown>>;

    let anomaliesThisBatch = 0;
    let lastId = sinceId;
    const run = this.db.transaction(() => {
      for (const row of rows) {
        lastId = Number(row.id);
        const detected = this.checkTransactionRow(row);
        for (const anomaly of detected) {
          this.recordAnomaly(id, anomaly);
          anomaliesThisBatch += 1;
        }
      }
      this.db
        .prepare(
          `UPDATE audit_scan_runs
           SET scanned_count = scanned_count + ?, anomaly_count = anomaly_count + ?,
               last_transaction_id = ?
           WHERE id = ?`,
        )
        .run(rows.length, anomaliesThisBatch, lastId, id);
    });
    run();

    if (rows.length < size) {
      // Exhausted the transaction range for this run: finish with the set-based rules.
      const setBasedCount = this.runSetBasedRules(id);
      const completed = this.finishScan(id, "completed");
      return { scanRun: completed, done: true, anomaliesThisBatch: anomaliesThisBatch + setBasedCount };
    }

    return { scanRun: this.getScanRun(id)!, done: false, anomaliesThisBatch };
  }

  /** Convenience helper for callers/tests that want a scan run to completion in one call. */
  runScanToCompletion(scanRunId: number, batchSize = DEFAULT_BATCH_SIZE): AuditScanRun {
    let result = this.runScanBatch(scanRunId, batchSize);
    while (!result.done) {
      result = this.runScanBatch(scanRunId, batchSize);
    }
    return result.scanRun;
  }

  private finishScan(id: number, status: "completed" | "cancelled" | "failed"): AuditScanRun {
    this.db
      .prepare(`UPDATE audit_scan_runs SET status = ?, completed_at = ? WHERE id = ?`)
      .run(status, nowIso(), id);
    return this.getScanRun(id)!;
  }

  // ------------------------------------------------------ per-transaction rules

  private checkTransactionRow(row: Record<string, unknown>): DetectedAnomaly[] {
    const anomalies: DetectedAnomaly[] = [];
    const id = Number(row.id);
    const productId = row.product_id == null ? null : Number(row.product_id);
    const warehouseId = row.warehouse_id == null ? null : Number(row.warehouse_id);
    const locationId = row.location_id == null ? null : Number(row.location_id);
    const batchNo = (row.batch_no as string | null) ?? null;
    const sourceType = (row.source_type as string | null) ?? null;
    const sourceId = row.source_id == null ? null : Number(row.source_id);
    const sourceRef = (row.source_ref as string | null) ?? null;
    const transactionType = (row.transaction_type as string | null) ?? null;
    const quantityBefore = row.quantity_before == null ? null : Number(row.quantity_before);
    const quantityDelta = Number(row.quantity_delta);
    const quantityAfter = Number(row.quantity_after);
    const revisionBefore = row.revision_before == null ? null : Number(row.revision_before);
    const revisionAfter = row.revision_after == null ? null : Number(row.revision_after);
    const prevQuantityAfter =
      row.prev_quantity_after == null ? null : Number(row.prev_quantity_after);
    const base = {
      productId,
      warehouseId,
      locationId,
      batchNo,
      transactionId: id,
      sourceType,
      sourceId,
      sourceRef,
    };

    if (quantityBefore != null && quantityBefore + quantityDelta !== quantityAfter) {
      anomalies.push({
        ...base,
        anomalyType: "quantity_equation_broken",
        severity: "critical",
        details: { quantityBefore, quantityDelta, quantityAfter },
        recommendedAction: "Investigate the ledger row; quantity_before + delta must equal quantity_after.",
      });
    }

    if (revisionBefore != null && revisionAfter != null) {
      if (revisionAfter < revisionBefore) {
        anomalies.push({
          ...base,
          anomalyType: "revision_regression",
          severity: "critical",
          details: { revisionBefore, revisionAfter },
        });
      } else if (quantityDelta !== 0 && revisionAfter !== revisionBefore + 1) {
        anomalies.push({
          ...base,
          anomalyType: "revision_not_advanced",
          severity: "warning",
          details: { revisionBefore, revisionAfter },
        });
      }
    }

    if (quantityBefore != null && prevQuantityAfter != null && quantityBefore !== prevQuantityAfter) {
      anomalies.push({
        ...base,
        anomalyType: "timeline_gap",
        severity: "error",
        details: { quantityBefore, prevQuantityAfter },
        recommendedAction: "This transaction's quantity_before does not match the previous transaction's quantity_after for the same product/location/batch chain.",
      });
    }

    if (sourceType && SOURCE_ID_REQUIRED_TYPES.has(sourceType) && sourceId == null) {
      anomalies.push({
        ...base,
        anomalyType: "source_ref_missing",
        severity: "warning",
        details: { sourceType, sourceRef },
      });
    }

    if (transactionType === "correction" && !row.operator_id) {
      anomalies.push({
        ...base,
        anomalyType: "operator_missing_for_correction",
        severity: "warning",
      });
    }

    return anomalies;
  }

  // --------------------------------------------------------- set-based rules

  private runSetBasedRules(scanRunId: number): number {
    let count = 0;
    count += this.checkTransferBalance(scanRunId);
    count += this.checkBatchNormalizationConflicts(scanRunId);
    count += this.checkInventoryWithoutTransaction(scanRunId);
    count += this.checkDuplicateTransactionNos(scanRunId);
    count += this.checkCurrentStockMismatch(scanRunId);
    count += this.checkIntegrationLinks(scanRunId);
    count += this.checkIntegrationJobsAndWritebacks(scanRunId);
    return count;
  }

  private checkTransferBalance(scanRunId: number): number {
    const groups = this.db
      .prepare(
        `SELECT correlation_id, SUM(quantity_delta) AS total, COUNT(*) AS leg_count,
                MIN(product_id) AS product_id, GROUP_CONCAT(id) AS ids
         FROM inventory_transactions
         WHERE transaction_type IN ('transfer_out','transfer_in')
           AND correlation_id IS NOT NULL AND correlation_id <> ''
         GROUP BY correlation_id
         HAVING total <> 0 OR leg_count <> 2`,
      )
      .all() as Array<{
      correlation_id: string;
      total: number;
      leg_count: number;
      product_id: number;
      ids: string;
    }>;
    let count = 0;
    for (const group of groups) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "transfer_unbalanced",
        severity: "critical",
        entityType: "correlation",
        productId: group.product_id,
        sourceRef: group.correlation_id,
        details: { correlationId: group.correlation_id, total: group.total, legCount: group.leg_count, transactionIds: group.ids },
      });
      count += 1;
    }
    return count;
  }

  private checkBatchNormalizationConflicts(scanRunId: number): number {
    const groups = this.db
      .prepare(
        `SELECT product_id, location_id, LOWER(batch_no) AS norm, COUNT(DISTINCT batch_no) AS variants,
                GROUP_CONCAT(DISTINCT batch_no) AS raw_values
         FROM product_locations
         WHERE batch_no IS NOT NULL
         GROUP BY product_id, location_id, norm
         HAVING variants > 1`,
      )
      .all() as Array<{
      product_id: number;
      location_id: number;
      norm: string;
      variants: number;
      raw_values: string;
    }>;
    let count = 0;
    for (const group of groups) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "batch_normalization_conflict",
        severity: "warning",
        entityType: "product_location_batch_group",
        productId: group.product_id,
        locationId: group.location_id,
        details: { normalizedBatch: group.norm, rawValues: group.raw_values.split(",") },
        recommendedAction: "Multiple batch_no spellings resolve to the same batch at this product/location — merge or correct.",
      });
      count += 1;
    }
    return count;
  }

  private checkInventoryWithoutTransaction(scanRunId: number): number {
    const rows = this.db
      .prepare(
        `SELECT pl.id, pl.product_id, pl.location_id, pl.batch_no, pl.quantity
         FROM product_locations pl
         WHERE pl.quantity <> 0
           AND NOT EXISTS (
             SELECT 1 FROM inventory_transactions t
             WHERE t.product_id = pl.product_id AND t.location_id = pl.location_id
               AND ifnull(t.batch_no, '') = ifnull(pl.batch_no, '')
           )`,
      )
      .all() as Array<{
      id: number;
      product_id: number;
      location_id: number;
      batch_no: string | null;
      quantity: number;
    }>;
    let count = 0;
    for (const row of rows) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "inventory_without_transaction",
        severity: "error",
        entityType: "product_location",
        entityId: row.id,
        productId: row.product_id,
        locationId: row.location_id,
        batchNo: row.batch_no,
        details: { quantity: row.quantity },
        recommendedAction: "Stock exists with no ledger history — likely created outside InventoryService (bypassing the audit trail).",
      });
      count += 1;
    }
    return count;
  }

  private checkIntegrationLinks(scanRunId: number): number {
    const rows = this.db
      .prepare(
        `SELECT id, source_id, external_entity_type, external_entity_id, external_ref,
                wms_entity_type, wms_entity_id, sync_status
         FROM external_entity_links
         WHERE sync_status IN ('conflict', 'failed')`,
      )
      .all() as Array<{
      id: number;
      source_id: number;
      external_entity_type: string;
      external_entity_id: string;
      external_ref: string | null;
      wms_entity_type: string | null;
      wms_entity_id: number | null;
      sync_status: "conflict" | "failed";
    }>;
    let count = 0;
    for (const row of rows) {
      this.recordAnomaly(scanRunId, {
        anomalyType: row.sync_status === "conflict" ? "integration_link_conflict" : "integration_link_failed",
        severity: row.sync_status === "conflict" ? "warning" : "error",
        entityType: "external_entity_link",
        entityId: row.id,
        integrationSourceId: row.source_id,
        externalRef: row.external_ref,
        details: {
          externalEntityType: row.external_entity_type,
          externalEntityId: row.external_entity_id,
          wmsEntityType: row.wms_entity_type,
          wmsEntityId: row.wms_entity_id,
        },
      });
      count += 1;
    }

    const orphans = this.db
      .prepare(
        `SELECT id, source_id, external_ref FROM external_entity_links
         WHERE wms_entity_id IS NULL AND sync_status NOT IN ('ignored','cancelled')`,
      )
      .all() as Array<{ id: number; source_id: number; external_ref: string | null }>;
    for (const row of orphans) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "external_order_without_wms_order",
        severity: "warning",
        entityType: "external_entity_link",
        entityId: row.id,
        integrationSourceId: row.source_id,
        externalRef: row.external_ref,
      });
      count += 1;
    }

    const missingWmsLinks = this.db
      .prepare(
        `SELECT o.id, o.order_no AS external_ref
         FROM outbound_orders o
         WHERE NOT EXISTS (
           SELECT 1 FROM external_entity_links l
           WHERE l.wms_entity_type = 'outbound_order' AND l.wms_entity_id = o.id
         )
         LIMIT 5000`,
      )
      .all() as Array<{ id: number; external_ref: string }>;
    for (const row of missingWmsLinks) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "wms_order_without_external_source",
        severity: "info",
        entityType: "outbound_order",
        entityId: row.id,
        externalRef: row.external_ref,
        recommendedAction: "Manual WMS outbound without ERP link is allowed; flag only for audit completeness.",
      });
      count += 1;
    }
    return count;
  }

  private checkDuplicateTransactionNos(scanRunId: number): number {
    const rows = this.db
      .prepare(
        `SELECT transaction_no, COUNT(*) AS c, MIN(id) AS sample_id
         FROM inventory_transactions
         WHERE transaction_no IS NOT NULL AND transaction_no <> ''
         GROUP BY transaction_no
         HAVING c > 1`,
      )
      .all() as Array<{ transaction_no: string; c: number; sample_id: number }>;
    let count = 0;
    for (const row of rows) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "duplicate_transaction_no",
        severity: "critical",
        entityType: "inventory_transaction",
        entityId: row.sample_id,
        transactionId: row.sample_id,
        details: { transactionNo: row.transaction_no, count: row.c },
      });
      count += 1;
    }
    return count;
  }

  private checkCurrentStockMismatch(scanRunId: number): number {
    const rows = this.db
      .prepare(
        `SELECT pl.id, pl.product_id, pl.location_id, pl.batch_no, pl.quantity AS stock_qty,
                t.quantity_after AS last_after
         FROM product_locations pl
         JOIN (
           SELECT product_id, location_id, ifnull(batch_no,'') AS batch_key,
                  quantity_after,
                  ROW_NUMBER() OVER (
                    PARTITION BY product_id, location_id, ifnull(batch_no,'')
                    ORDER BY created_at DESC, id DESC
                  ) AS rn
           FROM inventory_transactions
         ) t
           ON t.product_id = pl.product_id
          AND t.location_id = pl.location_id
          AND t.batch_key = ifnull(pl.batch_no,'')
          AND t.rn = 1
         WHERE pl.quantity <> t.quantity_after
         LIMIT 5000`,
      )
      .all() as Array<{
      id: number;
      product_id: number;
      location_id: number;
      batch_no: string | null;
      stock_qty: number;
      last_after: number;
    }>;
    let count = 0;
    for (const row of rows) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "current_stock_mismatch",
        severity: "critical",
        entityType: "product_location",
        entityId: row.id,
        productId: row.product_id,
        locationId: row.location_id,
        batchNo: row.batch_no,
        details: { stockQty: row.stock_qty, lastLedgerAfter: row.last_after },
      });
      count += 1;
    }
    return count;
  }

  private checkIntegrationJobsAndWritebacks(scanRunId: number): number {
    let count = 0;
    const stuckJobs = this.db
      .prepare(
        `SELECT id, job_no, source_id, started_at FROM integration_jobs
         WHERE status = 'running'
           AND started_at IS NOT NULL
           AND started_at < datetime('now', '-1 hour')`,
      )
      .all() as Array<{ id: number; job_no: string; source_id: number; started_at: string }>;
    for (const row of stuckJobs) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "integration_job_stuck",
        severity: "error",
        entityType: "integration_job",
        entityId: row.id,
        integrationSourceId: row.source_id,
        details: { jobNo: row.job_no, startedAt: row.started_at },
      });
      count += 1;
    }

    const failedJobs = this.db
      .prepare(
        `SELECT id, job_no, source_id, error_summary FROM integration_jobs WHERE status = 'failed'`,
      )
      .all() as Array<{
      id: number;
      job_no: string;
      source_id: number;
      error_summary: string | null;
    }>;
    for (const row of failedJobs) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "integration_job_failed",
        severity: "error",
        entityType: "integration_job",
        entityId: row.id,
        integrationSourceId: row.source_id,
        details: { jobNo: row.job_no, errorSummary: row.error_summary },
      });
      count += 1;
    }

    const failedWb = this.db
      .prepare(
        `SELECT id, writeback_no, source_id, external_ref, status, last_error
         FROM integration_writebacks WHERE status IN ('failed','dead_letter')`,
      )
      .all() as Array<{
      id: number;
      writeback_no: string;
      source_id: number;
      external_ref: string | null;
      status: string;
      last_error: string | null;
    }>;
    for (const row of failedWb) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "writeback_failed",
        severity: "error",
        entityType: "integration_writeback",
        entityId: row.id,
        integrationSourceId: row.source_id,
        externalRef: row.external_ref,
        details: { writebackNo: row.writeback_no, status: row.status, lastError: row.last_error },
      });
      count += 1;
    }

    const stuckWb = this.db
      .prepare(
        `SELECT id, writeback_no, source_id, external_ref, next_retry_at
         FROM integration_writebacks
         WHERE status IN ('pending','retrying','sending')
           AND next_retry_at IS NOT NULL
           AND next_retry_at < datetime('now', '-1 hour')`,
      )
      .all() as Array<{
      id: number;
      writeback_no: string;
      source_id: number;
      external_ref: string | null;
      next_retry_at: string;
    }>;
    for (const row of stuckWb) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "writeback_stuck",
        severity: "warning",
        entityType: "integration_writeback",
        entityId: row.id,
        integrationSourceId: row.source_id,
        externalRef: row.external_ref,
        details: { writebackNo: row.writeback_no, nextRetryAt: row.next_retry_at },
      });
      count += 1;
    }

    const dupWb = this.db
      .prepare(
        `SELECT source_id, external_entity_type, external_entity_id, event_type, COUNT(*) AS c,
                MIN(id) AS sample_id, MIN(external_ref) AS external_ref
         FROM integration_writebacks
         WHERE status NOT IN ('cancelled','dead_letter')
         GROUP BY source_id, external_entity_type, external_entity_id, event_type
         HAVING c > 1`,
      )
      .all() as Array<{
      source_id: number;
      sample_id: number;
      external_ref: string | null;
      c: number;
    }>;
    for (const row of dupWb) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "duplicate_writeback",
        severity: "warning",
        entityType: "integration_writeback",
        entityId: row.sample_id,
        integrationSourceId: row.source_id,
        externalRef: row.external_ref,
        details: { count: row.c },
      });
      count += 1;
    }

    const cancelAfterShip = this.db
      .prepare(
        `SELECT id, source_id, external_ref, external_status, sync_status
         FROM external_entity_links
         WHERE lower(ifnull(external_status,'')) IN ('cancelled','canceled')
           AND sync_status = 'conflict'`,
      )
      .all() as Array<{
      id: number;
      source_id: number;
      external_ref: string | null;
      external_status: string | null;
      sync_status: string;
    }>;
    for (const row of cancelAfterShip) {
      this.recordAnomaly(scanRunId, {
        anomalyType: "external_cancel_after_shipment",
        severity: "critical",
        entityType: "external_entity_link",
        entityId: row.id,
        integrationSourceId: row.source_id,
        externalRef: row.external_ref,
        details: { externalStatus: row.external_status, syncStatus: row.sync_status },
        recommendedAction: "Do not reverse inventory automatically; use return/correction/reverse flows.",
      });
      count += 1;
    }
    return count;
  }

  // ---------------------------------------------------------------- storage

  /**
   * Upserts on a natural key so re-scanning does not create duplicate open anomalies: an
   * existing non-resolved/ignored anomaly of the same type against the same entity just has its
   * last_detected_at bumped; otherwise a new row is inserted.
   */
  private recordAnomaly(scanRunId: number, anomaly: DetectedAnomaly): void {
    const now = nowIso();
    const existing = this.findOpenAnomaly(anomaly);
    if (existing) {
      this.db
        .prepare(
          `UPDATE audit_anomalies
           SET scan_run_id = ?, last_detected_at = ?, detected_at = ?, details_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          scanRunId,
          now,
          now,
          anomaly.details ? JSON.stringify(anomaly.details) : null,
          now,
          existing.id,
        );
      return;
    }
    this.db
      .prepare(
        `INSERT INTO audit_anomalies (
           scan_run_id, anomaly_type, severity, status, entity_type, entity_id,
           product_id, warehouse_id, location_id, batch_no, transaction_id,
           source_type, source_id, source_ref, integration_source_id, external_ref,
           detected_at, first_detected_at, last_detected_at, details_json, recommended_action,
           created_at, updated_at
         ) VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        scanRunId,
        anomaly.anomalyType,
        anomaly.severity,
        anomaly.entityType ?? null,
        anomaly.entityId ?? null,
        anomaly.productId ?? null,
        anomaly.warehouseId ?? null,
        anomaly.locationId ?? null,
        anomaly.batchNo ?? null,
        anomaly.transactionId ?? null,
        anomaly.sourceType ?? null,
        anomaly.sourceId ?? null,
        anomaly.sourceRef ?? null,
        anomaly.integrationSourceId ?? null,
        anomaly.externalRef ?? null,
        now,
        now,
        now,
        anomaly.details ? JSON.stringify(anomaly.details) : null,
        anomaly.recommendedAction ?? null,
        now,
        now,
      );
  }

  private findOpenAnomaly(anomaly: DetectedAnomaly): { id: number } | undefined {
    if (anomaly.transactionId != null) {
      return this.db
        .prepare(
          `SELECT id FROM audit_anomalies
           WHERE anomaly_type = ? AND transaction_id = ? AND status IN ('open', 'acknowledged')`,
        )
        .get(anomaly.anomalyType, anomaly.transactionId) as { id: number } | undefined;
    }
    if (anomaly.entityType && anomaly.entityId != null) {
      return this.db
        .prepare(
          `SELECT id FROM audit_anomalies
           WHERE anomaly_type = ? AND entity_type = ? AND entity_id = ? AND status IN ('open', 'acknowledged')`,
        )
        .get(anomaly.anomalyType, anomaly.entityType, anomaly.entityId) as
        | { id: number }
        | undefined;
    }
    // Group-level anomalies (transfer_unbalanced) key on anomaly_type + source_ref (correlation id).
    return this.db
      .prepare(
        `SELECT id FROM audit_anomalies
         WHERE anomaly_type = ? AND ifnull(source_ref, '') = ? AND status IN ('open', 'acknowledged')`,
      )
      .get(anomaly.anomalyType, anomaly.sourceRef ?? "") as { id: number } | undefined;
  }

  // ------------------------------------------------------------- listing

  getAnomaly(id: number): AuditAnomaly | null {
    const row = this.db
      .prepare("SELECT * FROM audit_anomalies WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapAnomaly(row) : null;
  }

  updateAnomalyStatus(
    id: number,
    status: AuditAnomalyStatus,
    resolutionNote?: string | null,
  ): AuditAnomaly {
    const anomaly = this.getAnomaly(id);
    if (!anomaly) throw new ValidationError("ANOMALY_NOT_FOUND");
    const now = nowIso();
    const resolvedAt = status === "resolved" ? now : null;
    this.db
      .prepare(
        `UPDATE audit_anomalies
         SET status = ?, resolved_at = ?, resolution_note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, resolvedAt, resolutionNote ?? null, now, id);
    return this.getAnomaly(id)!;
  }

  /** Keyset pagination on (detected_at DESC, id DESC), mirroring InventoryAuditService's convention. */
  listAnomalies(
    filter: AuditAnomalyFilter = {},
    pagination: AuditAnomalyPaginationOptions = {},
  ): AuditAnomalyPage {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.scanRunId != null) {
      clauses.push("scan_run_id = ?");
      params.push(filter.scanRunId);
    }
    if (filter.anomalyType) {
      clauses.push("anomaly_type = ?");
      params.push(filter.anomalyType);
    }
    if (filter.severity) {
      clauses.push("severity = ?");
      params.push(filter.severity);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.productId != null) {
      clauses.push("product_id = ?");
      params.push(filter.productId);
    }
    if (filter.locationId != null) {
      clauses.push("location_id = ?");
      params.push(filter.locationId);
    }

    const size = Math.min(Math.max(1, pagination.pageSize ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    const cursor = pagination.cursor ?? null;
    if (cursor) {
      clauses.push("(detected_at < ? OR (detected_at = ? AND id < ?))");
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM audit_anomalies ${where} ORDER BY detected_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, size + 1) as Record<string, unknown>[];
    const hasMore = rows.length > size;
    const mapped = rows.slice(0, size).map(mapAnomaly);
    const nextCursor =
      mapped.length > 0
        ? { createdAt: mapped[mapped.length - 1]!.detected_at, id: mapped[mapped.length - 1]!.id }
        : null;
    return {
      rows: mapped,
      page: 1,
      pageSize: size,
      totalRows: mapped.length,
      pageCount: 1,
      nextCursor: hasMore ? nextCursor : null,
      prevCursor: null,
      hasMore,
    };
  }
}
