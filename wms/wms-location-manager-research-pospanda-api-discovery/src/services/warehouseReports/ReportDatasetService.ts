import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { OperationsMetricsService } from "../operationsDashboard/OperationsMetricsService.js";
import { resolveDateRange } from "./reportDateRange.js";
import { REPORT_LIMITS } from "./reportPermissions.js";
import { getReportDefinition } from "./reportRegistry.js";
import type {
  DataQuality,
  DatasetResult,
  ReportColumn,
  ReportQuery,
} from "./reportTypes.js";

function col(
  key: string,
  type: ReportColumn["type"] = "string",
  sensitive?: ReportColumn["sensitive"],
): ReportColumn {
  return sensitive
    ? { key, labelKey: `reports.col.${key}`, type, sensitive }
    : { key, labelKey: `reports.col.${key}`, type };
}

export class ReportDatasetService {
  private readonly metrics: OperationsMetricsService;

  constructor(private readonly db: SqliteDatabase) {
    this.metrics = new OperationsMetricsService(db);
  }

  private tableExists(name: string): boolean {
    return Boolean(
      this.db.prepare(`SELECT 1 AS o FROM sqlite_master WHERE type='table' AND name = ?`).get(name),
    );
  }

  private requireWh(query: ReportQuery): number[] {
    const ids = (query.warehouseIds ?? []).filter((n) => Number.isFinite(n) && n > 0);
    if (ids.length === 0) throw new ValidationError("reports_warehouse_required");
    return ids;
  }

  private limitOf(opts?: { limit?: number; forExport?: boolean }): number {
    if (opts?.limit != null) return Math.max(1, opts.limit);
    return opts?.forExport ? REPORT_LIMITS.MAX_XLSX_ROWS : REPORT_LIMITS.MAX_PREVIEW_ROWS;
  }

  private baseResult(
    columns: ReportColumn[],
    rows: Array<Record<string, unknown>>,
    extra: Partial<DatasetResult> & { datasetVersion: string },
  ): DatasetResult {
    return {
      columns,
      rows,
      nextCursor: null,
      rowCount: rows.length,
      estimatedTotal: rows.length,
      dataQuality: "ok",
      sourceCoverage: "formal_tables",
      estimatedFields: [],
      unknownFields: ["category", "brand", "supplier"],
      warnings: [],
      ...extra,
    };
  }

  build(
    reportCode: string,
    query: ReportQuery,
    opts?: { limit?: number; forExport?: boolean; role?: string | null },
  ): DatasetResult {
    const def = getReportDefinition(reportCode);
    if (!def) throw new ValidationError("reports_unknown_report_code");
    const whIds = this.requireWh(query);
    const whId = whIds[0]!;
    const limit = this.limitOf(opts);
    const range = resolveDateRange(query);
    const role = (opts?.role ?? "supervisor").toLowerCase();
    const allowBlind = query.includeBlindCountSnapshot === true && role !== "operator";
    const allowCost = query.includeCost === true && role !== "operator";

    switch (def.builderKey) {
      case "inventoryBalance":
      case "inventoryByLocation":
        return this.inventoryBalance(whIds, limit, def.datasetVersion);
      case "inventoryByWarehouse":
        return this.inventoryByWarehouse(whIds, def.datasetVersion);
      case "inventoryByProduct":
      case "inventoryAvailableReserved":
        return this.inventoryByProduct(whIds, limit, def.datasetVersion);
      case "inventoryByBatch":
        return this.inventoryByBatch(whIds, limit, def.datasetVersion);
      case "inventoryLedger":
        return this.inventoryLedger(whId, range, query, limit, def.datasetVersion);
      case "inventoryAdjustments":
      case "inventoryAdjustmentFromCount":
        return this.inventoryAdjustments(whId, range, query, limit, def.datasetVersion);
      case "inventoryDaily":
        return this.inventoryDaily(whId, range, def.datasetVersion);
      case "inventoryMonthly":
        return this.inventoryMonthly(whId, range, def.datasetVersion);
      case "inventoryAging":
      case "slowMoving":
      case "deadStock":
        return this.agingLayers(whId, limit, def.builderKey, def.datasetVersion, allowCost);
      case "agingByBucket":
        return this.agingByBucket(whId, def.datasetVersion);
      case "expiringStock":
      case "expiredStock":
        return this.expiryStock(whId, limit, def.builderKey === "expiredStock", def.datasetVersion);
      case "unknownAgingSource":
        return this.unknownAgingSource(whId, limit, def.datasetVersion);
      case "abcClassification":
      case "inventoryTurnover":
      case "daysOfSupply":
      case "highStockLowMovement":
      case "lowStockHighMovement":
        return this.abcRows(whId, limit, def.builderKey, def.datasetVersion, allowCost);
      case "abcXyzMatrix":
        return this.abcXyzMatrix(whId, def.datasetVersion);
      case "locationOccupancy":
      case "overCapacityLocations":
        return this.locationOccupancy(whId, limit, def.builderKey === "overCapacityLocations", def.datasetVersion);
      case "capacityUtilization":
        return this.capacityUtilization(whIds, def.datasetVersion);
      case "unmappedLocations":
        return this.unmappedLocations(whId, limit, def.datasetVersion);
      case "warehouseHeatmapData":
        return this.heatmap(whId, limit, def.datasetVersion);
      case "inboundSummary":
        return this.inboundSummary(whId, range, def.datasetVersion);
      case "putawayPerformance":
        return this.putawayPerformance(whId, def.datasetVersion);
      case "putawayOverride":
        return this.putawayOverrides(whId, limit, def.datasetVersion);
      case "putawayFailure":
        return this.putawayFailures(whId, limit, def.datasetVersion);
      case "receivingToPutawayTime":
        return this.metricStub(def.datasetVersion, "receiving_to_putaway_hours", null, "unavailable");
      case "pickingPerformance":
        return this.pickingPerformance(whId, def.datasetVersion);
      case "pickingTaskDetail":
        return this.pickingTasks(whId, limit, def.datasetVersion);
      case "wavePerformance":
        return this.waves(whId, limit, def.datasetVersion);
      case "shortPick":
        return this.shortPicks(whId, limit, def.datasetVersion);
      case "reallocation":
        return this.reallocations(whId, limit, def.datasetVersion);
      case "routeDistance":
      case "fullCasePickRate":
        return this.metricStub(
          def.datasetVersion,
          def.builderKey,
          null,
          "unavailable",
          ["actual_time", "units_per_hour"],
        );
      case "cycleCountPlan":
        return this.cyclePlans(whId, limit, def.datasetVersion);
      case "cycleCountResult":
      case "countVariance":
      case "recount":
        return this.cycleItems(whId, limit, def.builderKey, def.datasetVersion, allowBlind);
      case "countAccuracy":
        return this.countAccuracy(whId, def.datasetVersion);
      case "replenishmentTask":
        return this.replenTasks(whId, limit, def.datasetVersion);
      case "replenishmentPerformance":
        return this.replenPerf(whId, def.datasetVersion);
      case "pickFaceStockout":
        return this.pickFaceStockout(whId, limit, def.datasetVersion);
      case "waveBlockedByReplenishment":
        return this.metricStub(def.datasetVersion, "wave_blocked_by_replenishment", null, "unavailable");
      case "operationsKpi":
      case "warehouseDailySummary":
        return this.opsKpi(whId, def.datasetVersion);
      case "warehouseMonthlySummary":
        return this.opsMonthly(whId, def.datasetVersion);
      case "operationsAlerts":
        return this.opsAlerts(whId, query, limit, def.datasetVersion);
      case "alertResolution":
        return this.alertResolution(whId, def.datasetVersion);
      default:
        throw new ValidationError("reports_unknown_builder");
    }
  }

