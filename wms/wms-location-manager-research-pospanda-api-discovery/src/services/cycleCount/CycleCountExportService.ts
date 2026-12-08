import ExcelJS from "exceljs";
import type { SqliteDatabase } from "../../db/connection.js";
import { escapeCsvField } from "../audit/auditCsv.js";
import { CycleCountMetricsService } from "./CycleCountMetricsService.js";

/** Neutralize Excel formula injection for text cells. */
export function escapeExcelText(value: string | null | undefined): string {
  const text = value == null ? "" : String(value);
  if (/^[=+\-@]/.test(text) || text.startsWith("\t") || text.startsWith("\r")) {
    return `'${text}`;
  }
  return text;
}

export interface CycleCountExportMeta {
  warehouseId: number;
  warehouseCode: string;
  warehouseName: string;
  planId: number | null;
  planNo: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  generatedAt: string;
  operatorId: string | null;
  dataQuality: "known" | "partial" | "estimated" | "unknown";
  locale?: "zh-CN" | "it-IT";
}

export interface CycleCountExportResult {
  format: "xlsx" | "csv";
  buffer: Buffer;
  sheetNames?: string[];
  rowCounts: Record<string, number>;
  meta: CycleCountExportMeta;
  mimeType: string;
  fileExtension: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function addMetaRow(
  sheet: ExcelJS.Worksheet,
  key: string,
  value: string | number | null,
): void {
  const row = sheet.addRow([key, value ?? ""]);
  const cell = row.getCell(2);
  if (typeof value === "number") {
    cell.value = value;
  } else if (typeof value === "string" && value.length > 0) {
    cell.value = escapeExcelText(value);
  }
}

function setHeader(sheet: ExcelJS.Worksheet, headers: string[]): void {
  const row = sheet.addRow(headers.map((h) => escapeExcelText(h)));
  row.font = { bold: true };
}

function addDataRow(
  sheet: ExcelJS.Worksheet,
  cells: Array<string | number | null | Date>,
): void {
  const row = sheet.addRow([]);
  cells.forEach((v, i) => {
    const cell = row.getCell(i + 1);
    if (v === null || v === undefined) {
      cell.value = null;
    } else if (typeof v === "number") {
      cell.value = v;
      cell.numFmt = Number.isInteger(v) ? "0" : "0.00";
    } else if (v instanceof Date) {
      cell.value = v;
      cell.numFmt = "yyyy-mm-dd hh:mm:ss";
    } else {
      // Keep ISO date-like strings as text (explicit ISO), escape formula chars
      cell.value = escapeExcelText(v);
    }
  });
}

export class CycleCountExportService {
  private readonly metrics: CycleCountMetricsService;

  constructor(private readonly db: SqliteDatabase) {
    this.metrics = new CycleCountMetricsService(db);
  }

  resolveMeta(input: {
    warehouseId: number;
    planId?: number | null;
    operatorId?: string | null;
    locale?: "zh-CN" | "it-IT";
  }): CycleCountExportMeta {
    const wh = this.db
      .prepare(`SELECT code, name FROM warehouses WHERE id = ?`)
      .get(input.warehouseId) as { code: string; name: string } | undefined;
    let planNo: string | null = null;
    let periodStart: string | null = null;
    let periodEnd: string | null = null;
    if (input.planId != null) {
      const plan = this.db
        .prepare(
          `SELECT plan_no, period_start, period_end FROM cycle_count_plans WHERE id = ?`,
        )
        .get(input.planId) as
        | { plan_no: string; period_start: string; period_end: string }
        | undefined;
      if (plan) {
        planNo = plan.plan_no;
        periodStart = plan.period_start;
        periodEnd = plan.period_end;
      }
    }
    return {
      warehouseId: input.warehouseId,
      warehouseCode: wh?.code ?? "",
      warehouseName: wh?.name ?? "",
      planId: input.planId ?? null,
      planNo,
      periodStart,
      periodEnd,
      generatedAt: nowIso(),
      operatorId: input.operatorId ?? null,
      dataQuality: "known",
      locale: input.locale ?? "zh-CN",
    };
  }

