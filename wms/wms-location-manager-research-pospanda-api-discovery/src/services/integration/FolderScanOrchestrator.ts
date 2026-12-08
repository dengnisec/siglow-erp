import fs from "node:fs";
import path from "node:path";
import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError } from "../../db/validation.js";
import { IntegrationService } from "./IntegrationService.js";
import type { IntegrationSource } from "./integrationTypes.js";
import { FileNameConflictError, FolderCsvSalesOrderAdapter } from "./adapters/FolderCsvSalesOrderAdapter.js";
import { parseFolderCsvSourceConfig, resolveSourceDirectoryTree } from "./adapters/sourceConfig.js";
import type { FolderCsvSourceConfig, SourceDirectoryTree } from "./adapters/sourceConfig.js";
import type {
  AcknowledgeOrderResult,
  DiscoveredFile,
  FileOutcome,
  NormalizedSalesOrder,
  OrderValidationIssue,
  ValidatedFile,
} from "./adapters/erpOrderAdapterTypes.js";
import { StagingOutboundService } from "./StagingOutboundService.js";

function nowIso(): string {
  return new Date().toISOString();
}

const STRUCTURAL_ISSUE_CODES = new Set(["EMPTY_FILE", "MISSING_REQUIRED_COLUMNS", "SCHEMA_VERSION_MISMATCH"]);

/** Pure content SHA used for dedupe; salted hashes look like `<sha>#dup#…` / `<sha>#force#…`. */
function contentHashOf(fileHash: string): string {
  const idx = fileHash.indexOf("#");
  return idx >= 0 ? fileHash.slice(0, idx) : fileHash;
}

function saltFileHash(contentHash: string, kind: "dup" | "force", fileName: string): string {
  return `${contentHash}#${kind}#${Date.now()}#${fileName}`;
}

export interface FileScanResult {
  fileName: string;
  outcome: FileOutcome | "skipped_unstable";
  ordersReceived: number;
  ordersCreated: number;
  ordersUpdated: number;
  ordersUnchanged: number;
  ordersIgnored: number;
  ordersConflict: number;
  ordersFailed: number;
  jobId: number | null;
  errorSummary: string | null;
}

export interface ScanResult {
  sourceCode: string;
  startedAt: string;
  completedAt: string;
  filesDiscovered: number;
  filesProcessed: number;
  filesSkippedUnstable: number;
  files: FileScanResult[];
  recoveredFromProcessing: string[];
}

export interface SourceSyncStatus {
  sourceCode: string;
  isAutoScanEnabled: boolean;
  isTimerRunning: boolean;
  isScanning: boolean;
  scanIntervalSeconds: number;
  lastScanAt: string | null;
  lastScanResult: ScanResult | null;
  dirs: SourceDirectoryTree;
  config: FolderCsvSourceConfig;
}

interface TrackedFileState {
  size: number;
  mtimeMs: number;
  firstSeenAt: number;
}

interface SourceRuntime {
  timer: ReturnType<typeof setInterval> | null;
  isScanning: boolean;
  lastScanAt: string | null;
  lastScanResult: ScanResult | null;
  stability: Map<string, TrackedFileState>;
}

/**
 * Stage 19.0: polls a folder-CSV ERP source's inbound/ready directory, applies the file
 * stability window, hands stable files to FolderCsvSalesOrderAdapter, and persists results via
 * StagingOutboundService. Never calls InventoryService and never creates outbound_orders —
 * this only maintains staging + integration traceability records.
 */
export class FolderScanOrchestrator {
  private readonly integration: IntegrationService;
  private readonly staging: StagingOutboundService;
  private readonly runtimes = new Map<string, SourceRuntime>();

  constructor(
    private readonly db: SqliteDatabase,
    private readonly dataRoot: string,
  ) {
    this.integration = new IntegrationService(db);
    this.staging = new StagingOutboundService(db);
  }