  private inventoryBalance(whIds: number[], limit: number, datasetVersion: string): DatasetResult {
    const placeholders = whIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT l.warehouse_id, pl.product_id, p.reference, l.location_code, pl.batch_no, pl.quantity
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         JOIN products p ON p.id = pl.product_id
         WHERE l.warehouse_id IN (${placeholders}) AND pl.quantity != 0
         ORDER BY pl.product_id, l.location_code
         LIMIT ?`,
      )
      .all(...whIds, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [
        col("warehouse_id", "number"),
        col("product_id", "number"),
        col("reference"),
        col("location_code"),
        col("batch_no"),
        col("quantity", "number"),
      ],
      rows,
      { datasetVersion, sourceCoverage: "product_locations" },
    );
  }

  private inventoryByWarehouse(whIds: number[], datasetVersion: string): DatasetResult {
    const placeholders = whIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT w.id AS warehouse_id, w.code AS warehouse_code,
                COALESCE(SUM(pl.quantity),0) AS on_hand,
                COUNT(DISTINCT pl.product_id) AS sku_count
         FROM warehouses w
         LEFT JOIN locations l ON l.warehouse_id = w.id
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE w.id IN (${placeholders})
         GROUP BY w.id`,
      )
      .all(...whIds) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("warehouse_id", "number"), col("warehouse_code"), col("on_hand", "number"), col("sku_count", "number")],
      rows,
      { datasetVersion },
    );
  }

  private inventoryByProduct(whIds: number[], limit: number, datasetVersion: string): DatasetResult {
    const whId = whIds[0]!;
    const rows = this.db
      .prepare(
        `SELECT p.id AS product_id, p.reference,
                COALESCE(SUM(pl.quantity),0) AS on_hand,
                COALESCE((
                  SELECT SUM(COALESCE(r.active_quantity, r.quantity))
                  FROM inventory_reservations r
                  JOIN product_locations pl2 ON pl2.id = r.inventory_relation_id
                  JOIN locations l2 ON l2.id = pl2.location_id
                  WHERE pl2.product_id = p.id AND l2.warehouse_id = ? AND r.status = 'active'
                ),0) AS reserved
         FROM products p
         LEFT JOIN product_locations pl ON pl.product_id = p.id
         LEFT JOIN locations l ON l.id = pl.location_id AND l.warehouse_id = ?
         WHERE p.is_active = 1
         GROUP BY p.id
         HAVING on_hand > 0 OR reserved > 0
         ORDER BY p.reference
         LIMIT ?`,
      )
      .all(whId, whId, limit) as Array<Record<string, unknown>>;
    for (const r of rows) {
      r.available = Number(r.on_hand) - Number(r.reserved);
    }
    return this.baseResult(
      [
        col("product_id", "number"),
        col("reference"),
        col("on_hand", "number"),
        col("reserved", "number"),
        col("available", "number"),
      ],
      rows,
      { datasetVersion, sourceCoverage: "product_locations+inventory_reservations" },
    );
  }

  private inventoryByBatch(whIds: number[], limit: number, datasetVersion: string): DatasetResult {
    const placeholders = whIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT pl.product_id, p.reference, pl.batch_no, SUM(pl.quantity) AS on_hand
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         JOIN products p ON p.id = pl.product_id
         WHERE l.warehouse_id IN (${placeholders})
         GROUP BY pl.product_id, ifnull(pl.batch_no,'')
         HAVING on_hand != 0
         ORDER BY p.reference, pl.batch_no
         LIMIT ?`,
      )
      .all(...whIds, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("product_id", "number"), col("reference"), col("batch_no"), col("on_hand", "number")],
      rows,
      { datasetVersion },
    );
  }

  private inventoryLedger(
    whId: number,
    range: { fromIso: string; toIso: string },
    query: ReportQuery,
    limit: number,
    datasetVersion: string,
  ): DatasetResult {
    const params: unknown[] = [whId, range.fromIso, range.toIso];
    let cursorSql = "";
    if (query.cursor?.createdAt != null && query.cursor.id != null) {
      cursorSql = ` AND (t.created_at < ? OR (t.created_at = ? AND t.id < ?))`;
      params.push(query.cursor.createdAt, query.cursor.createdAt, query.cursor.id);
    }
    params.push(limit + 1);
    const rows = this.db
      .prepare(
        `SELECT t.id, t.transaction_no, t.created_at, t.transaction_type, t.product_id, t.location_id,
                t.batch_no, t.quantity_before, t.quantity_delta, t.quantity_after,
                t.revision_before, t.revision_after, t.source_type, t.source_ref,
                t.operator_id, t.reason, t.correlation_id
         FROM inventory_transactions t
         WHERE t.warehouse_id = ? AND t.created_at >= ? AND t.created_at < ?
         ${cursorSql}
         ORDER BY t.created_at DESC, t.id DESC
         LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    let nextCursor: DatasetResult["nextCursor"] = null;
    if (rows.length > limit) {
      const last = rows[limit - 1]!;
      nextCursor = { createdAt: String(last.created_at), id: Number(last.id) };
      rows.length = limit;
    }
    const est = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM inventory_transactions
             WHERE warehouse_id = ? AND created_at >= ? AND created_at < ?`,
          )
          .get(whId, range.fromIso, range.toIso) as { c: number }
      ).c,
    );
    return {
      ...this.baseResult(
        [
          col("transaction_no"),
          col("created_at", "date"),
          col("transaction_type"),
          col("product_id", "number"),
          col("location_id", "number"),
          col("quantity_before", "number"),
          col("quantity_delta", "number"),
          col("quantity_after", "number"),
          col("revision_before", "number"),
          col("revision_after", "number"),
          col("source_type"),
          col("source_ref"),
          col("operator_id"),
          col("reason"),
          col("correlation_id"),
        ],
        rows,
        { datasetVersion, sourceCoverage: "inventory_transactions" },
      ),
      nextCursor,
      estimatedTotal: est,
    };
  }

  private inventoryAdjustments(
    whId: number,
    range: { fromIso: string; toIso: string },
    query: ReportQuery,
    limit: number,
    datasetVersion: string,
  ): DatasetResult {
    const params: unknown[] = [whId, range.fromIso, range.toIso];
    let cursorSql = "";
    if (query.cursor?.createdAt != null && query.cursor.id != null) {
      cursorSql = ` AND (created_at < ? OR (created_at = ? AND id < ?))`;
      params.push(query.cursor.createdAt, query.cursor.createdAt, query.cursor.id);
    }
    params.push(limit + 1);
    const rows = this.db
      .prepare(
        `SELECT id, transaction_no, created_at, source_type, source_ref, quantity_delta, reason
         FROM inventory_transactions
         WHERE warehouse_id = ? AND created_at >= ? AND created_at < ?
           AND (
             lower(ifnull(source_type,'')) LIKE '%adjust%'
             OR lower(ifnull(source_type,'')) LIKE '%stocktake%'
             OR lower(ifnull(source_type,'')) LIKE '%cycle%'
             OR lower(ifnull(transaction_type,'')) LIKE '%adjust%'
           )
         ${cursorSql}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    let nextCursor: DatasetResult["nextCursor"] = null;
    if (rows.length > limit) {
      const last = rows[limit - 1]!;
      nextCursor = { createdAt: String(last.created_at), id: Number(last.id) };
      rows.length = limit;
    }
    return {
      ...this.baseResult(
        [
          col("transaction_no"),
          col("created_at", "date"),
          col("source_type"),
          col("source_ref"),
          col("quantity_delta", "number"),
          col("reason"),
        ],
        rows,
        { datasetVersion },
      ),
      nextCursor,
    };
  }

  private inventoryDaily(
    whId: number,
    range: { fromIso: string; toIso: string },
    datasetVersion: string,
  ): DatasetResult {
    const opening = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(quantity_delta),0) AS q FROM inventory_transactions
             WHERE warehouse_id = ? AND created_at < ?`,
          )
          .get(whId, range.fromIso) as { q: number }
      ).q,
    );
    const moves = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN quantity_delta > 0 AND lower(ifnull(source_type,'')) LIKE '%inbound%' THEN quantity_delta ELSE 0 END),0) AS inbound,
           COALESCE(SUM(CASE WHEN quantity_delta > 0 AND lower(ifnull(source_type,'')) LIKE '%transfer%' THEN quantity_delta ELSE 0 END),0) AS transfer_in,
           COALESCE(SUM(CASE WHEN quantity_delta < 0 AND lower(ifnull(source_type,'')) LIKE '%transfer%' THEN quantity_delta ELSE 0 END),0) AS transfer_out,
           COALESCE(SUM(CASE WHEN quantity_delta < 0 AND (
             lower(ifnull(source_type,'')) LIKE '%outbound%' OR lower(ifnull(source_type,'')) LIKE '%shipment%' OR lower(ifnull(source_type,'')) LIKE '%pick%'
           ) THEN quantity_delta ELSE 0 END),0) AS outbound,
           COALESCE(SUM(CASE WHEN lower(ifnull(source_type,'')) LIKE '%adjust%' OR lower(ifnull(source_type,'')) LIKE '%stocktake%' OR lower(ifnull(source_type,'')) LIKE '%cycle%'
             THEN quantity_delta ELSE 0 END),0) AS adjustments,
           COALESCE(SUM(quantity_delta),0) AS net
         FROM inventory_transactions
         WHERE warehouse_id = ? AND created_at >= ? AND created_at < ?`,
      )
      .get(whId, range.fromIso, range.toIso) as Record<string, number>;
    const closing = opening + Number(moves.net ?? 0);
    const expected =
      opening +
      Number(moves.inbound ?? 0) +
      Number(moves.transfer_in ?? 0) +
      Number(moves.transfer_out ?? 0) +
      Number(moves.outbound ?? 0) +
      Number(moves.adjustments ?? 0);
    const reconciliation_difference = closing - expected;
    const onHand = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(pl.quantity),0) AS q FROM product_locations pl
             JOIN locations l ON l.id = pl.location_id WHERE l.warehouse_id = ?`,
          )
          .get(whId) as { q: number }
      ).q,
    );
    const reserved = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(r.active_quantity, r.quantity)),0) AS q
             FROM inventory_reservations r
             JOIN product_locations pl ON pl.id = r.inventory_relation_id
             JOIN locations l ON l.id = pl.location_id
             WHERE l.warehouse_id = ? AND r.status = 'active'`,
          )
          .get(whId) as { q: number }
      ).q,
    );
    const row = {
      day: range.fromIso.slice(0, 10),
      opening,
      inbound: Number(moves.inbound ?? 0),
      transfer_in: Number(moves.transfer_in ?? 0),
      transfer_out: Number(moves.transfer_out ?? 0),
      outbound: Number(moves.outbound ?? 0),
      adjustments: Number(moves.adjustments ?? 0),
      closing,
      available: onHand - reserved,
      reserved,
      reconciliation_difference,
      current_on_hand_note: onHand,
    };
    const dq: DataQuality = reconciliation_difference === 0 ? "ok" : "partial";
    return {
      ...this.baseResult(
        [
          col("day"),
          col("opening", "number"),
          col("inbound", "number"),
          col("transfer_in", "number"),
          col("transfer_out", "number"),
          col("outbound", "number"),
          col("adjustments", "number"),
          col("closing", "number"),
          col("available", "number"),
          col("reserved", "number"),
          col("reconciliation_difference", "number"),
        ],
        [row],
        {
          datasetVersion,
          dataQuality: dq,
          sourceCoverage: "inventory_transactions+product_locations",
          warnings:
            reconciliation_difference === 0
              ? []
              : ["reconciliation_difference_nonzero"],
          summary: row,
        },
      ),
    };
  }

  private inventoryMonthly(
    whId: number,
    range: { fromIso: string; toIso: string },
    datasetVersion: string,
  ): DatasetResult {
    const daily = this.inventoryDaily(whId, range, datasetVersion);
    const d = daily.rows[0] ?? {};
    const opening = Number(d.opening ?? 0);
    const closing = Number(d.closing ?? 0);
    const inbound = Number(d.inbound ?? 0);
    const outbound = Math.abs(Number(d.outbound ?? 0));
    const avg = (opening + closing) / 2;
    const turnover_rate = avg > 0 ? outbound / avg : null;
    const turnover_days = turnover_rate && turnover_rate > 0 ? 30 / turnover_rate : null;
    const row = {
      month: range.fromIso.slice(0, 7),
      opening,
      inbound,
      outbound: Number(d.outbound ?? 0),
      transfers: Number(d.transfer_in ?? 0) + Number(d.transfer_out ?? 0),
      adjustments: Number(d.adjustments ?? 0),
      closing,
      avg_stock: avg,
      turnover_rate,
      turnover_days,
    };
    const histSparse = opening === 0 && closing === Number(d.current_on_hand_note);
    return this.baseResult(
      [
        col("month"),
        col("opening", "number"),
        col("inbound", "number"),
        col("outbound", "number"),
        col("transfers", "number"),
        col("adjustments", "number"),
        col("closing", "number"),
        col("avg_stock", "number"),
        col("turnover_rate", "number"),
        col("turnover_days", "number"),
      ],
      [row],
      {
        datasetVersion,
        dataQuality: histSparse ? "estimated" : daily.dataQuality,
        estimatedFields: histSparse ? ["opening", "avg_stock", "turnover_rate", "turnover_days"] : [],
        warnings: histSparse ? ["historical_opening_estimated_from_transactions"] : daily.warnings,
      },
    );
  }

  private agingLayers(
    whId: number,
    limit: number,
    kind: string,
    datasetVersion: string,
    allowCost: boolean,
  ): DatasetResult {
    if (!this.tableExists("inventory_aging_layers")) {
      return this.baseResult([], [], {
        datasetVersion,
        dataQuality: "unavailable",
        sourceCoverage: "inventory_aging_layers_missing",
      });
    }
    const ageFilter =
      kind === "deadStock"
        ? "AND (julianday('now') - julianday(substr(received_at,1,10))) > 365"
        : kind === "slowMoving"
          ? "AND (julianday('now') - julianday(substr(received_at,1,10))) > 90"
          : "";
    const rows = this.db
      .prepare(
        `SELECT product_id, location_id, batch_no, remaining_quantity, received_at, expiry_date, source_type,
                CAST((julianday('now') - julianday(substr(received_at,1,10))) AS INTEGER) AS age_days
                ${allowCost ? ", unit_cost" : ""}
         FROM inventory_aging_layers
         WHERE warehouse_id = ? AND remaining_quantity > 0
         ${ageFilter}
         ORDER BY age_days DESC
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    const columns = [
      col("product_id", "number"),
      col("location_id", "number"),
      col("batch_no"),
      col("remaining_quantity", "number"),
      col("received_at", "date"),
      col("age_days", "number"),
    ];
    if (allowCost) columns.push(col("unit_cost", "number", "cost"));
    return this.baseResult(columns, rows, {
      datasetVersion,
      sourceCoverage: "inventory_aging_layers",
      unknownFields: allowCost ? ["category", "brand", "supplier"] : ["category", "brand", "supplier", "unit_cost"],
    });
  }

  private agingByBucket(whId: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("inventory_aging_layers")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT
           CASE
             WHEN age_days <= 30 THEN '0-30'
             WHEN age_days <= 60 THEN '31-60'
             WHEN age_days <= 90 THEN '61-90'
             WHEN age_days <= 180 THEN '91-180'
             WHEN age_days <= 365 THEN '181-365'
             ELSE '365+'
           END AS bucket,
           SUM(remaining_quantity) AS qty,
           COUNT(*) AS layer_count
         FROM (
           SELECT remaining_quantity,
                  CAST((julianday('now') - julianday(substr(received_at,1,10))) AS INTEGER) AS age_days
           FROM inventory_aging_layers
           WHERE warehouse_id = ? AND remaining_quantity > 0
         )
         GROUP BY bucket
         ORDER BY bucket`,
      )
      .all(whId) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("bucket"), col("qty", "number"), col("layer_count", "number")],
      rows,
      { datasetVersion },
    );
  }

  private expiryStock(
    whId: number,
    limit: number,
    expired: boolean,
    datasetVersion: string,
  ): DatasetResult {
    if (!this.tableExists("inventory_aging_layers")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const cmp = expired ? "<" : ">=";
    const upper = expired
      ? ""
      : `AND expiry_date < date('now','+60 day')`;
    const rows = this.db
      .prepare(
        `SELECT product_id, batch_no, expiry_date, remaining_quantity
         FROM inventory_aging_layers
         WHERE warehouse_id = ? AND remaining_quantity > 0 AND expiry_date IS NOT NULL
           AND expiry_date ${cmp} date('now') ${upper}
         ORDER BY expiry_date ASC
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("product_id", "number"), col("batch_no"), col("expiry_date", "date"), col("remaining_quantity", "number")],
      rows,
      { datasetVersion },
    );
  }

  private unknownAgingSource(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("inventory_aging_layers")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT product_id, source_type, SUM(remaining_quantity) AS remaining_quantity
         FROM inventory_aging_layers
         WHERE warehouse_id = ? AND remaining_quantity > 0
           AND (source_type IS NULL OR source_type = '' OR source_type = 'UNKNOWN')
         GROUP BY product_id, source_type
         ORDER BY remaining_quantity DESC
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("product_id", "number"), col("source_type"), col("remaining_quantity", "number")],
      rows,
      { datasetVersion, dataQuality: rows.length ? "partial" : "ok" },
    );
  }

  private abcRows(
    whId: number,
    limit: number,
    kind: string,
    datasetVersion: string,
    allowCost: boolean,
  ): DatasetResult {
    if (!this.tableExists("abc_classification_results")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT r.product_id, p.reference, r.abc_class, r.xyz_class, r.abc_xyz AS composite_class,
                m.inventory_turnover AS turnover, m.days_inventory_outstanding AS dio,
                m.days_of_supply_available AS days_of_supply,
                m.outbound_quantity_period AS outbound_qty, m.current_on_hand AS on_hand,
                r.data_quality AS data_quality
         FROM abc_classification_results r
         JOIN products p ON p.id = r.product_id
         LEFT JOIN abc_product_metrics m
           ON m.product_id = r.product_id AND m.warehouse_id = r.warehouse_id AND m.run_id = r.run_id
         WHERE r.warehouse_id = ? AND r.is_current = 1
         ORDER BY r.abc_class, p.reference
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    let filtered = rows;
    if (kind === "highStockLowMovement") {
      filtered = rows.filter((r) => Number(r.on_hand ?? 0) > 0 && Number(r.outbound_qty ?? 0) < 10);
    } else if (kind === "lowStockHighMovement") {
      filtered = rows.filter((r) => Number(r.on_hand ?? 0) < 20 && Number(r.outbound_qty ?? 0) > 50);
    }
    void allowCost;
    return this.baseResult(
      [
        col("product_id", "number"),
        col("reference"),
        col("abc_class"),
        col("xyz_class"),
        col("composite_class"),
        col("turnover", "number"),
        col("dio", "number"),
        col("days_of_supply", "number"),
        col("outbound_qty", "number"),
        col("on_hand", "number"),
        col("data_quality"),
      ],
      filtered,
      { datasetVersion, sourceCoverage: "abc_classification_results+abc_product_metrics" },
    );
  }

  private abcXyzMatrix(whId: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("abc_classification_results")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT abc_class, xyz_class, COUNT(*) AS sku_count
         FROM abc_classification_results
         WHERE warehouse_id = ? AND is_current = 1
         GROUP BY abc_class, xyz_class
         ORDER BY abc_class, xyz_class`,
      )
      .all(whId) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("abc_class"), col("xyz_class"), col("sku_count", "number")],
      rows,
      { datasetVersion },
    );
  }

  private locationOccupancy(
    whId: number,
    limit: number,
    overOnly: boolean,
    datasetVersion: string,
  ): DatasetResult {
    const having = overOnly ? "HAVING used > max_units AND max_units IS NOT NULL" : "";
    const rows = this.db
      .prepare(
        `SELECT l.id AS location_id, l.location_code, l.max_units,
                COALESCE(SUM(pl.quantity),0) AS used,
                CASE WHEN l.max_units IS NULL OR l.max_units = 0 THEN NULL
                     ELSE ROUND(1.0 * COALESCE(SUM(pl.quantity),0) / l.max_units, 4) END AS utilization
         FROM locations l
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.warehouse_id = ?
         GROUP BY l.id
         ${having}
         ORDER BY utilization DESC
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [
        col("location_id", "number"),
        col("location_code"),
        col("max_units", "number"),
        col("used", "number"),
        col("utilization", "number"),
      ],
      rows,
      { datasetVersion },
    );
  }

  private capacityUtilization(whIds: number[], datasetVersion: string): DatasetResult {
    const placeholders = whIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT l.warehouse_id,
                COALESCE(SUM(l.max_units),0) AS capacity,
                COALESCE(SUM(q.used),0) AS used,
                CASE WHEN COALESCE(SUM(l.max_units),0)=0 THEN NULL
                     ELSE ROUND(1.0*COALESCE(SUM(q.used),0)/SUM(l.max_units),4) END AS utilization
         FROM locations l
         LEFT JOIN (
           SELECT location_id, SUM(quantity) AS used FROM product_locations GROUP BY location_id
         ) q ON q.location_id = l.id
         WHERE l.warehouse_id IN (${placeholders})
         GROUP BY l.warehouse_id`,
      )
      .all(...whIds) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("warehouse_id", "number"), col("capacity", "number"), col("used", "number"), col("utilization", "number")],
      rows,
      { datasetVersion },
    );
  }

  private unmappedLocations(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("warehouse_map_location_bindings")) {
      return this.baseResult([], [], {
        datasetVersion,
        dataQuality: "unavailable",
        warnings: ["map_bindings_table_missing"],
      });
    }
    const rows = this.db
      .prepare(
        `SELECT l.id AS location_id, l.location_code, l.status
         FROM locations l
         LEFT JOIN warehouse_map_location_bindings b ON b.location_id = l.id
         WHERE l.warehouse_id = ? AND b.id IS NULL
         ORDER BY l.location_code
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("location_id", "number"), col("location_code"), col("status")],
      rows,
      { datasetVersion },
    );
  }

  private heatmap(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("warehouse_heatmap_cells")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT c.location_id, r.metric_type AS metric, c.metric_value AS value
         FROM warehouse_heatmap_cells c
         JOIN warehouse_heatmap_runs r ON r.id = c.run_id
         WHERE r.warehouse_id = ?
         ORDER BY c.metric_value DESC
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("location_id", "number"), col("metric"), col("value", "number")],
      rows,
      { datasetVersion, sourceCoverage: "warehouse_heatmap_cells" },
    );
  }

  private inboundSummary(
    whId: number,
    range: { fromIso: string; toIso: string },
    datasetVersion: string,
  ): DatasetResult {
    if (!this.tableExists("inbound_orders")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    // inbound_orders may not have warehouse_id — count globally for period as partial
    const hasWh = Boolean(
      this.db.prepare(`PRAGMA table_info(inbound_orders)`).all() as Array<{ name: string }>,
    );
    void hasWh;
    const rows = this.db
      .prepare(
        `SELECT substr(created_at,1,10) AS day, COUNT(*) AS order_count, COUNT(*) AS qty
         FROM inbound_orders
         WHERE created_at >= ? AND created_at < ?
         GROUP BY substr(created_at,1,10)
         ORDER BY day`,
      )
      .all(range.fromIso, range.toIso) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("day"), col("order_count", "number"), col("qty", "number")],
      rows,
      {
        datasetVersion,
        dataQuality: "partial",
        warnings: [`warehouse_scope_approximate:${whId}`],
      },
    );
  }

  private putawayPerformance(whId: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("putaway_tasks")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS task_count
         FROM putaway_tasks WHERE warehouse_id = ?
         GROUP BY status ORDER BY task_count DESC`,
      )
      .all(whId) as Array<Record<string, unknown>>;
    return this.baseResult([col("status"), col("task_count", "number")], rows, { datasetVersion });
  }

  private putawayOverrides(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("putaway_overrides")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT o.task_id, o.created_at, o.reason
         FROM putaway_overrides o
         JOIN putaway_tasks t ON t.id = o.task_id
         WHERE t.warehouse_id = ?
         ORDER BY o.created_at DESC LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("task_id", "number"), col("created_at", "date"), col("reason")],
      rows,
      { datasetVersion },
    );
  }

  private putawayFailures(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("putaway_exceptions")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT e.task_id, e.exception_code, e.created_at
         FROM putaway_exceptions e
         LEFT JOIN putaway_tasks t ON t.id = e.task_id
         WHERE t.warehouse_id = ? OR e.task_id IS NULL
         ORDER BY e.created_at DESC LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("task_id", "number"), col("exception_code"), col("created_at", "date")],
      rows,
      { datasetVersion },
    );
  }

  private metricStub(
    datasetVersion: string,
    metric: string,
    value: number | null,
    dataQuality: DataQuality,
    estimatedFields: string[] = [],
  ): DatasetResult {
    return this.baseResult(
      [col("metric"), col("value", "number"), col("data_quality")],
      [{ metric, value, data_quality: dataQuality }],
      {
        datasetVersion,
        dataQuality,
        estimatedFields,
        unknownFields: ["category", "brand", "supplier"],
      },
    );
  }

  private pickingPerformance(whId: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("picking_tasks")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const tasks = Number(
      (this.db.prepare(`SELECT COUNT(*) AS c FROM picking_tasks WHERE warehouse_id = ?`).get(whId) as { c: number })
        .c,
    );
    let shortRate: number | null = null;
    let dq: DataQuality = "ok";
    if (this.tableExists("picking_task_items")) {
      const s = this.db
        .prepare(
          `SELECT COUNT(*) AS lines,
                  SUM(CASE WHEN COALESCE(short_quantity,0) > 0 THEN 1 ELSE 0 END) AS short_lines
           FROM picking_task_items i
           JOIN picking_tasks t ON t.id = i.picking_task_id
           WHERE t.warehouse_id = ?`,
        )
        .get(whId) as { lines: number; short_lines: number };
      shortRate = Number(s.lines) > 0 ? Number(s.short_lines) / Number(s.lines) : null;
    }
    const rows = [
      { metric: "task_count", value: tasks, data_quality: "ok" },
      { metric: "short_pick_rate", value: shortRate, data_quality: shortRate == null ? "no_activity" : "estimated" },
      { metric: "units_per_hour", value: null, data_quality: "unavailable" },
      { metric: "actual_time", value: null, data_quality: "unavailable" },
    ];
    dq = "partial";
    return this.baseResult([col("metric"), col("value", "number"), col("data_quality")], rows, {
      datasetVersion,
      dataQuality: dq,
      estimatedFields: ["short_pick_rate"],
      unknownFields: ["category", "brand", "supplier", "actual_time", "units_per_hour"],
    });
  }

  private pickingTasks(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("picking_tasks")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT task_no, status, created_at FROM picking_tasks
         WHERE warehouse_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("task_no"), col("status"), col("created_at", "date")],
      rows,
      { datasetVersion },
    );
  }

  private waves(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("picking_waves")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT wave_no, status, created_at FROM picking_waves
         WHERE warehouse_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("wave_no"), col("status"), col("created_at", "date")],
      rows,
      { datasetVersion },
    );
  }

  private shortPicks(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("picking_exceptions")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT e.picking_task_id AS task_id, e.exception_code, e.short_quantity, e.created_at
         FROM picking_exceptions e
         JOIN picking_tasks t ON t.id = e.picking_task_id
         WHERE t.warehouse_id = ?
         ORDER BY e.created_at DESC LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("task_id", "number"), col("exception_code"), col("short_quantity", "number"), col("created_at", "date")],
      rows,
      { datasetVersion },
    );
  }

  private reallocations(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("reallocation_requests")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    // warehouse may be via order — best-effort
    const rows = this.db
      .prepare(
        `SELECT request_no, status, created_at FROM reallocation_requests
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("request_no"), col("status"), col("created_at", "date")],
      rows,
      {
        datasetVersion,
        dataQuality: "partial",
        warnings: [`warehouse_filter_best_effort:${whId}`],
      },
    );
  }

  private cyclePlans(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("cycle_count_plans")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT plan_no, status, created_at FROM cycle_count_plans
         WHERE warehouse_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [col("plan_no"), col("status"), col("created_at", "date")],
      rows,
      { datasetVersion },
    );
  }

  private cycleItems(
    whId: number,
    limit: number,
    kind: string,
    datasetVersion: string,
    allowBlind: boolean,
  ): DatasetResult {
    if (!this.tableExists("cycle_count_task_items")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const statusFilter = kind === "recount" ? "AND i.status = 'recount_required'" : "";
    const rows = this.db
      .prepare(
        `SELECT i.task_id, i.product_id, i.location_id, i.difference_quantity, i.status,
                i.snapshot_quantity_at_review, i.first_counted_quantity, i.recount_quantity, i.approved_quantity
         FROM cycle_count_task_items i
         JOIN cycle_count_tasks t ON t.id = i.task_id
         WHERE t.warehouse_id = ? ${statusFilter}
         ORDER BY abs(COALESCE(i.difference_quantity,0)) DESC
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    for (const r of rows) {
      if (!allowBlind) {
        r.snapshot_quantity_at_review = "redacted";
      }
    }
    return this.baseResult(
      [
        col("task_id", "number"),
        col("product_id", "number"),
        col("location_id", "number"),
        col("difference_quantity", "number"),
        col("status"),
        col("snapshot_quantity_at_review", "string", "blind_count"),
        col("first_counted_quantity", "number"),
        col("recount_quantity", "number"),
        col("approved_quantity", "number"),
      ],
      rows,
      { datasetVersion },
    );
  }

  private countAccuracy(whId: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("cycle_count_task_items")) {
      return this.metricStub(datasetVersion, "count_accuracy", null, "unavailable");
    }
    const s = this.db
      .prepare(
        `SELECT COUNT(*) AS n,
                SUM(CASE WHEN COALESCE(difference_quantity,0)=0 THEN 1 ELSE 0 END) AS exact
         FROM cycle_count_task_items i
         JOIN cycle_count_tasks t ON t.id = i.task_id
         WHERE t.warehouse_id = ?`,
      )
      .get(whId) as { n: number; exact: number };
    const accuracy = Number(s.n) > 0 ? Number(s.exact) / Number(s.n) : null;
    return this.baseResult(
      [col("metric"), col("value", "number"), col("data_quality")],
      [{ metric: "count_accuracy", value: accuracy, data_quality: accuracy == null ? "no_activity" : "ok" }],
      { datasetVersion },
    );
  }

  private replenTasks(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("replenishment_tasks")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT task_no, status, product_id, suggested_quantity, completed_quantity, remaining_quantity, created_at
         FROM replenishment_tasks WHERE warehouse_id = ?
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [
        col("task_no"),
        col("status"),
        col("product_id", "number"),
        col("suggested_quantity", "number"),
        col("completed_quantity", "number"),
        col("remaining_quantity", "number"),
        col("created_at", "date"),
      ],
      rows,
      { datasetVersion },
    );
  }

  private replenPerf(whId: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("replenishment_tasks")) {
      return this.metricStub(datasetVersion, "replenishment_complete_rate", null, "unavailable");
    }
    const s = this.db
      .prepare(
        `SELECT COUNT(*) AS n,
                SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS done
         FROM replenishment_tasks WHERE warehouse_id = ?`,
      )
      .get(whId) as { n: number; done: number };
    const rate = Number(s.n) > 0 ? Number(s.done) / Number(s.n) : null;
    return this.baseResult(
      [col("metric"), col("value", "number"), col("data_quality")],
      [
        {
          metric: "replenishment_complete_rate",
          value: rate,
          data_quality: rate == null ? "no_activity" : "ok",
        },
      ],
      { datasetVersion },
    );
  }

  private pickFaceStockout(whId: number, limit: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("replenishment_location_profiles")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT rp.product_id, rp.location_id, rp.minimum_quantity,
                COALESCE((SELECT SUM(pl.quantity) FROM product_locations pl
                          WHERE pl.product_id=rp.product_id AND pl.location_id=rp.location_id),0) AS face_qty
         FROM replenishment_location_profiles rp
         WHERE rp.warehouse_id = ? AND rp.active = 1
           AND COALESCE((SELECT SUM(pl.quantity) FROM product_locations pl
                         WHERE pl.product_id=rp.product_id AND pl.location_id=rp.location_id),0)
               < rp.minimum_quantity
         ORDER BY face_qty ASC
         LIMIT ?`,
      )
      .all(whId, limit) as Array<Record<string, unknown>>;
    return this.baseResult(
      [
        col("product_id", "number"),
        col("location_id", "number"),
        col("face_qty", "number"),
        col("minimum_quantity", "number"),
      ],
      rows,
      { datasetVersion },
    );
  }

  private opsKpi(whId: number, datasetVersion: string): DatasetResult {
    const kpis = this.metrics.computeKpis(whId);
    const rows = [
      { metric: "open_alerts", value: kpis.risk.open_alerts, data_quality: "ok" },
      { metric: "critical_open_alerts", value: kpis.risk.critical_open_alerts, data_quality: "ok" },
      {
        metric: "short_pick_rate",
        value: kpis.picking.short_pick_rate,
        data_quality: kpis.picking.short_pick_rate == null ? "unavailable" : "estimated",
      },
      {
        metric: "total_on_hand",
        value: kpis.inventory.total_on_hand,
        data_quality: "ok",
      },
      {
        metric: "amount_metrics",
        value: null,
        data_quality: "unknown",
      },
    ];
    return this.baseResult([col("metric"), col("value", "number"), col("data_quality")], rows, {
      datasetVersion,
      dataQuality: "partial",
      estimatedFields: ["short_pick_rate"],
      unknownFields: ["category", "brand", "supplier", "inventory_value"],
      sourceCoverage: "OperationsMetricsService",
    });
  }

  private opsMonthly(whId: number, datasetVersion: string): DatasetResult {
    const daily = this.opsKpi(whId, datasetVersion);
    const rows = daily.rows.map((r) => ({ ...r, note: "month_compare_requires_snapshots" }));
    return this.baseResult(
      [col("metric"), col("value", "number"), col("data_quality"), col("note")],
      rows,
      {
        datasetVersion,
        dataQuality: "estimated",
        estimatedFields: ["month_over_month"],
        warnings: ["monthly_trend_uses_current_kpi_plus_snapshots_when_present"],
      },
    );
  }

  private opsAlerts(
    whId: number,
    query: ReportQuery,
    limit: number,
    datasetVersion: string,
  ): DatasetResult {
    if (!this.tableExists("operations_alerts")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const params: unknown[] = [whId];
    let cursorSql = "";
    if (query.cursor?.createdAt != null && query.cursor.id != null) {
      cursorSql = ` AND (last_seen_at < ? OR (last_seen_at = ? AND id < ?))`;
      params.push(query.cursor.createdAt, query.cursor.createdAt, query.cursor.id);
    }
    params.push(limit + 1);
    const rows = this.db
      .prepare(
        `SELECT id, alert_no, severity, status, rule_code, title, last_seen_at, occurrence_count
         FROM operations_alerts
         WHERE warehouse_id = ?
         ${cursorSql}
         ORDER BY last_seen_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    let nextCursor: DatasetResult["nextCursor"] = null;
    if (rows.length > limit) {
      const last = rows[limit - 1]!;
      nextCursor = { createdAt: String(last.last_seen_at), id: Number(last.id) };
      rows.length = limit;
    }
    return {
      ...this.baseResult(
        [
          col("alert_no"),
          col("severity"),
          col("status"),
          col("rule_code"),
          col("title"),
          col("last_seen_at", "date"),
          col("occurrence_count", "number"),
        ],
        rows,
        { datasetVersion, sourceCoverage: "operations_alerts" },
      ),
      nextCursor,
    };
  }

  private alertResolution(whId: number, datasetVersion: string): DatasetResult {
    if (!this.tableExists("operations_alerts")) {
      return this.baseResult([], [], { datasetVersion, dataQuality: "unavailable" });
    }
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS count FROM operations_alerts
         WHERE warehouse_id = ? GROUP BY status ORDER BY status`,
      )
      .all(whId) as Array<Record<string, unknown>>;
    return this.baseResult([col("status"), col("count", "number")], rows, { datasetVersion });
  }
}
