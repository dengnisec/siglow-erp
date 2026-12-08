import ExcelJS from "exceljs";
import type { SqliteDatabase } from "../../db/index.js";
import { escapeCsvField } from "../audit/auditCsv.js";
import { escapeExcelText } from "../cycleCount/CycleCountExportService.js";
import { enrichOperationsAlertRow } from "./operationsAlertEnrichment.js";
import { OperationsMetricsService } from "./OperationsMetricsService.js";

function nowIso(): string {
  return new Date().toISOString();
}

export class OperationsExportService {
  private readonly metrics: OperationsMetricsService;

  constructor(private readonly db: SqliteDatabase) {
    this.metrics = new OperationsMetricsService(db);
  }

  async export(input: {
    warehouseId: number;
    format: "csv" | "xlsx";
    kind: "dashboard" | "alerts" | "trends" | "recommendations" | "events";
  }): Promise<{ buffer: Buffer; mimeType: string; fileExtension: string; rowCount: number }> {
    const generatedAt = nowIso();
    if (input.format === "csv") {
      const { csv, rowCount } = this.buildCsv(input.warehouseId, input.kind, generatedAt);
      return {
        buffer: Buffer.from(`\uFEFF${csv}`, "utf8"),
        mimeType: "text/csv; charset=utf-8",
        fileExtension: "csv",
        rowCount,
      };
    }
    const wb = new ExcelJS.Workbook();
    wb.creator = "SIGLOW WMS";
    wb.created = new Date();
    const meta = wb.addWorksheet("Meta");
    meta.addRow(["warehouse_id", input.warehouseId]);
    meta.addRow(["generated_at", escapeExcelText(generatedAt)]);
    meta.addRow(["kind", input.kind]);
    meta.addRow(["data_quality", "partial"]);
    meta.addRow(["timezone", "Europe/Rome"]);

    let rowCount = 0;
    if (input.kind === "dashboard") {
      const dash = this.metrics.dashboard(input.warehouseId);
      const sheet = wb.addWorksheet("KPI");
      sheet.addRow(["key", "value"].map(escapeExcelText));
      for (const [k, v] of Object.entries(dash.cards as Record<string, unknown>)) {
        sheet.addRow([escapeExcelText(k), v == null ? "" : v]);
        rowCount += 1;
      }
    } else if (input.kind === "alerts") {
      const alerts = this.db
        .prepare(
          `SELECT * FROM operations_alerts
           WHERE warehouse_id = ?
           ORDER BY last_seen_at DESC, id DESC
           LIMIT 150000`,
        )
        .all(input.warehouseId) as Array<Record<string, unknown>>;
      const sheet = wb.addWorksheet("Alerts");
      sheet.addRow(
        [
          "alert_no",
          "severity",
          "status",
          "rule",
          "product_reference",
          "remaining_stock",
          "suggested_replenish_qty",
          "first_seen",
          "last_seen",
          "occurrences",
          "owner",
        ].map(escapeExcelText),
      );
      for (const raw of alerts) {
        const a = enrichOperationsAlertRow(this.db, raw);
        sheet.addRow([
          escapeExcelText(String(a.alert_no)),
          escapeExcelText(String(a.severity)),
          escapeExcelText(String(a.status)),
          escapeExcelText(String(a.rule_code)),
          escapeExcelText(a.product_reference == null ? "" : String(a.product_reference)),
          a.remaining_stock == null ? "" : Number(a.remaining_stock),
          a.suggested_replenish_qty == null ? "" : Number(a.suggested_replenish_qty),
          escapeExcelText(String(a.first_seen_at)),
          escapeExcelText(String(a.last_seen_at)),
          Number(a.occurrence_count),
          escapeExcelText(a.owner_id == null ? "" : String(a.owner_id)),
        ]);
        rowCount += 1;
      }
    } else if (input.kind === "trends") {
      const trends = this.metrics.trends({ warehouseId: input.warehouseId });
      const sheet = wb.addWorksheet("Trends");
      sheet.addRow(["metric", "t", "v"].map(escapeExcelText));
      if (trends.hasData) {
        const series = trends.series as Record<string, Array<{ t: string; v: number | null }>>;
        for (const [name, points] of Object.entries(series)) {
          for (const p of points) {
            sheet.addRow([escapeExcelText(name), escapeExcelText(p.t), p.v]);
            rowCount += 1;
          }
        }
      } else {
        sheet.addRow([escapeExcelText("No Data"), "", ""]);
      }
    } else if (input.kind === "recommendations") {
      const rows = this.db
        .prepare(
          `SELECT * FROM operations_recommendations WHERE warehouse_id = ?
           ORDER BY generated_at DESC LIMIT 10000`,
        )
        .all(input.warehouseId) as Array<Record<string, unknown>>;
      const sheet = wb.addWorksheet("Recommendations");
      sheet.addRow(
        ["code", "alert_id", "action", "module", "navigation", "generated_at"].map(escapeExcelText),
      );
      for (const r of rows) {
        sheet.addRow([
          escapeExcelText(String(r.recommendation_code)),
          Number(r.alert_id),
          escapeExcelText(String(r.suggested_action)),
          escapeExcelText(String(r.target_module)),
          escapeExcelText(String(r.target_navigation)),
          escapeExcelText(String(r.generated_at)),
        ]);
        rowCount += 1;
      }
    } else {
      const rows = this.db
        .prepare(
          `SELECT e.* FROM operations_alert_events e
           JOIN operations_alerts a ON a.id = e.alert_id
           WHERE a.warehouse_id = ?
           ORDER BY e.created_at DESC LIMIT 10000`,
        )
        .all(input.warehouseId) as Array<Record<string, unknown>>;
      const sheet = wb.addWorksheet("Events");
      sheet.addRow(
        ["alert_id", "event_type", "from", "to", "actor", "created_at"].map(escapeExcelText),
      );
      for (const e of rows) {
        sheet.addRow([
          Number(e.alert_id),
          escapeExcelText(String(e.event_type)),
          escapeExcelText(e.from_status == null ? "" : String(e.from_status)),
          escapeExcelText(e.to_status == null ? "" : String(e.to_status)),
          escapeExcelText(e.actor_id == null ? "" : String(e.actor_id)),
          escapeExcelText(String(e.created_at)),
        ]);
        rowCount += 1;
      }
    }

    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    return {
      buffer,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      fileExtension: "xlsx",
      rowCount,
    };
  }