  private runtimeFor(sourceCode: string): SourceRuntime {
    let rt = this.runtimes.get(sourceCode);
    if (!rt) {
      rt = { timer: null, isScanning: false, lastScanAt: null, lastScanResult: null, stability: new Map() };
      this.runtimes.set(sourceCode, rt);
    }
    return rt;
  }

  private requireSource(sourceCode: string): IntegrationSource {
    const source = this.integration.getSourceByCode(sourceCode);
    if (!source) throw new NotFoundError(`INTEGRATION_SOURCE_NOT_FOUND: ${sourceCode}`);
    return source;
  }

  private dirsFor(source: IntegrationSource) {
    const config = parseFolderCsvSourceConfig(source.config_json ?? null);
    return resolveSourceDirectoryTree(this.dataRoot, source.source_code, config.customRootPath);
  }

  getStatus(sourceCode: string): SourceSyncStatus {
    const source = this.requireSource(sourceCode);
    const config = parseFolderCsvSourceConfig(source.config_json ?? null);
    const dirs = this.dirsFor(source);
    const rt = this.runtimeFor(sourceCode);
    return {
      sourceCode,
      isAutoScanEnabled: config.isAutoScanEnabled,
      isTimerRunning: rt.timer !== null,
      isScanning: rt.isScanning,
      scanIntervalSeconds: config.scanIntervalSeconds,
      lastScanAt: rt.lastScanAt,
      lastScanResult: rt.lastScanResult,
      dirs,
      config,
    };
  }

  /** Starts the periodic timer for a source (idempotent — restarts with the current config). */
  start(sourceCode: string): SourceSyncStatus {
    const source = this.requireSource(sourceCode);
    const config = parseFolderCsvSourceConfig(source.config_json ?? null);
    const rt = this.runtimeFor(sourceCode);
    if (rt.timer) clearInterval(rt.timer);
    rt.timer = setInterval(() => {
      void this.scanOnce(sourceCode, "scheduled").catch(() => {
        // scanOnce already records failures via job/event bookkeeping; swallow here so the
        // interval keeps running.
      });
    }, config.scanIntervalSeconds * 1000);
    if (typeof rt.timer.unref === "function") rt.timer.unref();
    return this.getStatus(sourceCode);
  }

  stop(sourceCode: string): SourceSyncStatus {
    const rt = this.runtimeFor(sourceCode);
    if (rt.timer) {
      clearInterval(rt.timer);
      rt.timer = null;
    }
    return this.getStatus(sourceCode);
  }

  /**
   * Runs one scan cycle: crash recovery, stability-window filtering, then processes every
   * stable file. Safe to call concurrently with itself — a second call while one is already
   * running for the same source is refused.
   */
  async scanOnce(sourceCode: string, triggerType: "manual" | "scheduled" = "manual"): Promise<ScanResult> {
    const source = this.requireSource(sourceCode);
    const rt = this.runtimeFor(sourceCode);
    if (rt.isScanning) {
      throw new ValidationError("SCAN_ALREADY_IN_PROGRESS");
    }
    rt.isScanning = true;
    const startedAt = nowIso();
    try {
      const config = parseFolderCsvSourceConfig(source.config_json ?? null);
      const dirs = this.dirsFor(source);
      const adapter = new FolderCsvSalesOrderAdapter(config, dirs);

      const recoveredFromProcessing = this.recoverProcessingLeftovers(source, dirs);

      const discovered = await adapter.discover();
      const stableFiles: DiscoveredFile[] = [];
      const seenNow = new Set<string>();
      const now = Date.now();
      for (const file of discovered) {
        seenNow.add(file.fileName);
        const tracked = rt.stability.get(file.fileName);
        if (!tracked || tracked.size !== file.size || tracked.mtimeMs !== file.mtimeMs) {
          rt.stability.set(file.fileName, { size: file.size, mtimeMs: file.mtimeMs, firstSeenAt: now });
          continue;
        }
        const stableForMs = now - tracked.firstSeenAt;
        if (stableForMs >= config.fileStabilitySeconds * 1000) {
          stableFiles.push(file);
        }
      }
      for (const fileName of [...rt.stability.keys()]) {
        if (!seenNow.has(fileName)) rt.stability.delete(fileName);
      }

      const fileResults: FileScanResult[] = [];
      for (const file of stableFiles) {
        rt.stability.delete(file.fileName);
        const result = await this.processFile(source, config, dirs, adapter, file, triggerType);
        fileResults.push(result);
      }

      const result: ScanResult = {
        sourceCode,
        startedAt,
        completedAt: nowIso(),
        filesDiscovered: discovered.length,
        filesProcessed: fileResults.length,
        filesSkippedUnstable: discovered.length - stableFiles.length,
        files: fileResults,
        recoveredFromProcessing,
      };
      rt.lastScanAt = result.completedAt;
      rt.lastScanResult = result;
      return result;
    } finally {
      rt.isScanning = false;
    }
  }