  async buildXlsx(input: {
    warehouseId: number;
    planId?: number | null;
    operatorId?: string | null;
    locale?: "zh-CN" | "it-IT";
  }): Promise<CycleCountExportResult> {
    const meta = this.resolveMeta(input);
    const wb = new ExcelJS.Workbook();
    wb.creator = "SIGLOW WMS";
    wb.created = new Date(meta.generatedAt);
    wb.modified = new Date(meta.generatedAt);

    const rowCounts: Record<string, number> = {};

    // meta
    {
      const sheet = wb.addWorksheet("meta");
      setHeader(sheet, ["key", "value"]);
      addMetaRow(sheet, "warehouse_id", meta.warehouseId);
      addMetaRow(sheet, "warehouse_code", meta.warehouseCode);
      addMetaRow(sheet, "warehouse_name", meta.warehouseName);
      addMetaRow(sheet, "plan_id", meta.planId);
      addMetaRow(sheet, "plan_no", meta.planNo);
      addMetaRow(sheet, "period_start", meta.periodStart);
      addMetaRow(sheet, "period_end", meta.periodEnd);
      addMetaRow(sheet, "generated_at", meta.generatedAt);
      addMetaRow(sheet, "operator_id", meta.operatorId);
      addMetaRow(sheet, "data_quality", meta.dataQuality);
      addMetaRow(sheet, "locale", meta.locale ?? "zh-CN");
      rowCounts.meta = 11;
    }

    // plans
    {
      const sheet = wb.addWorksheet("plans");
      setHeader(sheet, [
        "warehouse_id",
        "plan_no",
        "status",
        "planned_item_count",
        "planned_location_count",
        "risk_threshold",
        "period_start",
        "period_end",
        "created_at",
        "published_at",
        "data_quality",
      ]);
      const rows = this.db
        .prepare(
          meta.planId != null
            ? `SELECT * FROM cycle_count_plans WHERE warehouse_id = ? AND id = ? ORDER BY id`
            : `SELECT * FROM cycle_count_plans WHERE warehouse_id = ? ORDER BY id`,
        )
        .all(
          ...(meta.planId != null
            ? [meta.warehouseId, meta.planId]
            : [meta.warehouseId]),
        ) as Array<Record<string, unknown>>;
      for (const r of rows) {
        addDataRow(sheet, [
          meta.warehouseId,
          String(r.plan_no),
          String(r.status),
          Number(r.planned_item_count),
          Number(r.planned_location_count),
          Number(r.risk_threshold),
          String(r.period_start),
          String(r.period_end),
          String(r.created_at),
          r.published_at == null ? null : String(r.published_at),
          meta.dataQuality,
        ]);
      }
      rowCounts.plans = rows.length;
    }

    // tasks
    {
      const sheet = wb.addWorksheet("tasks");
      setHeader(sheet, [
        "warehouse_id",
        "plan_no",
        "task_no",
        "count_type",
        "is_blind",
        "status",
        "item_count",
        "location_count",
        "due_at",
        "started_at",
        "completed_at",
        "data_quality",
      ]);
      const rows = this.db
        .prepare(
          `SELECT t.*, p.plan_no
           FROM cycle_count_tasks t
           JOIN cycle_count_plans p ON p.id = t.plan_id
           WHERE t.warehouse_id = ?
             ${meta.planId != null ? "AND t.plan_id = ?" : ""}
           ORDER BY t.id`,
        )
        .all(
          ...(meta.planId != null
            ? [meta.warehouseId, meta.planId]
            : [meta.warehouseId]),
        ) as Array<Record<string, unknown>>;
      for (const r of rows) {
        addDataRow(sheet, [
          meta.warehouseId,
          String(r.plan_no),
          String(r.task_no),
          String(r.count_type),
          Number(r.is_blind),
          String(r.status),
          Number(r.item_count),
          Number(r.location_count),
          r.due_at == null ? null : String(r.due_at),
          r.started_at == null ? null : String(r.started_at),
          r.completed_at == null ? null : String(r.completed_at),
          meta.dataQuality,
        ]);
      }
      rowCounts.tasks = rows.length;
    }

    // first_count / recount / variance from task items
    {
      const sheetFirst = wb.addWorksheet("first_count");
      const sheetRecount = wb.addWorksheet("recount");
      const sheetVar = wb.addWorksheet("variance");
      const headers = [
        "warehouse_id",
        "plan_no",
        "task_no",
        "product_reference",
        "location_code",
        "batch_no",
        "snapshot_quantity",
        "first_counted_quantity",
        "recount_quantity",
        "difference_quantity",
        "status",
        "first_counted_by",
        "recount_by",
        "data_quality",
      ];
      setHeader(sheetFirst, headers);
      setHeader(sheetRecount, headers);
      setHeader(sheetVar, headers);

      const rows = this.db
        .prepare(
          `SELECT
             ti.*,
             t.task_no,
             p.plan_no,
             pr.reference AS product_reference,
             l.location_code,
             si.snapshot_quantity
           FROM cycle_count_task_items ti
           JOIN cycle_count_tasks t ON t.id = ti.task_id
           JOIN cycle_count_plans p ON p.id = t.plan_id
           JOIN products pr ON pr.id = ti.product_id
           JOIN locations l ON l.id = ti.location_id
           LEFT JOIN stocktake_items si ON si.id = ti.stocktake_item_id
           WHERE t.warehouse_id = ?
             ${meta.planId != null ? "AND t.plan_id = ?" : ""}
           ORDER BY ti.id`,
        )
        .all(
          ...(meta.planId != null
            ? [meta.warehouseId, meta.planId]
            : [meta.warehouseId]),
        ) as Array<Record<string, unknown>>;

      let firstN = 0;
      let recountN = 0;
      let varN = 0;
      for (const r of rows) {
        const cells: Array<string | number | null> = [
          meta.warehouseId,
          String(r.plan_no),
          String(r.task_no),
          String(r.product_reference),
          String(r.location_code),
          r.batch_no == null ? null : String(r.batch_no),
          r.snapshot_quantity == null ? null : Number(r.snapshot_quantity),
          r.first_counted_quantity == null
            ? null
            : Number(r.first_counted_quantity),
          r.recount_quantity == null ? null : Number(r.recount_quantity),
          r.difference_quantity == null ? null : Number(r.difference_quantity),
          String(r.status),
          r.first_counted_by == null ? null : String(r.first_counted_by),
          r.recount_by == null ? null : String(r.recount_by),
          meta.dataQuality,
        ];
        if (r.first_counted_quantity != null) {
          addDataRow(sheetFirst, cells);
          firstN += 1;
        }
        if (r.recount_quantity != null) {
          addDataRow(sheetRecount, cells);
          recountN += 1;
        }
        if (
          r.difference_quantity != null &&
          Number(r.difference_quantity) !== 0
        ) {
          addDataRow(sheetVar, cells);
          varN += 1;
        }
      }
      rowCounts.first_count = firstN;
      rowCounts.recount = recountN;
      rowCounts.variance = varN;
    }

    // approvals
    {
      const sheet = wb.addWorksheet("approvals");
      setHeader(sheet, [
        "warehouse_id",
        "plan_no",
        "task_no",
        "action",
        "approved_quantity",
        "approver_id",
        "reason",
        "created_at",
        "data_quality",
      ]);
      const rows = this.db
        .prepare(
          `SELECT
             a.*,
             t.task_no,
             p.plan_no
           FROM cycle_count_approvals a
           JOIN cycle_count_task_items ti ON ti.id = a.task_item_id
           JOIN cycle_count_tasks t ON t.id = ti.task_id
           JOIN cycle_count_plans p ON p.id = t.plan_id
           WHERE t.warehouse_id = ?
             ${meta.planId != null ? "AND t.plan_id = ?" : ""}
           ORDER BY a.id`,
        )
        .all(
          ...(meta.planId != null
            ? [meta.warehouseId, meta.planId]
            : [meta.warehouseId]),
        ) as Array<Record<string, unknown>>;
      for (const r of rows) {
        addDataRow(sheet, [
          meta.warehouseId,
          String(r.plan_no),
          String(r.task_no),
          String(r.action),
          r.approved_quantity == null ? null : Number(r.approved_quantity),
          String(r.approver_id),
          r.reason == null ? null : String(r.reason),
          String(r.created_at),
          meta.dataQuality,
        ]);
      }
      rowCounts.approvals = rows.length;
    }

    // adjustments (inventory transactions from cycle stocktake)
    {
      const sheet = wb.addWorksheet("adjustments");
      setHeader(sheet, [
        "warehouse_id",
        "plan_no",
        "task_no",
        "product_id",
        "location_id",
        "quantity_before",
        "quantity_after",
        "source_ref",
        "operator_id",
        "created_at",
        "data_quality",
      ]);
      const rows = this.db
        .prepare(
          `SELECT
             it.product_id,
             it.location_id,
             it.quantity_before,
             it.quantity_after,
             it.source_ref,
             it.operator_id,
             it.created_at,
             t.task_no,
             p.plan_no
           FROM inventory_transactions it
           JOIN stocktake_orders so
             ON so.id = it.source_id AND it.source_type = 'stocktake_order'
           JOIN cycle_count_tasks t ON t.stocktake_order_id = so.id
           JOIN cycle_count_plans p ON p.id = t.plan_id
           WHERE t.warehouse_id = ?
             AND it.transaction_type = 'stocktake_adjustment'
             ${meta.planId != null ? "AND t.plan_id = ?" : ""}
           ORDER BY it.id`,
        )
        .all(
          ...(meta.planId != null
            ? [meta.warehouseId, meta.planId]
            : [meta.warehouseId]),
        ) as Array<Record<string, unknown>>;
      for (const r of rows) {
        addDataRow(sheet, [
          meta.warehouseId,
          String(r.plan_no),
          String(r.task_no),
          Number(r.product_id),
          Number(r.location_id),
          r.quantity_before == null ? null : Number(r.quantity_before),
          r.quantity_after == null ? null : Number(r.quantity_after),
          String(r.source_ref ?? ""),
          r.operator_id == null ? null : String(r.operator_id),
          String(r.created_at),
          meta.dataQuality,
        ]);
      }
      rowCounts.adjustments = rows.length;
    }

    // accuracy metrics
    {
      const sheet = wb.addWorksheet("accuracy");
      setHeader(sheet, [
        "warehouse_id",
        "plan_id",
        "metric",
        "value",
        "data_quality",
        "computed_at",
      ]);
      const m = this.metrics.compute({
        warehouseId: meta.warehouseId,
        planId: meta.planId,
      });
      const pairs: Array<[string, number | null]> = [
        ["item_accuracy_rate", m.item_accuracy_rate],
        ["quantity_accuracy_rate", m.quantity_accuracy_rate],
        ["location_accuracy_rate", m.location_accuracy_rate],
        ["first_count_accuracy", m.first_count_accuracy],
        ["recount_rate", m.recount_rate],
        ["adjustment_rate", m.adjustment_rate],
        ["conflict_rate", m.conflict_rate],
        ["completed_item_count", m.completed_item_count],
        ["variance_item_count", m.variance_item_count],
        ["gain_quantity", m.gain_quantity],
        ["loss_quantity", m.loss_quantity],
      ];
      const ts = nowIso();
      for (const [k, v] of pairs) {
        addDataRow(sheet, [
          meta.warehouseId,
          meta.planId,
          k,
          v,
          meta.dataQuality,
          ts,
        ]);
      }
      rowCounts.accuracy = pairs.length;
    }

    // exceptions
    {
      const sheet = wb.addWorksheet("exceptions");
      setHeader(sheet, [
        "warehouse_id",
        "code",
        "severity",
        "task_id",
        "task_item_id",
        "message",
        "audit_anomaly",
        "created_at",
        "data_quality",
      ]);
      const rows = this.db
        .prepare(
          `SELECT e.*
           FROM cycle_count_exceptions e
           LEFT JOIN cycle_count_tasks t ON t.id = e.task_id
           WHERE (t.warehouse_id = ? OR e.task_id IS NULL)
             ${meta.planId != null ? "AND (e.plan_id = ? OR t.plan_id = ?)" : ""}
           ORDER BY e.id`,
        )
        .all(
          ...(meta.planId != null
            ? [meta.warehouseId, meta.planId, meta.planId]
            : [meta.warehouseId]),
        ) as Array<Record<string, unknown>>;
      for (const r of rows) {
        addDataRow(sheet, [
          meta.warehouseId,
          String(r.code),
          String(r.severity),
          r.task_id == null ? null : Number(r.task_id),
          r.task_item_id == null ? null : Number(r.task_item_id),
          r.message == null ? null : String(r.message),
          Number(r.audit_anomaly),
          String(r.created_at),
          meta.dataQuality,
        ]);
      }
      rowCounts.exceptions = rows.length;
    }

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    return {
      format: "xlsx",
      buffer: buf,
      sheetNames: wb.worksheets.map((s) => s.name),
      rowCounts,
      meta,
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      fileExtension: "xlsx",
    };
  }

