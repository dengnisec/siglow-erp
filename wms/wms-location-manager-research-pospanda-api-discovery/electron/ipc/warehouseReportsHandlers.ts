/**
 * Stage 21.0 Warehouse Reports IPC.
 * Renderer must not submit SQL, trusted metrics, file paths, permissions, or data quality.
 */
import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  WarehouseReportsService,
  assertReportPermission,
  type ReportQuery,
} from "../../src/services/warehouseReports/index.js";
import { exportHtmlToPdfFile, printHtmlDocument } from "../printing/labelPrintIo.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { filterCsv, filterExcel, nativeT } from "../nativeUiText.js";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid payload");
  }
  return value as Record<string, unknown>;
}

function roleOf(raw: Record<string, unknown>): string | null {
  return typeof raw.role === "string" ? raw.role : null;
}

function str(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ValidationError(`${name} required`);
  return value.trim();
}

function parseQuery(raw: unknown): ReportQuery {
  const q = object(raw ?? {});
  const warehouseIds = Array.isArray(q.warehouseIds)
    ? q.warehouseIds.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  // Strip renderer-trusted fields
  const {
    sql: _sql,
    filePath: _fp,
    dataQuality: _dq,
    rowCount: _rc,
    datasetVersion: _dv,
    permissionResult: _pr,
    ...rest
  } = q;
  void _sql;
  void _fp;
  void _dq;
  void _rc;
  void _dv;
  void _pr;
  return { ...rest, warehouseIds } as ReportQuery;
}

function svc(): WarehouseReportsService {
  return new WarehouseReportsService(getAppDatabase());
}

async function saveExport(opts: {
  buffer: Buffer;
  defaultName: string;
  filters: Array<{ name: string; extensions: string[] }>;
}): Promise<{ cancelled: true } | { cancelled: false; path: string }> {
  const save = await dialog.showSaveDialog({
    title: nativeT("electron.dialog.exportReport"),
    defaultPath: opts.defaultName,
    filters: opts.filters,
  });
  if (save.canceled || !save.filePath) return { cancelled: true };
  const target = save.filePath;
  const tmp = `${target}.${process.pid}.${Date.now()}.partial`;
  try {
    fs.writeFileSync(tmp, opts.buffer);
    fs.renameSync(tmp, target);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw e;
  }
  return { cancelled: false, path: target };
}