  private buildCsv(
    warehouseId: number,
    kind: string,
    generatedAt: string,
  ): { csv: string; rowCount: number } {
    const lines = [
      ["warehouse_id", String(warehouseId)].map(escapeCsvField).join(","),
      ["generated_at", generatedAt].map(escapeCsvField).join(","),
      ["kind", kind].map(escapeCsvField).join(","),
      ["data_quality", "partial"].map(escapeCsvField).join(","),
      "",
    ];
    let rowCount = 0;
    if (kind === "alerts") {
      lines.push(
        [
          "alert_no",
          "severity",
          "status",
          "rule",
          "product_reference",
          "remaining_stock",
          "suggested_replenish_qty",
          "occurrences",
        ]
          .map(escapeCsvField)
          .join(","),
      );
      const alerts = this.db
        .prepare(
          `SELECT * FROM operations_alerts
           WHERE warehouse_id = ?
           ORDER BY last_seen_at DESC, id DESC
           LIMIT 150000`,
        )
        .all(warehouseId) as Array<Record<string, unknown>>;
      for (const raw of alerts) {
        const a = enrichOperationsAlertRow(this.db, raw);
        lines.push(
          [
            escapeCsvField(String(a.alert_no ?? "")),
            escapeCsvField(String(a.severity ?? "")),
            escapeCsvField(String(a.status ?? "")),
            escapeCsvField(String(a.rule_code ?? "")),
            escapeCsvField(a.product_reference == null ? "" : String(a.product_reference)),
            escapeCsvField(a.remaining_stock == null ? "" : String(a.remaining_stock)),
            escapeCsvField(
              a.suggested_replenish_qty == null ? "" : String(a.suggested_replenish_qty),
            ),
            escapeCsvField(String(a.occurrence_count ?? "")),
          ].join(","),
        );
        rowCount += 1;
      }
    } else {
      const dash = this.metrics.dashboard(warehouseId);
      lines.push(["key", "value"].map(escapeCsvField).join(","));
      for (const [k, v] of Object.entries(dash.cards as Record<string, unknown>)) {
        lines.push(
          [escapeCsvField(k), escapeCsvField(v == null ? "" : String(v))].join(","),
        );
        rowCount += 1;
      }
    }
    return { csv: lines.join("\n"), rowCount };
  }
}