  /**
   * Human override: import a file previously parked as content-duplicate.
   * Creates a new ingest + staging order(s); marks the duplicate review row abandoned.
   */
  async forceImportDuplicate(
    ingestFileId: number,
    input: { actor: string; reason?: string | null },
  ): Promise<FileScanResult> {
    const actor = input.actor.trim();
    if (!actor) throw new ValidationError("actor is required");

    const row = this.db
      .prepare(`SELECT * FROM integration_ingest_files WHERE id = ?`)
      .get(ingestFileId) as
      | {
          id: number;
          source_id: number;
          original_filename: string;
          file_hash: string;
          status: string;
          archived_rel_path: string | null;
        }
      | undefined;
    if (!row) throw new NotFoundError(`INGEST_FILE_NOT_FOUND: ${ingestFileId}`);
    if (row.status !== "duplicate") {
      throw new ValidationError("ONLY_DUPLICATE_FILES_CAN_BE_FORCE_IMPORTED");
    }
    if (!row.archived_rel_path) {
      throw new ValidationError("DUPLICATE_FILE_PATH_MISSING");
    }

    const source = this.integration.getSourceById(row.source_id);
    if (!source) throw new NotFoundError(`INTEGRATION_SOURCE_NOT_FOUND: ${row.source_id}`);
    const config = parseFolderCsvSourceConfig(source.config_json ?? null);
    const dirs = this.dirsFor(source);
    const adapter = new FolderCsvSalesOrderAdapter(config, dirs);

    const absPath = path.resolve(dirs.root, row.archived_rel_path);
    const relFromRoot = path.relative(path.resolve(dirs.root), absPath);
    if (
      !relFromRoot ||
      relFromRoot.startsWith("..") ||
      path.isAbsolute(relFromRoot) ||
      !fs.existsSync(absPath)
    ) {
      throw new NotFoundError(`DUPLICATE_FILE_MISSING: ${row.archived_rel_path}`);
    }

    let fileName = row.original_filename;
    let processingPath = path.join(dirs.inbound.processing, fileName);
    if (fs.existsSync(processingPath)) {
      const ext = path.extname(fileName);
      const base = fileName.slice(0, fileName.length - ext.length);
      fileName = `${base}-force-${Date.now()}${ext}`;
      processingPath = path.join(dirs.inbound.processing, fileName);
    }
    fs.renameSync(absPath, processingPath);
    const stat = fs.statSync(processingPath);

    const result = await this.processFile(
      source,
      config,
      dirs,
      adapter,
      {
        fileName,
        absolutePath: processingPath,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      },
      "manual",
      {
        forceImport: true,
        contentHash: contentHashOf(row.file_hash),
        supersedesIngestFileId: row.id,
        actor,
        reason: input.reason?.trim() || null,
      },
    );

    return result;
  }

