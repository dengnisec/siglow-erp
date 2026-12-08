import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError, validatePositiveInt } from "../../db/validation.js";
import type {
  AppendIntegrationEventInput,
  CreateIntegrationJobInput,
  CreateIntegrationSourceInput,
  CreateWritebackInput,
  ExternalEntityLink,
  ExternalLinkSyncStatus,
  FixtureOrderStatus,
  IntegrationEvent,
  IntegrationJob,
  IntegrationJobStatus,
  IntegrationSource,
  IntegrationWriteback,
  IntegrationWritebackStatus,
  JobCounts,
  MockErpSalesOrderLineResult,
  MockErpSalesOrderSyncInput,
  MockErpSalesOrderSyncResult,
  UpsertExternalLinkInput,
  UpsertExternalLinkResult,
} from "./integrationTypes.js";
import {
  classifyOrderConflict,
  compareRevisions,
  normalizeExternalLineId,
  payloadHash,
} from "./integrationUtil.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

const FIXTURE_ORDER_STATUSES: ReadonlySet<string> = new Set([
  "draft", "imported", "ready", "reserved", "allocated",
  "picking", "partially_picked", "shipped", "completed", "cancelled",
]);

function asFixtureOrderStatus(value: unknown): FixtureOrderStatus {
  if (typeof value !== "string" || !FIXTURE_ORDER_STATUSES.has(value)) {
    throw new ValidationError(`invalid fixture order status: ${String(value)}`);
  }
  return value as FixtureOrderStatus;
}

