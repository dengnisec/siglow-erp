import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { listReportDefinitions, getReportDefinition, isKnownReportCode } from "./reportRegistry.js";
import type { ReportQuery } from "./reportTypes.js";
import { ReportDatasetService } from "./ReportDatasetService.js";
import { REPORT_LIMITS } from "./reportPermissions.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(iso = nowIso()): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

function stableQueryHash(reportCode: string, query: ReportQuery, datasetVersion: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ reportCode, query, datasetVersion }))
    .digest("hex");
}

export class ReportDefinitionService {
  constructor(private readonly db: SqliteDatabase) {}

  seedCatalog(createdAt = nowIso()): number {
    let n = 0;
    const ins = this.db.prepare(
      `INSERT INTO report_definitions (
         report_code, name_key, description_key, category, dataset_version,
         allowed_dimensions_json, allowed_measures_json, allowed_filters_json,
         default_columns_json, default_sort_json, supported_formats_json,
         permission_code, active, version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
       ON CONFLICT(report_code) DO NOTHING`,
    );
    const ver = this.db.prepare(
      `INSERT INTO report_definition_versions (definition_id, version, snapshot_json, created_by, created_at)
       SELECT id, 1, ?, 'system', ? FROM report_definitions WHERE report_code = ?
         AND NOT EXISTS (
           SELECT 1 FROM report_definition_versions v WHERE v.definition_id = report_definitions.id AND v.version = 1
         )`,
    );
    this.db.transaction(() => {
      for (const d of listReportDefinitions()) {
        const r = ins.run(
          d.reportCode,
          d.nameKey,
          d.descriptionKey,
          d.category,
          d.datasetVersion,
          JSON.stringify(d.allowedDimensions),
          JSON.stringify(d.allowedMeasures),
          JSON.stringify(d.allowedFilters),
          JSON.stringify(d.defaultColumns),
          JSON.stringify(d.defaultSort),
          JSON.stringify(d.supportedFormats),
          d.permissionCode,
          createdAt,
          createdAt,
        );
        if (r.changes > 0) n += 1;
        ver.run(JSON.stringify(d), createdAt, d.reportCode);
      }
    })();
    return n;
  }

  list(): Array<Record<string, unknown>> {
    this.seedCatalog();
    return this.db
      .prepare(`SELECT * FROM report_definitions WHERE active = 1 ORDER BY category, report_code`)
      .all() as Array<Record<string, unknown>>;
  }

  detail(reportCode: string): Record<string, unknown> {
    this.seedCatalog();
    const row = this.db
      .prepare(`SELECT * FROM report_definitions WHERE report_code = ?`)
      .get(reportCode) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("reports_unknown_report_code");
    const versions = this.db
      .prepare(
        `SELECT version, created_at, created_by FROM report_definition_versions
         WHERE definition_id = ? ORDER BY version DESC`,
      )
      .all(row.id) as Array<Record<string, unknown>>;
    const meta = getReportDefinition(reportCode);
    return { ...row, versions, registry: meta };
  }
}

export class ReportRunService {
  private readonly datasets: ReportDatasetService;
  private readonly defs: ReportDefinitionService;

  constructor(private readonly db: SqliteDatabase) {
    this.datasets = new ReportDatasetService(db);
    this.defs = new ReportDefinitionService(db);
  }

