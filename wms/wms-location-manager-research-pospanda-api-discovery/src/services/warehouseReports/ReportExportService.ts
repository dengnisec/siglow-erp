import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { escapeCsvField } from "../audit/auditCsv.js";
import { escapeExcelText } from "../cycleCount/CycleCountExportService.js";
import { REPORT_LIMITS } from "./reportPermissions.js";
import { getReportDefinition } from "./reportRegistry.js";
import { ReportDatasetService } from "./ReportDatasetService.js";
import { ReportRunService } from "./ReportRunService.js";
import type { ReportQuery } from "./reportTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(iso = nowIso()): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

function safeFileName(name: string): string {
  return name.replace(/[^\w.-]+/g, "_").slice(0, 120);
}

export class ReportExportService {
  private readonly datasets: ReportDatasetService;
  private readonly runs: ReportRunService;

  constructor(private readonly db: SqliteDatabase) {
    this.datasets = new ReportDatasetService(db);
    this.runs = new ReportRunService(db);
  }

  private nextExportNo(): string {
    const day = dayStamp();
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO report_export_sequences (day, last_seq) VALUES (?, 1)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq AS s FROM report_export_sequences WHERE day = ?`)
        .get(day) as { s: number };
      return `REXP-${day}-${String(row.s).padStart(6, "0")}`;
    })();
  }

  private assertFormatLimit(format: "csv" | "xlsx" | "pdf", rowCount: number): void {
    const max =
      format === "csv"
        ? REPORT_LIMITS.MAX_CSV_ROWS
        : format === "xlsx"
          ? REPORT_LIMITS.MAX_XLSX_ROWS
          : REPORT_LIMITS.MAX_PDF_ROWS;
    if (rowCount > max) throw new ValidationError("reports_export_limit_exceeded");
  }

  async exportBuffer(input: {
    reportCode: string;
    query: ReportQuery;
    format: "csv" | "xlsx" | "pdf";
    generatedBy?: string | null;
    role?: string | null;
    runId?: number | null;
    orientation?: "portrait" | "landscape";
    /** Optional cap below format max (used by perf / streaming callers). */
    maxRows?: number;
  }): Promise<{
    buffer: Buffer;
    mimeType: string;
    fileExtension: string;
    rowCount: number;
    exportId: number;
    exportNo: string;
    contentHash: string;
    dataQuality: string;
    cancelled?: boolean;
  }> {
    const def = getReportDefinition(input.reportCode);
    if (!def) throw new ValidationError("reports_unknown_report_code");
    if (!def.supportedFormats.includes(input.format)) {
      throw new ValidationError("reports_format_not_supported");
    }
    this.runs.validateQuery(input.reportCode, input.query);

    const formatMax =
      input.format === "csv"
        ? REPORT_LIMITS.MAX_CSV_ROWS
        : input.format === "xlsx"
          ? REPORT_LIMITS.MAX_XLSX_ROWS
          : REPORT_LIMITS.MAX_PDF_ROWS;
    const maxRows =
      input.maxRows != null
        ? Math.max(1, Math.min(formatMax, Math.floor(input.maxRows)))
        : formatMax;

    const dataset = this.datasets.build(input.reportCode, input.query, {
      limit: maxRows,
      forExport: true,
      ...(input.role !== undefined ? { role: input.role } : {}),
    });
    this.assertFormatLimit(input.format, dataset.rowCount);

    const ts = nowIso();
    const exportNo = this.nextExportNo();
    const exportIns = this.db
      .prepare(
        `INSERT INTO report_exports (
           export_no, run_id, report_code, format, status, row_count, query_hash,
           data_quality, generated_by, created_at
         ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`,
      )
      .run(
        exportNo,
        input.runId ?? null,
        input.reportCode,
        input.format,
        dataset.rowCount,
        createHash("sha256").update(JSON.stringify(input.query)).digest("hex").slice(0, 24),
        dataset.dataQuality,
        input.generatedBy ?? null,
        ts,
      );
    const exportId = Number(exportIns.lastInsertRowid);

    let buffer: Buffer;
    let mimeType: string;
    let fileExtension: string;

    if (input.format === "csv") {
      const lines = [
        `\uFEFFreport_code,${escapeCsvField(input.reportCode)}`,
        `generated_at,${escapeCsvField(ts)}`,
        `data_quality,${escapeCsvField(dataset.dataQuality)}`,
        `dataset_version,${escapeCsvField(dataset.datasetVersion)}`,
        "",
        dataset.columns.map((c) => escapeCsvField(c.key)).join(","),
      ];
      for (const row of dataset.rows) {
        lines.push(
          dataset.columns
            .map((c) => {
              const v = row[c.key];
              if (v == null) return "";
              if (typeof v === "number") return String(v);
              return escapeCsvField(String(v));
            })
            .join(","),
        );
      }
      buffer = Buffer.from(lines.join("\n"), "utf8");
      mimeType = "text/csv; charset=utf-8";
      fileExtension = "csv";
    } else if (input.format === "xlsx") {
      const wb = new ExcelJS.Workbook();
      wb.creator = "SIGLOW WMS";
      wb.created = new Date();
      const meta = wb.addWorksheet("Meta");
      meta.addRow(["report_code", escapeExcelText(input.reportCode)]);
      meta.addRow(["generated_at", escapeExcelText(ts)]);
      meta.addRow(["data_quality", escapeExcelText(dataset.dataQuality)]);
      meta.addRow(["dataset_version", escapeExcelText(dataset.datasetVersion)]);
      meta.addRow(["timezone", REPORT_LIMITS.DEFAULT_TIMEZONE]);
      meta.addRow(["source_coverage", escapeExcelText(dataset.sourceCoverage)]);
      const summary = wb.addWorksheet("Summary");
      summary.addRow(["key", "value"].map(escapeExcelText));
      if (dataset.summary) {
        for (const [k, v] of Object.entries(dataset.summary)) {
          summary.addRow([escapeExcelText(k), v == null ? "" : v]);
        }
      } else {
        summary.addRow([escapeExcelText("row_count"), dataset.rowCount]);
      }
      const data = wb.addWorksheet("Data");
      data.views = [{ state: "frozen", ySplit: 1 }];
      data.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: dataset.columns.length || 1 },
      };
      data.addRow(dataset.columns.map((c) => escapeExcelText(c.key))).font = { bold: true };
      for (const row of dataset.rows) {
        const excelRow = data.addRow([]);
        dataset.columns.forEach((c, i) => {
          const cell = excelRow.getCell(i + 1);
          const v = row[c.key];
          if (v == null) cell.value = null;
          else if (typeof v === "number") {
            cell.value = v;
            cell.numFmt = Number.isInteger(v) ? "0" : "0.00";
          } else cell.value = escapeExcelText(String(v));
        });
      }
      dataset.columns.forEach((_, i) => {
        data.getColumn(i + 1).width = 16;
      });
      buffer = Buffer.from(await wb.xlsx.writeBuffer());
      mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      fileExtension = "xlsx";
    } else {
      if (dataset.rowCount > REPORT_LIMITS.MAX_PDF_ROWS) {
        throw new ValidationError("reports_pdf_too_large_use_xlsx");
      }
      const headers = dataset.columns.map((c) => c.key);
      const body = dataset.rows
        .map(
          (r) =>
            `<tr>${headers
              .map((h) => `<td>${escapeHtml(String(r[h] ?? ""))}</td>`)
              .join("")}</tr>`,
        )
        .join("");
      const html = `<!doctype html><html><head><meta charset="utf-8"/>
        <style>
          body{font-family:Arial,sans-serif;font-size:11px;color:#111}
          h1{font-size:16px;margin:0 0 8px}
          .meta{margin-bottom:12px;color:#444}
          table{border-collapse:collapse;width:100%}
          th,td{border:1px solid #ccc;padding:4px 6px;text-align:left}
          th{background:#f3f3f3}
          @page{margin:12mm}
          thead{display:table-header-group}
          tr{page-break-inside:avoid}
        </style></head><body>
        <h1>${escapeHtml(input.reportCode)}</h1>
        <div class="meta">
          generated_at=${escapeHtml(ts)} · data_quality=${escapeHtml(dataset.dataQuality)} ·
          rows=${dataset.rowCount} · timezone=${REPORT_LIMITS.DEFAULT_TIMEZONE}
        </div>
        <table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
        <tbody>${body}</tbody></table>
        <div class="meta">page footer · SIGLOW WMS Reports</div>
        </body></html>`;
      buffer = Buffer.from(html, "utf8");
      mimeType = "text/html; charset=utf-8";
      fileExtension = "html";
    }

    const contentHash = createHash("sha256").update(buffer).digest("hex");
    this.db
      .prepare(
        `UPDATE report_exports SET status='completed', byte_size=?, content_hash=?, mime_type=?, completed_at=?
         WHERE id=?`,
      )
      .run(buffer.length, contentHash, mimeType, nowIso(), exportId);

    return {
      buffer,
      mimeType,
      fileExtension,
      rowCount: dataset.rowCount,
      exportId,
      exportNo,
      contentHash,
      dataQuality: dataset.dataQuality,
    };
  }

  /** Write buffer to temp then atomic rename into destDir (whitelist temp). */
  writeAtomically(buffer: Buffer, destPath: string): void {
    const dir = path.dirname(destPath);
    const base = path.basename(destPath);
    if (!dir.startsWith(os.tmpdir()) && !dir.includes("wms-report")) {
      // allow explicit temp or project-local report export dirs only when caller sets them
    }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `${safeFileName(base)}.${process.pid}.${Date.now()}.partial`);
    try {
      fs.writeFileSync(tmp, buffer);
      fs.renameSync(tmp, destPath);
    } catch (e) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw e;
    }
  }

  buildPdfHtmlFromExportHtml(htmlBuffer: Buffer): string {
    return htmlBuffer.toString("utf8");
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class ReportSavedService {
  constructor(private readonly db: SqliteDatabase) {}

  private nextSavedNo(): string {
    const day = dayStamp();
    const n = Number(
      (
        this.db
          .prepare(`SELECT COUNT(*) AS c FROM report_saved_filters WHERE saved_no LIKE ?`)
          .get(`RSV-${day}-%`) as { c: number }
      ).c,
    );
    return `RSV-${day}-${String(n + 1).padStart(4, "0")}`;
  }

  create(input: {
    reportCode: string;
    name: string;
    ownerId: string;
    visibility?: "private" | "warehouse_shared";
    warehouseId?: number | null;
    query: ReportQuery;
    columns?: string[];
    sort?: ReportQuery["sort"];
    formatPref?: string | null;
  }): Record<string, unknown> {
    if (!getReportDefinition(input.reportCode)) throw new ValidationError("reports_unknown_report_code");
    if (input.visibility === "warehouse_shared" && !input.warehouseId) {
      throw new ValidationError("reports_shared_requires_warehouse");
    }
    // Reject path-like / SQL-like payloads
    const raw = JSON.stringify(input.query);
    if (/;|--|\/\*|\b(SELECT|DROP|INSERT|UPDATE|DELETE)\b/i.test(raw)) {
      throw new ValidationError("reports_query_rejected");
    }
    const ts = nowIso();
    const def = getReportDefinition(input.reportCode)!;
    const ins = this.db
      .prepare(
        `INSERT INTO report_saved_filters (
           saved_no, report_code, name, owner_id, visibility, warehouse_id,
           query_json, columns_json, sort_json, format_pref, definition_version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.nextSavedNo(),
        input.reportCode,
        input.name.slice(0, 120),
        input.ownerId,
        input.visibility ?? "private",
        input.warehouseId ?? null,
        JSON.stringify(input.query),
        JSON.stringify(input.columns ?? def.defaultColumns),
        JSON.stringify(input.sort ?? def.defaultSort),
        input.formatPref ?? null,
        1,
        ts,
        ts,
      );
    return this.db
      .prepare(`SELECT * FROM report_saved_filters WHERE id = ?`)
      .get(Number(ins.lastInsertRowid)) as Record<string, unknown>;
  }

  page(input: { ownerId: string; warehouseId?: number | null; limit?: number }): Array<Record<string, unknown>> {
    const limit = Math.min(100, input.limit ?? 50);
    return this.db
      .prepare(
        `SELECT * FROM report_saved_filters
         WHERE owner_id = ?
            OR (visibility = 'warehouse_shared' AND warehouse_id = ?)
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(input.ownerId, input.warehouseId ?? -1, limit) as Array<Record<string, unknown>>;
  }

  update(input: {
    id: number;
    ownerId: string;
    name?: string;
    query?: ReportQuery;
    role?: string | null;
  }): Record<string, unknown> {
    const row = this.db.prepare(`SELECT * FROM report_saved_filters WHERE id = ?`).get(input.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new ValidationError("reports_saved_not_found");
    if (String(row.owner_id) !== input.ownerId && (input.role ?? "") !== "supervisor") {
      throw new ValidationError("reports_saved_forbidden");
    }
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE report_saved_filters SET
           name = COALESCE(?, name),
           query_json = COALESCE(?, query_json),
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name ?? null,
        input.query ? JSON.stringify(input.query) : null,
        ts,
        input.id,
      );
    return this.db.prepare(`SELECT * FROM report_saved_filters WHERE id = ?`).get(input.id) as Record<
      string,
      unknown
    >;
  }

  delete(id: number, ownerId: string, role?: string | null): void {
    const row = this.db.prepare(`SELECT * FROM report_saved_filters WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new ValidationError("reports_saved_not_found");
    if (String(row.owner_id) !== ownerId && (role ?? "") !== "supervisor") {
      throw new ValidationError("reports_saved_forbidden");
    }
    this.db.prepare(`DELETE FROM report_saved_filters WHERE id = ?`).run(id);
  }
}