function mapSource(row: Record<string, unknown>): IntegrationSource {
  return {
    id: Number(row.id),
    source_code: String(row.source_code),
    source_name: String(row.source_name),
    source_type: row.source_type as IntegrationSource["source_type"],
    connection_mode: row.connection_mode as IntegrationSource["connection_mode"],
    is_active: Number(row.is_active),
    adapter_code: (row.adapter_code as string | null) ?? null,
    config_json: (row.config_json as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapJob(row: Record<string, unknown>): IntegrationJob {
  return {
    id: Number(row.id),
    job_no: String(row.job_no),
    source_id: Number(row.source_id),
    direction: row.direction as IntegrationJob["direction"],
    entity_type: String(row.entity_type),
    trigger_type: row.trigger_type as IntegrationJob["trigger_type"],
    status: row.status as IntegrationJobStatus,
    started_at: (row.started_at as string | null) ?? null,
    completed_at: (row.completed_at as string | null) ?? null,
    received_count: Number(row.received_count),
    created_count: Number(row.created_count),
    updated_count: Number(row.updated_count),
    unchanged_count: Number(row.unchanged_count),
    ignored_count: Number(row.ignored_count),
    conflict_count: Number(row.conflict_count),
    failed_count: Number(row.failed_count),
    payload_hash: (row.payload_hash as string | null) ?? null,
    error_summary: (row.error_summary as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

function mapLink(row: Record<string, unknown>): ExternalEntityLink {
  return {
    id: Number(row.id),
    source_id: Number(row.source_id),
    external_entity_type: String(row.external_entity_type),
    external_entity_id: String(row.external_entity_id),
    external_ref: (row.external_ref as string | null) ?? null,
    external_line_id: (row.external_line_id as string | null) ?? null,
    external_revision: (row.external_revision as string | null) ?? null,
    external_status: (row.external_status as string | null) ?? null,
    wms_entity_type: (row.wms_entity_type as string | null) ?? null,
    wms_entity_id: row.wms_entity_id == null ? null : Number(row.wms_entity_id),
    wms_line_id: row.wms_line_id == null ? null : Number(row.wms_line_id),
    payload_hash: (row.payload_hash as string | null) ?? null,
    sync_status: row.sync_status as ExternalLinkSyncStatus,
    first_synced_at: String(row.first_synced_at),
    last_synced_at: String(row.last_synced_at),
    last_job_id: row.last_job_id == null ? null : Number(row.last_job_id),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapWriteback(row: Record<string, unknown>): IntegrationWriteback {
  return {
    id: Number(row.id),
    writeback_no: String(row.writeback_no),
    source_id: Number(row.source_id),
    integration_job_id: row.integration_job_id == null ? null : Number(row.integration_job_id),
    external_entity_type: String(row.external_entity_type),
    external_entity_id: String(row.external_entity_id),
    external_ref: (row.external_ref as string | null) ?? null,
    external_line_id: (row.external_line_id as string | null) ?? null,
    wms_entity_type: (row.wms_entity_type as string | null) ?? null,
    wms_entity_id: row.wms_entity_id == null ? null : Number(row.wms_entity_id),
    event_type: String(row.event_type),
    status: row.status as IntegrationWritebackStatus,
    attempt_count: Number(row.attempt_count),
    payload_hash: (row.payload_hash as string | null) ?? null,
    last_attempt_at: (row.last_attempt_at as string | null) ?? null,
    next_retry_at: (row.next_retry_at as string | null) ?? null,
    acknowledged_at: (row.acknowledged_at as string | null) ?? null,
    last_error: (row.last_error as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/**
 * Integration (ERP / external system) traceability foundation: sources, jobs, external entity
 * links, an append-only event log, and outbound writebacks. No real Stage 19 ERP API — the mock
 * sync methods exist purely to exercise idempotency and order-conflict rules in dev/test.
 */
export class IntegrationService {
  constructor(private readonly db: SqliteDatabase) {}

  // ---------------------------------------------------------------- sources

  createSource(input: CreateIntegrationSourceInput): IntegrationSource {
    const code = input.sourceCode?.trim();
    if (!code) throw new ValidationError("sourceCode is required");
    const name = input.sourceName?.trim();
    if (!name) throw new ValidationError("sourceName is required");
    const ts = nowIso();
    try {
      const result = this.db
        .prepare(
          `INSERT INTO integration_sources
             (source_code, source_name, source_type, connection_mode, is_active,
              adapter_code, config_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(
          code,
          name,
          input.sourceType,
          input.connectionMode,
          input.adapterCode ?? null,
          input.configJson ?? null,
          ts,
          ts,
        );
      return this.getSourceById(Number(result.lastInsertRowid))!;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        String((error as { code: unknown }).code).includes("UNIQUE")
      ) {
        throw new ValidationError(`Integration source already exists: ${code}`);
      }
      throw error;
    }
  }

  getSourceById(id: number): IntegrationSource | null {
    const row = this.db
      .prepare("SELECT * FROM integration_sources WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapSource(row) : null;
  }

  getSourceByCode(code: string): IntegrationSource | null {
    const row = this.db
      .prepare("SELECT * FROM integration_sources WHERE source_code = ?")
      .get(code) as Record<string, unknown> | undefined;
    return row ? mapSource(row) : null;
  }

  /** Finds the source by code, creating a mock dev/test fixture source on first use. */
  ensureMockSource(code = "MOCK-ERP"): IntegrationSource {
    return (
      this.getSourceByCode(code) ??
      this.createSource({
        sourceCode: code,
        sourceName: "Mock ERP (dev/test fixture)",
        sourceType: "erp",
        connectionMode: "mock",
      })
    );
  }

  /** Stage 19.0: updates an existing source's adapter config (e.g. folder-CSV paths/limits). */
  updateSourceConfig(sourceId: number, configJson: string, adapterCode?: string): IntegrationSource {
    const id = validatePositiveInt("sourceId", sourceId);
    if (!this.getSourceById(id)) throw new ValidationError("UNKNOWN_INTEGRATION_SOURCE");
    this.db
      .prepare(
        `UPDATE integration_sources SET config_json = ?, adapter_code = COALESCE(?, adapter_code), updated_at = ? WHERE id = ?`,
      )
      .run(configJson, adapterCode ?? null, nowIso(), id);
    return this.getSourceById(id)!;
  }

  listSources(): IntegrationSource[] {
    const rows = this.db
      .prepare("SELECT * FROM integration_sources ORDER BY source_code")
      .all() as Record<string, unknown>[];
    return rows.map(mapSource);
  }

  // ------------------------------------------------------------------- jobs

  private allocateJobNo(): string {
    const day = dayStamp();
    this.db
      .prepare(
        `INSERT INTO integration_job_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db
        .prepare(`SELECT last_seq AS s FROM integration_job_sequences WHERE day = ?`)
        .get(day) as { s: number }
    ).s;
    return `INTJOB-${day}-${String(seq).padStart(6, "0")}`;
  }

  createJob(input: CreateIntegrationJobInput): IntegrationJob {
    const sourceId = validatePositiveInt("sourceId", input.sourceId);
    if (!this.getSourceById(sourceId)) {
      throw new ValidationError("UNKNOWN_INTEGRATION_SOURCE");
    }
    const jobNo = this.allocateJobNo();
    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO integration_jobs
           (job_no, source_id, direction, entity_type, trigger_type, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
      )
      .run(jobNo, sourceId, input.direction, input.entityType, input.triggerType, input.createdBy ?? null, ts);
    return this.getJob(Number(result.lastInsertRowid))!;
  }

  startJob(jobId: number): IntegrationJob {
    const id = validatePositiveInt("jobId", jobId);
    const job = this.getJob(id);
    if (!job) throw new ValidationError("INTEGRATION_JOB_NOT_FOUND");
    if (job.status !== "queued") {
      throw new ValidationError("INTEGRATION_JOB_STATUS_INVALID");
    }
    this.db
      .prepare(`UPDATE integration_jobs SET status = 'running', started_at = ? WHERE id = ?`)
      .run(nowIso(), id);
    return this.getJob(id)!;
  }

  bumpJobCounts(jobId: number, counts: JobCounts): void {
    const id = validatePositiveInt("jobId", jobId);
    const fields: Array<[string, number | undefined]> = [
      ["received_count", counts.receivedCount],
      ["created_count", counts.createdCount],
      ["updated_count", counts.updatedCount],
      ["unchanged_count", counts.unchangedCount],
      ["ignored_count", counts.ignoredCount],
      ["conflict_count", counts.conflictCount],
      ["failed_count", counts.failedCount],
    ];
    for (const [column, delta] of fields) {
      if (!delta) continue;
      this.db
        .prepare(`UPDATE integration_jobs SET ${column} = ${column} + ? WHERE id = ?`)
        .run(delta, id);
    }
  }

  completeJob(jobId: number, payloadHashValue?: string | null): IntegrationJob {
    const id = validatePositiveInt("jobId", jobId);
    const job = this.getJob(id);
    if (!job) throw new ValidationError("INTEGRATION_JOB_NOT_FOUND");
    const status: IntegrationJobStatus =
      job.failed_count > 0 || job.conflict_count > 0 ? "completed_with_errors" : "completed";
    this.db
      .prepare(
        `UPDATE integration_jobs SET status = ?, completed_at = ?, payload_hash = ? WHERE id = ?`,
      )
      .run(status, nowIso(), payloadHashValue ?? job.payload_hash, id);
    return this.getJob(id)!;
  }

  failJob(jobId: number, errorSummary: string): IntegrationJob {
    const id = validatePositiveInt("jobId", jobId);
    if (!this.getJob(id)) throw new ValidationError("INTEGRATION_JOB_NOT_FOUND");
    this.db
      .prepare(
        `UPDATE integration_jobs SET status = 'failed', completed_at = ?, error_summary = ? WHERE id = ?`,
      )
      .run(nowIso(), errorSummary, id);
    return this.getJob(id)!;
  }

  getJob(id: number): IntegrationJob | null {
    const row = this.db
      .prepare("SELECT * FROM integration_jobs WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapJob(row) : null;
  }

  listJobs(filter: { sourceId?: number; status?: IntegrationJobStatus } = {}): IntegrationJob[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.sourceId != null) {
      clauses.push("source_id = ?");
      params.push(filter.sourceId);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM integration_jobs ${where} ORDER BY id DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapJob);
  }

  // ---------------------------------------------------------- external links

  getExternalLink(
    sourceId: number,
    externalEntityType: string,
    externalEntityId: string,
    externalLineId?: string | null,
  ): ExternalEntityLink | null {
    const normalizedLineId = normalizeExternalLineId(externalLineId);
    const row = this.db
      .prepare(
        `SELECT * FROM external_entity_links
         WHERE source_id = ? AND external_entity_type = ? AND external_entity_id = ?
           AND ifnull(external_line_id, '') = ?`,
      )
      .get(sourceId, externalEntityType, externalEntityId, normalizedLineId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapLink(row) : null;
  }

  /**
   * Idempotent upsert keyed on (source, external_entity_type, external_entity_id, normalized
   * external_line_id) — matches the DB partial unique indexes:
   * - No existing link -> insert, sync_status "created" (or forcedSyncStatus if given).
   * - Existing link, identical payload hash -> "unchanged" (no field mutation besides sync bookkeeping).
   * - Existing link, forcedSyncStatus given (e.g. an order conflict the caller already detected)
   *   -> flag sync_status only, core fields (revision/payload) are left untouched.
   * - Existing link, revision advanced -> apply update, sync_status "updated".
   * - Existing link, revision did not advance -> stale/out-of-order payload, sync_status "ignored".
   */
  upsertExternalLink(input: UpsertExternalLinkInput): UpsertExternalLinkResult {
    const sourceId = validatePositiveInt("sourceId", input.sourceId);
    if (!this.getSourceById(sourceId)) {
      throw new ValidationError("UNKNOWN_INTEGRATION_SOURCE");
    }
    const externalEntityType = input.externalEntityType?.trim();
    if (!externalEntityType) throw new ValidationError("externalEntityType is required");
    const externalEntityId = input.externalEntityId?.trim();
    if (!externalEntityId) throw new ValidationError("externalEntityId is required");
    const normalizedLineId = normalizeExternalLineId(input.externalLineId);
    const hash = payloadHash(input.payload);
    const now = nowIso();

    const existing = this.getExternalLink(
      sourceId,
      externalEntityType,
      externalEntityId,
      normalizedLineId,
    );

    if (!existing) {
      const syncStatus = input.forcedSyncStatus ?? "created";
      const result = this.db
        .prepare(
          `INSERT INTO external_entity_links (
             source_id, external_entity_type, external_entity_id, external_ref, external_line_id,
             external_revision, external_status, wms_entity_type, wms_entity_id, wms_line_id,
             payload_hash, sync_status, first_synced_at, last_synced_at, last_job_id,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sourceId,
          externalEntityType,
          externalEntityId,
          input.externalRef ?? null,
          normalizedLineId || null,
          input.externalRevision ?? null,
          input.externalStatus ?? null,
          input.wmsEntityType ?? null,
          input.wmsEntityId ?? null,
          input.wmsLineId ?? null,
          hash,
          syncStatus,
          now,
          now,
          input.jobId ?? null,
          now,
          now,
        );
      return {
        link: this.getLinkById(Number(result.lastInsertRowid))!,
        syncStatus,
        wasCreated: true,
      };
    }

    if (input.forcedSyncStatus) {
      this.db
        .prepare(
          `UPDATE external_entity_links SET sync_status = ?, last_synced_at = ?, last_job_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.forcedSyncStatus, now, input.jobId ?? existing.last_job_id, now, existing.id);
      return {
        link: this.getLinkById(existing.id)!,
        syncStatus: input.forcedSyncStatus,
        wasCreated: false,
      };
    }

    if (hash === existing.payload_hash) {
      this.db
        .prepare(
          `UPDATE external_entity_links SET sync_status = 'unchanged', last_synced_at = ?, last_job_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, input.jobId ?? existing.last_job_id, now, existing.id);
      return { link: this.getLinkById(existing.id)!, syncStatus: "unchanged", wasCreated: false };
    }

    const revisionAdvanced =
      compareRevisions(input.externalRevision, existing.external_revision) > 0;
    if (!revisionAdvanced) {
      this.db
        .prepare(
          `UPDATE external_entity_links SET sync_status = 'ignored', last_synced_at = ?, last_job_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, input.jobId ?? existing.last_job_id, now, existing.id);
      return { link: this.getLinkById(existing.id)!, syncStatus: "ignored", wasCreated: false };
    }

    this.db
      .prepare(
        `UPDATE external_entity_links SET
           external_ref = ?, external_revision = ?, external_status = ?,
           wms_entity_type = ?, wms_entity_id = ?, wms_line_id = ?,
           payload_hash = ?, sync_status = 'updated', last_synced_at = ?, last_job_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.externalRef ?? existing.external_ref,
        input.externalRevision ?? existing.external_revision,
        input.externalStatus ?? existing.external_status,
        input.wmsEntityType ?? existing.wms_entity_type,
        input.wmsEntityId ?? existing.wms_entity_id,
        input.wmsLineId ?? existing.wms_line_id,
        hash,
        now,
        input.jobId ?? existing.last_job_id,
        now,
        existing.id,
      );
    return { link: this.getLinkById(existing.id)!, syncStatus: "updated", wasCreated: false };
  }

  private getLinkById(id: number): ExternalEntityLink | null {
    const row = this.db
      .prepare("SELECT * FROM external_entity_links WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapLink(row) : null;
  }

  listExternalLinks(
    filter: { sourceId?: number; syncStatus?: ExternalLinkSyncStatus; wmsEntityType?: string; wmsEntityId?: number } = {},
  ): ExternalEntityLink[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.sourceId != null) {
      clauses.push("source_id = ?");
      params.push(filter.sourceId);
    }
    if (filter.syncStatus) {
      clauses.push("sync_status = ?");
      params.push(filter.syncStatus);
    }
    if (filter.wmsEntityType) {
      clauses.push("wms_entity_type = ?");
      params.push(filter.wmsEntityType);
    }
    if (filter.wmsEntityId != null) {
      clauses.push("wms_entity_id = ?");
      params.push(filter.wmsEntityId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM external_entity_links ${where} ORDER BY last_synced_at DESC, id DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapLink);
  }

  // ----------------------------------------------------------------- events

  /** Append-only integration event log — never updated or deleted. */
  appendEvent(input: AppendIntegrationEventInput): IntegrationEvent {
    const now = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO integration_events (
           integration_job_id, source_id, event_type, external_entity_type, external_entity_id,
           external_ref, external_line_id, wms_entity_type, wms_entity_id, wms_line_id,
           status, severity, message, payload_hash, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.integrationJobId,
        input.sourceId,
        input.eventType,
        input.externalEntityType ?? null,
        input.externalEntityId ?? null,
        input.externalRef ?? null,
        input.externalLineId ?? null,
        input.wmsEntityType ?? null,
        input.wmsEntityId ?? null,
        input.wmsLineId ?? null,
        input.status,
        input.severity ?? "info",
        input.message ?? null,
        input.payloadHash ?? null,
        input.metadata ? JSON.stringify(input.metadata) : null,
        now,
      );
    const row = this.db
      .prepare("SELECT * FROM integration_events WHERE id = ?")
      .get(Number(result.lastInsertRowid)) as Record<string, unknown>;
    return {
      id: Number(row.id),
      integration_job_id: Number(row.integration_job_id),
      source_id: Number(row.source_id),
      event_type: String(row.event_type),
      external_entity_type: (row.external_entity_type as string | null) ?? null,
      external_entity_id: (row.external_entity_id as string | null) ?? null,
      external_ref: (row.external_ref as string | null) ?? null,
      external_line_id: (row.external_line_id as string | null) ?? null,
      wms_entity_type: (row.wms_entity_type as string | null) ?? null,
      wms_entity_id: row.wms_entity_id == null ? null : Number(row.wms_entity_id),
      wms_line_id: row.wms_line_id == null ? null : Number(row.wms_line_id),
      status: String(row.status),
      severity: row.severity as IntegrationEvent["severity"],
      message: (row.message as string | null) ?? null,
      payload_hash: (row.payload_hash as string | null) ?? null,
      metadata_json: (row.metadata_json as string | null) ?? null,
      created_at: String(row.created_at),
    };
  }

  listEvents(jobId: number): IntegrationEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM integration_events WHERE integration_job_id = ? ORDER BY id ASC`,
      )
      .all(jobId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: Number(row.id),
      integration_job_id: Number(row.integration_job_id),
      source_id: Number(row.source_id),
      event_type: String(row.event_type),
      external_entity_type: (row.external_entity_type as string | null) ?? null,
      external_entity_id: (row.external_entity_id as string | null) ?? null,
      external_ref: (row.external_ref as string | null) ?? null,
      external_line_id: (row.external_line_id as string | null) ?? null,
      wms_entity_type: (row.wms_entity_type as string | null) ?? null,
      wms_entity_id: row.wms_entity_id == null ? null : Number(row.wms_entity_id),
      wms_line_id: row.wms_line_id == null ? null : Number(row.wms_line_id),
      status: String(row.status),
      severity: row.severity as IntegrationEvent["severity"],
      message: (row.message as string | null) ?? null,
      payload_hash: (row.payload_hash as string | null) ?? null,
      metadata_json: (row.metadata_json as string | null) ?? null,
      created_at: String(row.created_at),
    }));
  }

  // ------------------------------------------------------------- writebacks

  private allocateWritebackNo(): string {
    const day = dayStamp();
    this.db
      .prepare(
        `INSERT INTO integration_writeback_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db
        .prepare(`SELECT last_seq AS s FROM integration_writeback_sequences WHERE day = ?`)
        .get(day) as { s: number }
    ).s;
    return `INTWB-${day}-${String(seq).padStart(6, "0")}`;
  }

  createWriteback(input: CreateWritebackInput): IntegrationWriteback {
    const sourceId = validatePositiveInt("sourceId", input.sourceId);
    if (!this.getSourceById(sourceId)) {
      throw new ValidationError("UNKNOWN_INTEGRATION_SOURCE");
    }
    const writebackNo = this.allocateWritebackNo();
    const now = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO integration_writebacks (
           writeback_no, source_id, integration_job_id, external_entity_type, external_entity_id,
           external_ref, external_line_id, wms_entity_type, wms_entity_id, event_type, status,
           attempt_count, payload_hash, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
      )
      .run(
        writebackNo,
        sourceId,
        input.integrationJobId ?? null,
        input.externalEntityType,
        input.externalEntityId,
        input.externalRef ?? null,
        input.externalLineId ?? null,
        input.wmsEntityType ?? null,
        input.wmsEntityId ?? null,
        input.eventType,
        payloadHash(input.payload),
        now,
        now,
      );
    return this.getWritebackById(Number(result.lastInsertRowid))!;
  }

  getWritebackById(id: number): IntegrationWriteback | null {
    const row = this.db
      .prepare("SELECT * FROM integration_writebacks WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapWriteback(row) : null;
  }

  listWritebacks(
    filter: { sourceId?: number; status?: IntegrationWritebackStatus } = {},
  ): IntegrationWriteback[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.sourceId != null) {
      clauses.push("source_id = ?");
      params.push(filter.sourceId);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM integration_writebacks ${where} ORDER BY id DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapWriteback);
  }

  /**
   * Dev/test only: synchronously "sends" a pending writeback and transitions it to success or
   * failed, logging an integration event either way. No real Stage 19 ERP endpoint exists.
   */
  executeMockWriteback(
    writebackId: number,
    outcome: "success" | "failed" = "success",
    errorMessage?: string,
  ): IntegrationWriteback {
    const id = validatePositiveInt("writebackId", writebackId);
    const wb = this.getWritebackById(id);
    if (!wb) throw new ValidationError("WRITEBACK_NOT_FOUND");
    if (wb.status !== "pending" && wb.status !== "retrying") {
      throw new ValidationError("WRITEBACK_STATUS_INVALID");
    }
    const now = nowIso();
    if (outcome === "success") {
      this.db
        .prepare(
          `UPDATE integration_writebacks
           SET status = 'success', attempt_count = attempt_count + 1,
               last_attempt_at = ?, acknowledged_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, now, now, id);
    } else {
      const nextAttempt = wb.attempt_count + 1;
      const status: IntegrationWritebackStatus = nextAttempt >= 5 ? "dead_letter" : "retrying";
      this.db
        .prepare(
          `UPDATE integration_writebacks
           SET status = ?, attempt_count = ?, last_attempt_at = ?, last_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(status, nextAttempt, now, errorMessage ?? "mock writeback failure", now, id);
    }
    if (wb.integration_job_id != null) {
      this.appendEvent({
        integrationJobId: wb.integration_job_id,
        sourceId: wb.source_id,
        eventType: "writeback_" + outcome,
        status: outcome,
        severity: outcome === "success" ? "info" : "error",
        externalEntityType: wb.external_entity_type,
        externalEntityId: wb.external_entity_id,
        externalRef: wb.external_ref,
        wmsEntityType: wb.wms_entity_type,
        wmsEntityId: wb.wms_entity_id,
        message: outcome === "failed" ? errorMessage ?? null : null,
      });
    }
    return this.getWritebackById(id)!;
  }

  // ------------------------------------------------------ mock ERP scenario

  /**
   * Simulates receiving a batch of ERP sales-order lines (inbound sync). Applies idempotency
   * (unchanged/updated/ignored based on payload hash + revision) and order-conflict detection
   * (via the integration_fixture_orders dev/test fixture) before touching any external_entity_links
   * row. Never mutates WMS stock — this only maintains integration traceability records.
   */
  runMockErpSalesOrderSync(input: MockErpSalesOrderSyncInput): MockErpSalesOrderSyncResult {
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new ValidationError("lines must be a non-empty array");
    }
    const source = this.ensureMockSource(input.sourceCode ?? "MOCK-ERP");
    const job = this.createJob({
      sourceId: source.id,
      direction: "inbound",
      entityType: "sales_order",
      triggerType: "manual",
      createdBy: input.createdBy ?? null,
    });
    this.startJob(job.id);

    const results: MockErpSalesOrderLineResult[] = [];
    const counts = { created: 0, updated: 0, unchanged: 0, ignored: 0, conflict: 0, failed: 0 };

    for (const line of input.lines) {
      try {
        const result = this.applyMockSalesOrderLine(job.id, source.id, line);
        results.push(result);
        counts[result.outcome] += 1;
      } catch (error) {
        results.push({
          externalOrderId: line.externalOrderId,
          externalLineId: normalizeExternalLineId(line.externalLineId),
          outcome: "failed",
          reason: error instanceof Error ? error.message : "unknown error",
          linkId: -1,
        });
        counts.failed += 1;
      }
    }

    this.bumpJobCounts(job.id, {
      receivedCount: input.lines.length,
      createdCount: counts.created,
      updatedCount: counts.updated,
      unchangedCount: counts.unchanged,
      ignoredCount: counts.ignored,
      conflictCount: counts.conflict,
      failedCount: counts.failed,
    });
    const completedJob = this.completeJob(job.id);

    return { job: completedJob, lines: results };
  }

  private applyMockSalesOrderLine(
    jobId: number,
    sourceId: number,
    line: { externalOrderId: string; externalLineId?: string | null; externalRevision?: string | null; orderStatus?: string; wmsOutboundOrderId?: number | null } & Record<string, unknown>,
  ): MockErpSalesOrderLineResult {
    const externalOrderId = String(line.externalOrderId ?? "").trim();
    if (!externalOrderId) throw new ValidationError("externalOrderId is required");
    const externalLineId = normalizeExternalLineId(line.externalLineId as string | null | undefined);
    const fixture = this.getOrCreateFixtureOrder(
      externalOrderId,
      asFixtureOrderStatus(line.orderStatus ?? "draft"),
      line.wmsOutboundOrderId ?? null,
    );

    const existing = this.getExternalLink(sourceId, "sales_order", externalOrderId, externalLineId);
    const hash = payloadHash(line);
    const isNoOp = existing != null && hash === existing.payload_hash;
    const willChangeOrder = existing != null && !isNoOp;

    let forcedSyncStatus: ExternalLinkSyncStatus | undefined;
    let conflictReason: string | undefined;
    if (willChangeOrder) {
      const conflict = classifyOrderConflict(asFixtureOrderStatus(fixture.fixture_status));
      if (conflict.outcome === "conflict") {
        forcedSyncStatus = "conflict";
        conflictReason = conflict.reason;
      }
    }

    const upsert = this.upsertExternalLink({
      sourceId,
      externalEntityType: "sales_order",
      externalEntityId: externalOrderId,
      externalLineId,
      externalRevision: (line.externalRevision as string | null | undefined) ?? null,
      externalStatus: (line.orderStatus as string | undefined) ?? null,
      wmsEntityType: "outbound_order",
      wmsEntityId: line.wmsOutboundOrderId ?? null,
      payload: line,
      jobId,
      ...(forcedSyncStatus ? { forcedSyncStatus } : {}),
    });

    this.appendEvent({
      integrationJobId: jobId,
      sourceId,
      eventType: "sales_order_line_sync",
      status: upsert.syncStatus,
      severity:
        upsert.syncStatus === "conflict" || upsert.syncStatus === "failed" ? "warning" : "info",
      externalEntityType: "sales_order",
      externalEntityId: externalOrderId,
      externalLineId,
      wmsEntityType: "outbound_order",
      wmsEntityId: line.wmsOutboundOrderId ?? null,
      message: conflictReason ?? null,
      payloadHash: hash,
    });

    return {
      externalOrderId,
      externalLineId,
      outcome: upsert.syncStatus === "created" ? "created" : (upsert.syncStatus as MockErpSalesOrderLineResult["outcome"]),
      ...(conflictReason ? { reason: conflictReason } : {}),
      linkId: upsert.link.id,
    };
  }

  private getOrCreateFixtureOrder(
    externalRef: string,
    fixtureStatus: string,
    wmsEntityId: number | null,
  ): { id: number; external_ref: string; fixture_status: string; wms_entity_id: number | null } {
    const existing = this.db
      .prepare(`SELECT * FROM integration_fixture_orders WHERE external_ref = ?`)
      .get(externalRef) as
      | { id: number; external_ref: string; fixture_status: string; wms_entity_id: number | null }
      | undefined;
    if (existing) return existing;
    const now = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO integration_fixture_orders
           (external_ref, wms_entity_type, wms_entity_id, fixture_status, created_at, updated_at)
         VALUES (?, 'outbound_order', ?, ?, ?, ?)`,
      )
      .run(externalRef, wmsEntityId, fixtureStatus, now, now);
    return {
      id: Number(result.lastInsertRowid),
      external_ref: externalRef,
      fixture_status: fixtureStatus,
      wms_entity_id: wmsEntityId,
    };
  }

  /** Dev/test helper to advance the simulated ERP order status (e.g. to exercise conflicts). */
  setFixtureOrderStatus(externalRef: string, fixtureStatus: string): void {
    const now = nowIso();
    const result = this.db
      .prepare(
        `UPDATE integration_fixture_orders SET fixture_status = ?, updated_at = ? WHERE external_ref = ?`,
      )
      .run(fixtureStatus, now, externalRef);
    if (result.changes === 0) {
      throw new ValidationError("FIXTURE_ORDER_NOT_FOUND");
    }
  }
}