  /** Human decision: keep the duplicate skipped (no staging order). */
  dismissDuplicate(
    ingestFileId: number,
    input: { actor: string; reason?: string | null },
  ): { id: number; status: "abandoned" } {
    const actor = input.actor.trim();
    if (!actor) throw new ValidationError("actor is required");

    const row = this.db
      .prepare(`SELECT id, source_id, status, integration_job_id FROM integration_ingest_files WHERE id = ?`)
      .get(ingestFileId) as
      | { id: number; source_id: number; status: string; integration_job_id: number | null }
      | undefined;
    if (!row) throw new NotFoundError(`INGEST_FILE_NOT_FOUND: ${ingestFileId}`);
    if (row.status !== "duplicate") {
      throw new ValidationError("ONLY_DUPLICATE_FILES_CAN_BE_DISMISSED");
    }

    const now = nowIso();
    const note = `ignored by ${actor}${input.reason?.trim() ? `: ${input.reason.trim()}` : ""}`;
    this.db
      .prepare(
        `UPDATE integration_ingest_files
         SET status = 'abandoned',
             error_summary = CASE
               WHEN error_summary IS NULL OR error_summary = '' THEN ?
               ELSE error_summary || ' | ' || ?
             END,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(note, note, now, row.id);

    if (row.integration_job_id) {
      this.integration.appendEvent({
        integrationJobId: row.integration_job_id,
        sourceId: row.source_id,
        eventType: "duplicate_file_dismissed",
        status: "ignored",
        severity: "info",
        message: note,
      });
    }

    return { id: row.id, status: "abandoned" };
  }

  /** Requeues any files left in processing/ from a previous crash back into ready/. */
  private recoverProcessingLeftovers(source: IntegrationSource, dirs: SourceDirectoryTree): string[] {
    const entries = fs.readdirSync(dirs.inbound.processing, { withFileTypes: true }).filter((e) => e.isFile());
    const recovered: string[] = [];
    for (const entry of entries) {
      const from = path.join(dirs.inbound.processing, entry.name);
      const to = path.join(dirs.inbound.ready, entry.name);
      try {
        fs.renameSync(from, to);
        recovered.push(entry.name);
      } catch {
        continue;
      }
    }
    if (recovered.length > 0) {
      const job = this.integration.createJob({
        sourceId: source.id,
        direction: "inbound",
        entityType: "sales_order",
        triggerType: "system",
      });
      this.integration.startJob(job.id);
      this.integration.appendEvent({
        integrationJobId: job.id,
        sourceId: source.id,
        eventType: "crash_recovery_requeued",
        status: "recovered",
        severity: "warning",
        message: `requeued ${recovered.length} file(s) left in processing/: ${recovered.join(", ")}`,
      });
      this.integration.completeJob(job.id);
    }
    return recovered;
  }

  private async processFile(
    source: IntegrationSource,
    config: FolderCsvSourceConfig,
    dirs: SourceDirectoryTree,
    adapter: FolderCsvSalesOrderAdapter,
    file: DiscoveredFile,
    triggerType: "manual" | "scheduled",
    options?: {
      forceImport?: boolean;
      contentHash?: string;
      supersedesIngestFileId?: number;
      actor?: string;
      reason?: string | null;
    },
  ): Promise<FileScanResult> {
    const alreadyInProcessing =
      path.normalize(file.absolutePath).startsWith(path.normalize(dirs.inbound.processing + path.sep)) ||
      path.normalize(file.absolutePath) === path.normalize(dirs.inbound.processing);

    let processingPath: string;
    try {
      if (alreadyInProcessing || options?.forceImport) {
        processingPath = file.absolutePath;
      } else {
        processingPath = adapter.moveToProcessing(file.fileName);
      }
    } catch (error) {
      if (error instanceof FileNameConflictError) {
        const conflictPath = path.join(dirs.inbound.conflict, file.fileName);
        fs.renameSync(file.absolutePath, conflictPath);
        const job = await this.auditOnlyJob(source, "file_name_conflict", error.message);
        return this.emptyFileResult(file.fileName, "conflict", job.id, error.message);
      }
      throw error;
    }

    const discoveredAt = nowIso();
    let readResult;
    try {
      readResult = await adapter.read({ ...file, absolutePath: processingPath });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const job = await this.auditOnlyJob(source, "file_read_failed", message);
      const ack = await adapter
        .acknowledge({
          fileName: file.fileName,
          processingPath,
          outcome: "failed",
          orderResults: [],
          errorSummary: message,
        })
        .catch(() => null);
      const finalPath = ack?.finalPath ?? adapter.moveToOutcomeFolder(processingPath, "failed");
      this.insertIngestFileRecord({
        sourceId: source.id,
        originalFilename: file.fileName,
        fileHash: `unreadable:${file.fileName}:${file.size}:${file.mtimeMs}`,
        fileSize: file.size,
        schemaVersion: config.schemaVersion,
        rowCount: null,
        status: "failed",
        discoveredAt,
        processingStartedAt: discoveredAt,
        completedAt: nowIso(),
        archivedRelPath: path.relative(dirs.root, finalPath),
        resultRelPath: ack?.resultFileRelPath ?? null,
        integrationJobId: job.id,
        errorSummary: message,
      });
      return this.emptyFileResult(file.fileName, "failed", job.id, message);
    }

    let ingestFileId: number | "duplicate";
    if (options?.forceImport) {
      const contentHash = options.contentHash ?? readResult.fileHash;
      ingestFileId = this.insertForcedDiscoveredIngestFile({
        sourceId: source.id,
        originalFilename: file.fileName,
        fileHash: saltFileHash(contentHash, "force", file.fileName),
        fileSize: readResult.fileSize,
        schemaVersion: config.schemaVersion,
        rowCount: readResult.rowCount,
        discoveredAt,
      });
    } else {
      ingestFileId = this.tryInsertDiscoveredIngestFile({
        sourceId: source.id,
        originalFilename: file.fileName,
        fileHash: readResult.fileHash,
        fileSize: readResult.fileSize,
        schemaVersion: config.schemaVersion,
        rowCount: readResult.rowCount,
        discoveredAt,
      });
    }

    if (ingestFileId === "duplicate") {
      const contentHash = readResult.fileHash;
      const original = this.db
        .prepare(
          `SELECT i.original_filename AS original_filename, j.job_no AS job_no
           FROM integration_ingest_files i
           LEFT JOIN integration_jobs j ON j.id = i.integration_job_id
           WHERE i.source_id = ?
             AND (i.file_hash = ? OR i.file_hash LIKE ?)
           ORDER BY i.id ASC
           LIMIT 1`,
        )
        .get(source.id, contentHash, `${contentHash}#%`) as
        | { original_filename: string; job_no: string | null }
        | undefined;
      const message = original?.job_no
        ? `内容与已导入文件相同（原文件 ${original.original_filename}，任务 ${original.job_no}）。可能是同一客户不同分店的复制订单，请在「文件」页人工决定是否仍要导入。`
        : `内容与已导入文件相同（原文件 ${original?.original_filename ?? "unknown"}）。可能是同一客户不同分店的复制订单，请在「文件」页人工决定是否仍要导入。`;
      const job = await this.auditOnlyJob(source, "duplicate_file_needs_review", message);
      const ack = await adapter
        .acknowledge({
          fileName: file.fileName,
          processingPath,
          outcome: "duplicate",
          orderResults: [],
          errorSummary: message,
        })
        .catch(() => null);
      const finalPath = ack?.finalPath ?? adapter.moveToOutcomeFolder(processingPath, "duplicate");
      this.insertIngestFileRecord({
        sourceId: source.id,
        originalFilename: file.fileName,
        fileHash: saltFileHash(contentHash, "dup", file.fileName),
        fileSize: readResult.fileSize,
        schemaVersion: config.schemaVersion,
        rowCount: readResult.rowCount,
        status: "duplicate",
        discoveredAt,
        processingStartedAt: discoveredAt,
        completedAt: nowIso(),
        archivedRelPath: path.relative(dirs.root, finalPath),
        resultRelPath: ack?.resultFileRelPath ?? null,
        integrationJobId: job.id,
        errorSummary: message,
      });
      return this.emptyFileResult(file.fileName, "duplicate", job.id, message);
    }

    const validated = adapter.validate(readResult);
    const structuralIssue = validated.issues.find((i) => STRUCTURAL_ISSUE_CODES.has(i.code));
    if (structuralIssue) {
      const job = await this.auditOnlyJob(source, "file_structure_invalid", structuralIssue.message);
      const ack = await adapter
        .acknowledge({
          fileName: file.fileName,
          processingPath,
          outcome: "failed",
          orderResults: [],
          errorSummary: structuralIssue.message,
        })
        .catch(() => null);
      const finalPath = ack?.finalPath ?? adapter.moveToOutcomeFolder(processingPath, "failed");
      this.updateIngestFileRecord(ingestFileId, {
        status: "failed",
        rowCount: validated.rowCount,
        completedAt: nowIso(),
        archivedRelPath: path.relative(dirs.root, finalPath),
        resultRelPath: ack?.resultFileRelPath ?? null,
        integrationJobId: job.id,
        errorSummary: structuralIssue.message,
      });
      return this.emptyFileResult(file.fileName, "failed", job.id, structuralIssue.message);
    }

    const job = this.integration.createJob({
      sourceId: source.id,
      direction: "inbound",
      entityType: "sales_order",
      triggerType: triggerType === "manual" ? "manual" : "folder",
    });
    this.integration.startJob(job.id);
    this.updateIngestFileRecord(ingestFileId, {
      status: "processing",
      rowCount: validated.rowCount,
      processingStartedAt: nowIso(),
      integrationJobId: job.id,
    });

    const orderResults: AcknowledgeOrderResult[] = [];
    const counts = { created: 0, updated: 0, unchanged: 0, ignored: 0, conflict: 0, failed: 0 };

    for (const issue of validated.issues) {
      if (!issue.externalOrderId) continue;
      counts.failed += 1;
      orderResults.push({
        externalOrderId: issue.externalOrderId,
        externalOrderNo: issue.externalOrderId,
        status: "failed",
        message: issue.message,
      });
      this.integration.appendEvent({
        integrationJobId: job.id,
        sourceId: source.id,
        eventType: "staging_order_validation_failed",
        status: "failed",
        severity: "error",
        externalEntityType: "sales_order",
        externalEntityId: issue.externalOrderId,
        externalLineId: issue.externalLineId,
        message: issue.message,
      });
    }

    for (const order of validated.orders) {
      try {
        const upsertResult = this.staging.upsertFromNormalizedOrder({
          sourceId: source.id,
          jobId: job.id,
          order,
          sourceDefaultWarehouseId: config.defaultWarehouseId,
          importFilename: file.fileName,
        });
        counts[toCountKey(upsertResult.outcome)] += 1;
        orderResults.push({
          externalOrderId: order.externalOrderId,
          externalOrderNo: order.externalOrderNo,
          status: upsertResult.outcome,
          message: upsertResult.reason ?? null,
        });
      } catch (error) {
        counts.failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        orderResults.push({
          externalOrderId: order.externalOrderId,
          externalOrderNo: order.externalOrderNo,
          status: "failed",
          message,
        });
        this.integration.appendEvent({
          integrationJobId: job.id,
          sourceId: source.id,
          eventType: "staging_order_failed",
          status: "failed",
          severity: "error",
          externalEntityType: "sales_order",
          externalEntityId: order.externalOrderId,
          message,
        });
      }
    }

    this.integration.bumpJobCounts(job.id, {
      receivedCount: validated.orders.length + validated.issues.filter((i) => i.externalOrderId).length,
      createdCount: counts.created,
      updatedCount: counts.updated,
      unchangedCount: counts.unchanged,
      ignoredCount: counts.ignored,
      conflictCount: counts.conflict,
      failedCount: counts.failed,
    });
    this.integration.completeJob(job.id, readResult.fileHash);

    const ack = await adapter.acknowledge({
      fileName: file.fileName,
      processingPath,
      outcome: "processed",
      orderResults,
      errorSummary: null,
    });
    this.updateIngestFileRecord(ingestFileId, {
      status: "processed",
      completedAt: nowIso(),
      archivedRelPath: path.relative(dirs.root, ack.finalPath),
      resultRelPath: ack.resultFileRelPath,
    });

    if (options?.forceImport && options.supersedesIngestFileId) {
      const note = `force-imported as ingest #${ingestFileId} by ${options.actor ?? "unknown"}${
        options.reason ? `: ${options.reason}` : ""
      }`;
      this.db
        .prepare(
          `UPDATE integration_ingest_files
           SET status = 'abandoned',
               error_summary = CASE
                 WHEN error_summary IS NULL OR error_summary = '' THEN ?
                 ELSE error_summary || ' | ' || ?
               END,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(note, note, nowIso(), options.supersedesIngestFileId);
      this.integration.appendEvent({
        integrationJobId: job.id,
        sourceId: source.id,
        eventType: "duplicate_file_force_imported",
        status: "created",
        severity: "warning",
        message: note,
      });
    }

    return {
      fileName: file.fileName,
      outcome: "processed",
      ordersReceived: validated.orders.length + validated.issues.filter((i) => i.externalOrderId).length,
      ordersCreated: counts.created,
      ordersUpdated: counts.updated,
      ordersUnchanged: counts.unchanged,
      ordersIgnored: counts.ignored,
      ordersConflict: counts.conflict,
      ordersFailed: counts.failed,
      jobId: job.id,
      errorSummary: null,
    };
  }

  private emptyFileResult(
    fileName: string,
    outcome: FileOutcome,
    jobId: number | null,
    errorSummary: string | null,
  ): FileScanResult {
    return {
      fileName,
      outcome,
      ordersReceived: 0,
      ordersCreated: 0,
      ordersUpdated: 0,
      ordersUnchanged: 0,
      ordersIgnored: 0,
      ordersConflict: 0,
      ordersFailed: 0,
      jobId,
      errorSummary,
    };
  }

  /** Creates a minimal completed job purely for audit-trail purposes (no order lines involved). */
  private async auditOnlyJob(source: IntegrationSource, eventType: string, message?: string) {
    const job = this.integration.createJob({
      sourceId: source.id,
      direction: "inbound",
      entityType: "sales_order",
      triggerType: "folder",
    });
    this.integration.startJob(job.id);
    this.integration.appendEvent({
      integrationJobId: job.id,
      sourceId: source.id,
      eventType,
      status: "failed",
      severity: "error",
      message: message ?? null,
    });
    this.integration.bumpJobCounts(job.id, { failedCount: 1 });
    return this.integration.completeJob(job.id);
  }

  private tryInsertDiscoveredIngestFile(input: {
    sourceId: number;
    originalFilename: string;
    fileHash: string;
    fileSize: number;
    schemaVersion: string;
    rowCount: number;
    discoveredAt: string;
  }): number | "duplicate" {
    try {
      const result = this.db
        .prepare(
          `INSERT INTO integration_ingest_files (
             source_id, original_filename, file_hash, file_size, schema_version, row_count,
             status, discovered_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'discovered', ?, ?, ?)`,
        )
        .run(
          input.sourceId,
          input.originalFilename,
          input.fileHash,
          input.fileSize,
          input.schemaVersion,
          input.rowCount,
          input.discoveredAt,
          input.discoveredAt,
          input.discoveredAt,
        );
      return Number(result.lastInsertRowid);
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        String((error as { code: unknown }).code).includes("UNIQUE")
      ) {
        return "duplicate";
      }
      throw error;
    }
  }

  /** Inserts a force-import ingest row (hash already salted — must not collide). */
  private insertForcedDiscoveredIngestFile(input: {
    sourceId: number;
    originalFilename: string;
    fileHash: string;
    fileSize: number;
    schemaVersion: string;
    rowCount: number;
    discoveredAt: string;
  }): number {
    const result = this.db
      .prepare(
        `INSERT INTO integration_ingest_files (
           source_id, original_filename, file_hash, file_size, schema_version, row_count,
           status, discovered_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'discovered', ?, ?, ?)`,
      )
      .run(
        input.sourceId,
        input.originalFilename,
        input.fileHash,
        input.fileSize,
        input.schemaVersion,
        input.rowCount,
        input.discoveredAt,
        input.discoveredAt,
        input.discoveredAt,
      );
    return Number(result.lastInsertRowid);
  }

  private insertIngestFileRecord(input: {
    sourceId: number;
    originalFilename: string;
    fileHash: string;
    fileSize: number;
    schemaVersion: string;
    rowCount: number | null;
    status: string;
    discoveredAt: string;
    processingStartedAt: string | null;
    completedAt: string | null;
    archivedRelPath: string | null;
    resultRelPath: string | null;
    integrationJobId: number | null;
    errorSummary: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO integration_ingest_files (
           source_id, original_filename, file_hash, file_size, schema_version, row_count,
           status, discovered_at, processing_started_at, completed_at, archived_rel_path,
           result_rel_path, integration_job_id, error_summary, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sourceId,
        input.originalFilename,
        input.fileHash,
        input.fileSize,
        input.schemaVersion,
        input.rowCount,
        input.status,
        input.discoveredAt,
        input.processingStartedAt,
        input.completedAt,
        input.archivedRelPath,
        input.resultRelPath,
        input.integrationJobId,
        input.errorSummary,
        input.discoveredAt,
        input.completedAt ?? input.discoveredAt,
      );
  }

  private updateIngestFileRecord(
    id: number,
    fields: Partial<{
      status: string;
      rowCount: number;
      processingStartedAt: string;
      completedAt: string;
      archivedRelPath: string;
      resultRelPath: string | null;
      integrationJobId: number;
      errorSummary: string | null;
    }>,
  ): void {
    const columns: string[] = [];
    const params: unknown[] = [];
    const map: Record<string, unknown> = {
      status: fields.status,
      row_count: fields.rowCount,
      processing_started_at: fields.processingStartedAt,
      completed_at: fields.completedAt,
      archived_rel_path: fields.archivedRelPath,
      result_rel_path: fields.resultRelPath,
      integration_job_id: fields.integrationJobId,
      error_summary: fields.errorSummary,
    };
    for (const [column, value] of Object.entries(map)) {
      if (value === undefined) continue;
      columns.push(`${column} = ?`);
      params.push(value);
    }
    if (columns.length === 0) return;
    columns.push("updated_at = ?");
    params.push(nowIso());
    params.push(id);
    this.db.prepare(`UPDATE integration_ingest_files SET ${columns.join(", ")} WHERE id = ?`).run(...params);
  }
}

function toCountKey(
  outcome: "created" | "updated" | "unchanged" | "ignored" | "cancelled" | "conflict" | "rejected",
): "created" | "updated" | "unchanged" | "ignored" | "conflict" | "failed" {
  switch (outcome) {
    case "created":
      return "created";
    case "updated":
      return "updated";
    case "unchanged":
      return "unchanged";
    case "ignored":
      return "ignored";
    case "conflict":
      return "conflict";
    case "cancelled":
      return "updated";
    case "rejected":
      return "failed";
    default:
      return "failed";
  }
}

export type { NormalizedSalesOrder, OrderValidationIssue, ValidatedFile };