export function registerWarehouseReportsIpcHandlers(): void {
  const channels = [
    IpcChannels.REPORTS_DEFINITIONS,
    IpcChannels.REPORTS_DEFINITION_DETAIL,
    IpcChannels.REPORTS_PREVIEW,
    IpcChannels.REPORTS_RUN_CREATE,
    IpcChannels.REPORTS_RUN_DETAIL,
    IpcChannels.REPORTS_RUNS_PAGE,
    IpcChannels.REPORTS_RUN_CANCEL,
    IpcChannels.REPORTS_RUN_RESUME,
    IpcChannels.REPORTS_SAVED_PAGE,
    IpcChannels.REPORTS_SAVED_CREATE,
    IpcChannels.REPORTS_SAVED_UPDATE,
    IpcChannels.REPORTS_SAVED_DELETE,
    IpcChannels.REPORTS_EXPORT_CSV,
    IpcChannels.REPORTS_EXPORT_XLSX,
    IpcChannels.REPORTS_EXPORT_PDF,
    IpcChannels.REPORTS_PRINT,
    IpcChannels.REPORTS_EVENTS_PAGE,
  ];
  for (const ch of channels) ipcMain.removeHandler(ch);

  ipcMain.handle(IpcChannels.REPORTS_DEFINITIONS, (_e, raw) => {
    try {
      const input = object(raw ?? {});
      assertReportPermission("reports.view", { role: roleOf(input) });
      return ipcSuccess(svc().definitions.list());
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_DEFINITION_DETAIL, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.view", { role: roleOf(input) });
      return ipcSuccess(svc().definitions.detail(str(input.reportCode, "reportCode")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_PREVIEW, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.preview", { role: roleOf(input) });
      return ipcSuccess(
        svc().runs.preview({
          reportCode: str(input.reportCode, "reportCode"),
          query: parseQuery(input.query),
          generatedBy: typeof input.generatedBy === "string" ? input.generatedBy : null,
          role: roleOf(input),
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_RUN_CREATE, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.preview", { role: roleOf(input) });
      return ipcSuccess(
        svc().runs.createRun({
          reportCode: str(input.reportCode, "reportCode"),
          query: parseQuery(input.query),
          mode: input.mode === "snapshot" ? "snapshot" : "export",
          generatedBy: typeof input.generatedBy === "string" ? input.generatedBy : null,
          clientEventId: typeof input.clientEventId === "string" ? input.clientEventId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_RUN_DETAIL, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.view", { role: roleOf(input) });
      return ipcSuccess(svc().runs.getRun(Number(input.runId)));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_RUNS_PAGE, (_e, raw) => {
    try {
      const input = object(raw ?? {});
      assertReportPermission("reports.view", { role: roleOf(input) });
      return ipcSuccess(svc().runs.listRuns(Number(input.limit ?? 50)));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_RUN_CANCEL, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.supervise", { role: roleOf(input) });
      return ipcSuccess(
        svc().runs.cancel(Number(input.runId), typeof input.actorId === "string" ? input.actorId : null),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_RUN_RESUME, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.supervise", { role: roleOf(input) });
      return ipcSuccess(svc().runs.resume(Number(input.runId), roleOf(input)));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_SAVED_PAGE, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().saved.page({
          ownerId: str(input.ownerId, "ownerId"),
          warehouseId: input.warehouseId == null ? null : Number(input.warehouseId),
          limit: Number(input.limit ?? 50),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_SAVED_CREATE, (_e, raw) => {
    try {
      const input = object(raw);
      const visibility = input.visibility === "warehouse_shared" ? "warehouse_shared" : "private";
      assertReportPermission(
        visibility === "warehouse_shared" ? "reports.save-shared" : "reports.save-private",
        { role: roleOf(input) },
      );
      return ipcSuccess(
        svc().saved.create({
          reportCode: str(input.reportCode, "reportCode"),
          name: str(input.name, "name"),
          ownerId: str(input.ownerId, "ownerId"),
          visibility,
          warehouseId: input.warehouseId == null ? null : Number(input.warehouseId),
          query: parseQuery(input.query),
          ...(Array.isArray(input.columns) ? { columns: input.columns as string[] } : {}),
          ...(typeof input.formatPref === "string" ? { formatPref: input.formatPref } : {}),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_SAVED_UPDATE, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.save-private", { role: roleOf(input) });
      return ipcSuccess(
        svc().saved.update({
          id: Number(input.id),
          ownerId: str(input.ownerId, "ownerId"),
          ...(typeof input.name === "string" ? { name: input.name } : {}),
          ...(input.query ? { query: parseQuery(input.query) } : {}),
          role: roleOf(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_SAVED_DELETE, (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.save-private", { role: roleOf(input) });
      svc().saved.delete(Number(input.id), str(input.ownerId, "ownerId"), roleOf(input));
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_EXPORT_CSV, async (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.export-csv", { role: roleOf(input) });
      const result = await svc().exporter.exportBuffer({
        reportCode: str(input.reportCode, "reportCode"),
        query: parseQuery(input.query),
        format: "csv",
        generatedBy: typeof input.generatedBy === "string" ? input.generatedBy : null,
        role: roleOf(input),
      });
      const saved = await saveExport({
        buffer: result.buffer,
        defaultName: `${result.exportNo}.csv`,
        filters: [filterCsv()],
      });
      if (saved.cancelled) return ipcSuccess({ cancelled: true, exportId: result.exportId });
      return ipcSuccess({
        cancelled: false,
        exportId: result.exportId,
        exportNo: result.exportNo,
        rowCount: result.rowCount,
        bytes: result.buffer.length,
        contentHash: result.contentHash,
      });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_EXPORT_XLSX, async (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.export-xlsx", { role: roleOf(input) });
      const result = await svc().exporter.exportBuffer({
        reportCode: str(input.reportCode, "reportCode"),
        query: parseQuery(input.query),
        format: "xlsx",
        generatedBy: typeof input.generatedBy === "string" ? input.generatedBy : null,
        role: roleOf(input),
      });
      const saved = await saveExport({
        buffer: result.buffer,
        defaultName: `${result.exportNo}.xlsx`,
        filters: [filterExcel()],
      });
      if (saved.cancelled) return ipcSuccess({ cancelled: true, exportId: result.exportId });
      return ipcSuccess({
        cancelled: false,
        exportId: result.exportId,
        exportNo: result.exportNo,
        rowCount: result.rowCount,
        bytes: result.buffer.length,
        contentHash: result.contentHash,
      });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_EXPORT_PDF, async (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.export-pdf", { role: roleOf(input) });
      const result = await svc().exporter.exportBuffer({
        reportCode: str(input.reportCode, "reportCode"),
        query: parseQuery(input.query),
        format: "pdf",
        generatedBy: typeof input.generatedBy === "string" ? input.generatedBy : null,
        role: roleOf(input),
      });
      const html = result.buffer.toString("utf8");
      const landscape = input.orientation === "landscape";
      const pdf = await exportHtmlToPdfFile({
        html,
        pageWidthMm: landscape ? 297 : 210,
        pageHeightMm: landscape ? 210 : 297,
        defaultFileName: `${result.exportNo}.pdf`,
        dialogTitle: nativeT("electron.dialog.exportReport"),
      });
      if (pdf.cancelled) return ipcSuccess({ cancelled: true, exportId: result.exportId });
      return ipcSuccess({
        cancelled: false,
        exportId: result.exportId,
        exportNo: result.exportNo,
        rowCount: result.rowCount,
        bytesWritten: pdf.bytesWritten,
      });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_PRINT, async (_e, raw) => {
    try {
      const input = object(raw);
      assertReportPermission("reports.print", { role: roleOf(input) });
      const result = await svc().exporter.exportBuffer({
        reportCode: str(input.reportCode, "reportCode"),
        query: parseQuery(input.query),
        format: "pdf",
        role: roleOf(input),
      });
      await printHtmlDocument({
        html: result.buffer.toString("utf8"),
        pageWidthMm: 210,
        pageHeightMm: 297,
      });
      return ipcSuccess({ printed: true, rowCount: result.rowCount });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REPORTS_EVENTS_PAGE, (_e, raw) => {
    try {
      const input = object(raw ?? {});
      assertReportPermission("reports.view", { role: roleOf(input) });
      const db = getAppDatabase();
      const rows = db
        .prepare(`SELECT * FROM report_events ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(Math.min(200, Number(input.limit ?? 50)));
      return ipcSuccess(rows);
    } catch (err) {
      return ipcFailure(err);
    }
  });
}