  buildCsv(input: {
    warehouseId: number;
    planId?: number | null;
    operatorId?: string | null;
  }): CycleCountExportResult {
    const meta = this.resolveMeta(input);
    const plans = this.db
      .prepare(
        `SELECT * FROM cycle_count_plans WHERE warehouse_id = ?
         ${meta.planId != null ? "AND id = ?" : ""}
         ORDER BY id`,
      )
      .all(
        ...(meta.planId != null
          ? [meta.warehouseId, meta.planId]
          : [meta.warehouseId]),
      ) as Array<Record<string, unknown>>;

    const header = [
      "warehouse_id",
      "warehouse_code",
      "plan_no",
      "status",
      "planned_item_count",
      "created_at",
      "published_at",
      "operator_id",
      "generated_at",
      "data_quality",
    ];
    const lines = [
      header.map(escapeCsvField).join(","),
      ...plans.map((p) =>
        [
          meta.warehouseId,
          meta.warehouseCode,
          p.plan_no,
          p.status,
          p.planned_item_count,
          p.created_at,
          p.published_at ?? "",
          meta.operatorId ?? "",
          meta.generatedAt,
          meta.dataQuality,
        ]
          .map((v) => escapeCsvField(v as string | number | null))
          .join(","),
      ),
    ];
    const text = `\uFEFF${lines.join("\n")}`;
    return {
      format: "csv",
      buffer: Buffer.from(text, "utf8"),
      rowCounts: { plans: plans.length },
      meta,
      mimeType: "text/csv; charset=utf-8",
      fileExtension: "csv",
    };
  }
}