  private nextRunNo(): string {
    const day = dayStamp();
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO report_run_sequences (day, last_seq) VALUES (?, 1)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq AS s FROM report_run_sequences WHERE day = ?`)
        .get(day) as { s: number };
      return `RPT-${day}-${String(row.s).padStart(6, "0")}`;
    })();
  }

  validateQuery(reportCode: string, query: ReportQuery): void {
    if (!isKnownReportCode(reportCode)) throw new ValidationError("reports_unknown_report_code");
    const def = getReportDefinition(reportCode)!;
    if (!query.warehouseIds?.length) throw new ValidationError("reports_warehouse_required");
    if (query.columns?.length) {
      const allowed = new Set(def.defaultColumns);
      for (const c of query.columns) {
        if (!allowed.has(c)) throw new ValidationError("reports_column_not_allowed");
      }
    }
    if (query.sort?.length) {
      const allowed = new Set(def.defaultColumns);
      for (const s of query.sort) {
        if (!allowed.has(s.field)) throw new ValidationError("reports_sort_not_allowed");
      }
    }
    const pageSize = query.pageSize ?? REPORT_LIMITS.DEFAULT_PAGE_SIZE;
    if (pageSize > REPORT_LIMITS.MAX_PREVIEW_ROWS) {
      throw new ValidationError("reports_page_size_exceeded");
    }
  }

  preview(input: {
    reportCode: string;
    query: ReportQuery;
    generatedBy?: string | null;
    role?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    this.defs.seedCatalog();
    this.validateQuery(input.reportCode, input.query);
    const def = getReportDefinition(input.reportCode)!;
    const queryHash = stableQueryHash(input.reportCode, input.query, def.datasetVersion);
    const ts = nowIso();
    const dataset = this.datasets.build(input.reportCode, input.query, {
      limit: Math.min(
        input.query.pageSize ?? REPORT_LIMITS.MAX_PREVIEW_ROWS,
        REPORT_LIMITS.MAX_PREVIEW_ROWS,
      ),
      ...(input.role !== undefined ? { role: input.role } : {}),
    });
    const defRow = this.db
      .prepare(`SELECT id, version FROM report_definitions WHERE report_code = ?`)
      .get(input.reportCode) as { id: number; version: number };
    const runNo = this.nextRunNo();
    const ins = this.db
      .prepare(
        `INSERT INTO report_runs (
           run_no, report_code, definition_id, definition_version, warehouse_scope_json,
           query_json, query_hash, dataset_version, mode, status, row_count, estimated_total,
           data_quality, warning_count, client_event_id, generated_by, started_at, completed_at,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'preview', 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runNo,
        input.reportCode,
        defRow.id,
        defRow.version,
        JSON.stringify(input.query.warehouseIds),
        JSON.stringify(input.query),
        queryHash,
        def.datasetVersion,
        dataset.rowCount,
        dataset.estimatedTotal,
        dataset.dataQuality,
        dataset.warnings.length,
        input.clientEventId ?? null,
        input.generatedBy ?? null,
        ts,
        ts,
        ts,
        ts,
      );
    return {
      runId: Number(ins.lastInsertRowid),
      runNo,
      mode: "preview",
      status: "completed",
      queryHash,
      dataset,
      note: "Preview does not create export files",
      limits: REPORT_LIMITS,
      generatedAt: ts,
      period: null,
      warehouseIds: input.query.warehouseIds,
      datasetVersion: def.datasetVersion,
    };
  }

  createRun(input: {
    reportCode: string;
    query: ReportQuery;
    mode?: "export" | "snapshot";
    generatedBy?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    this.defs.seedCatalog();
    this.validateQuery(input.reportCode, input.query);
    if (input.clientEventId) {
      const dup = this.db
        .prepare(`SELECT * FROM report_runs WHERE client_event_id = ?`)
        .get(input.clientEventId) as Record<string, unknown> | undefined;
      if (dup) return { ...dup, duplicate: true };
    }
    const def = getReportDefinition(input.reportCode)!;
    const queryHash = stableQueryHash(input.reportCode, input.query, def.datasetVersion);
    const defRow = this.db
      .prepare(`SELECT id, version FROM report_definitions WHERE report_code = ?`)
      .get(input.reportCode) as { id: number; version: number };
    const ts = nowIso();
    const runNo = this.nextRunNo();
    const ins = this.db
      .prepare(
        `INSERT INTO report_runs (
           run_no, report_code, definition_id, definition_version, warehouse_scope_json,
           query_json, query_hash, dataset_version, mode, status, generated_by, client_event_id,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?)`,
      )
      .run(
        runNo,
        input.reportCode,
        defRow.id,
        defRow.version,
        JSON.stringify(input.query.warehouseIds),
        JSON.stringify(input.query),
        queryHash,
        def.datasetVersion,
        input.mode ?? "export",
        input.generatedBy ?? null,
        input.clientEventId ?? null,
        ts,
        ts,
      );
    return {
      runId: Number(ins.lastInsertRowid),
      runNo,
      queryHash,
      status: "ready",
      duplicate: false,
    };
  }

  getRun(runId: number): Record<string, unknown> {
    const row = this.db.prepare(`SELECT * FROM report_runs WHERE id = ?`).get(runId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new ValidationError("reports_run_not_found");
    const checkpoints = this.db
      .prepare(`SELECT * FROM report_run_checkpoints WHERE run_id = ? ORDER BY id`)
      .all(runId);
    return { ...row, checkpoints };
  }

  listRuns(limit = 50): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT * FROM report_runs ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(Math.min(200, limit)) as Array<Record<string, unknown>>;
  }

  executeChunk(input: {
    runId: number;
    maxRows?: number;
    role?: string | null;
  }): Record<string, unknown> {
    const run = this.getRun(input.runId);
    if (["cancelled", "completed", "failed"].includes(String(run.status))) {
      return { runId: input.runId, status: run.status, done: true };
    }
    const query = JSON.parse(String(run.query_json)) as ReportQuery;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE report_runs SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
      )
      .run(ts, ts, input.runId);

    const existingCp = this.db
      .prepare(
        `SELECT * FROM report_run_checkpoints WHERE run_id = ? AND checkpoint_key = 'main'`,
      )
      .get(input.runId) as Record<string, unknown> | undefined;
    if (existingCp?.cursor_json) {
      query.cursor = JSON.parse(String(existingCp.cursor_json));
    }

    const maxRows = input.maxRows ?? 5000;
    const dataset = this.datasets.build(String(run.report_code), query, {
      limit: maxRows,
      forExport: true,
      ...(input.role !== undefined ? { role: input.role } : {}),
    });
    const rowsDone = Number(existingCp?.rows_done ?? 0) + dataset.rowCount;
    this.db
      .prepare(
        `INSERT INTO report_run_checkpoints (run_id, checkpoint_key, cursor_json, rows_done, payload_json, created_at)
         VALUES (?, 'main', ?, ?, ?, ?)
         ON CONFLICT(run_id, checkpoint_key) DO UPDATE SET
           cursor_json = excluded.cursor_json,
           rows_done = excluded.rows_done,
           payload_json = excluded.payload_json`,
      )
      .run(
        input.runId,
        dataset.nextCursor ? JSON.stringify(dataset.nextCursor) : null,
        rowsDone,
        JSON.stringify({ lastBatch: dataset.rowCount, dataQuality: dataset.dataQuality }),
        ts,
      );

    const done = !dataset.nextCursor || dataset.rowCount < maxRows;
    this.db
      .prepare(
        `UPDATE report_runs SET
           status = ?, row_count = ?, estimated_total = ?, data_quality = ?,
           warning_count = ?, completed_at = CASE WHEN ? = 1 THEN ? ELSE completed_at END,
           updated_at = ?,
           checkpoint_json = ?
         WHERE id = ?`,
      )
      .run(
        done ? (dataset.warnings.length ? "completed_with_warning" : "completed") : "running",
        rowsDone,
        dataset.estimatedTotal,
        dataset.dataQuality,
        dataset.warnings.length,
        done ? 1 : 0,
        ts,
        ts,
        JSON.stringify({ rowsDone, nextCursor: dataset.nextCursor }),
        input.runId,
      );

    this.db
      .prepare(
        `INSERT INTO report_events (run_id, event_type, payload_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        input.runId,
        done ? "chunk_completed_final" : "chunk_completed",
        JSON.stringify({ rowsDone, batch: dataset.rowCount }),
        ts,
      );

    return {
      runId: input.runId,
      status: done ? "completed" : "running",
      done,
      rowsDone,
      batch: dataset.rows,
      columns: dataset.columns,
      nextCursor: dataset.nextCursor,
      dataQuality: dataset.dataQuality,
    };
  }

  cancel(runId: number, actorId?: string | null): Record<string, unknown> {
    const run = this.getRun(runId);
    if (["completed", "cancelled"].includes(String(run.status))) return run;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE report_runs SET status = 'cancelled', completed_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(ts, ts, runId);
    this.db
      .prepare(
        `INSERT INTO report_events (run_id, event_type, payload_json, actor_id, created_at)
         VALUES (?, 'cancelled', '{}', ?, ?)`,
      )
      .run(runId, actorId ?? null, ts);
    this.db
      .prepare(
        `UPDATE report_exports SET status = 'cancelled', completed_at = ?
         WHERE run_id = ? AND status IN ('pending','running')`,
      )
      .run(ts, runId);
    return this.getRun(runId);
  }

  resume(runId: number, role?: string | null): Record<string, unknown> {
    const run = this.getRun(runId);
    if (String(run.status) === "cancelled") throw new ValidationError("reports_run_cancelled");
    if (String(run.status) === "completed") return { ...run, done: true };
    // Must match definition version + query hash + dataset version (already on run row)
    return this.executeChunk({
      runId,
      ...(role !== undefined ? { role } : {}),
    });
  }
}
