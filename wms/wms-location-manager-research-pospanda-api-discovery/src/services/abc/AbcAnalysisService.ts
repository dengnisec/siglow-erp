import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { escapeCsvField } from "../audit/auditCsv.js";
import { InventoryAgingMetricsService } from "../aging/InventoryAgingMetricsService.js";
import { daysBetween, meanStdCv, periodBounds, toZonedDateKey } from "./abcTime.js";
import type {
  AbcAnalysisFilter,
  AbcCalculationRun,
  AbcClass,
  AbcClassificationMethod,
  AbcDashboard,
  AbcPolicy,
  AbcPolicyInput,
  AbcProductMetricRow,
  AbcRunMode,
  DataQuality,
  LifecycleFlag,
  XyzClass,
} from "./abcTypes.js";

function mapPolicy(row: Record<string, unknown>): AbcPolicy {
  return {
    id: Number(row.id),
    warehouseId: Number(row.warehouse_id),
    policyCode: String(row.policy_code),
    analysisPeriodDays: Number(row.analysis_period_days),
    comparisonPeriodDays:
      row.comparison_period_days == null ? null : Number(row.comparison_period_days),
    classificationMethod: row.classification_method as AbcClassificationMethod,
    metricWeightQuantity: Number(row.metric_weight_quantity),
    metricWeightFrequency: Number(row.metric_weight_frequency),
    metricWeightValue: Number(row.metric_weight_value),
    metricWeightMargin: Number(row.metric_weight_margin),
    aThresholdPercent: Number(row.a_threshold_percent),
    bThresholdPercent: Number(row.b_threshold_percent),
    xyzXMaxCv: Number(row.xyz_x_max_cv),
    xyzYMaxCv: Number(row.xyz_y_max_cv),
    minimumHistoryDays: Number(row.minimum_history_days),
    minimumTransactionCount: Number(row.minimum_transaction_count),
    includeReturns: Number(row.include_returns) === 1,
    includeReversals: Number(row.include_reversals) === 1,
    includeAdjustments: Number(row.include_adjustments) === 1,
    excludeCancelled: Number(row.exclude_cancelled) === 1,
    highDosDays: Number(row.high_dos_days),
    lowDosDays: Number(row.low_dos_days),
    lowMovementOutboundDays: Number(row.low_movement_outbound_days),
    timezone: String(row.timezone ?? "Europe/Rome"),
    active: Number(row.active) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRun(row: Record<string, unknown>): AbcCalculationRun {
  return {
    id: Number(row.id),
    runNo: String(row.run_no),
    warehouseId: Number(row.warehouse_id),
    policyId: Number(row.policy_id),
    mode: row.mode as AbcRunMode,
    status: row.status as AbcCalculationRun["status"],
    periodStart: String(row.period_start),
    periodEnd: String(row.period_end),
    classificationMethod: row.classification_method as AbcClassificationMethod,
    aThresholdPercent: Number(row.a_threshold_percent),
    bThresholdPercent: Number(row.b_threshold_percent),
    payloadHash: (row.payload_hash as string | null) ?? null,
    productCount: Number(row.product_count),
    classifiedCount: Number(row.classified_count),
    unclassifiedCount: Number(row.unclassified_count),
    warningCount: Number(row.warning_count),
    dataQuality: row.data_quality as DataQuality,
    sourceCoverage: row.source_coverage == null ? null : Number(row.source_coverage),
    averageInventoryMethod: String(row.average_inventory_method),
    previewJson: (row.preview_json as string | null) ?? null,
    errorMessage: (row.error_message as string | null) ?? null,
    classificationVersion:
      row.classification_version == null ? null : Number(row.classification_version),
    startedBy: (row.started_by as string | null) ?? null,
    startedAt: (row.started_at as string | null) ?? null,
    completedAt: (row.completed_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

type InternalMetric = {
  productId: number;
  productReference: string;
  productName: string;
  isActive: boolean;
  currentOnHand: number;
  reservedQuantity: number;
  availableQuantity: number;
  outboundQuantityPeriod: number;
  outboundOrderCount: number;
  outboundShipmentCount: number;
  outboundActiveDays: number;
  averageDailyOutbound: number | null;
  lastOutboundAt: string | null;
  lastInboundAt: string | null;
  daysSinceLastOutbound: number | null;
  daysSinceLastMovement: number | null;
  movementTransactionCount: number;
  returnQuantity: number;
  reversalQuantity: number;
  netOutboundQuantity: number;
  inventoryAgeWeightedAverage: number | null;
  oldestStockAgeDays: number | null;
  youngestStockAgeDays: number | null;
  unitCost: number | null;
  currentStockValue: number | null;
  averageInventoryQuantity: number | null;
  averageInventoryEstimated: boolean;
  inventoryTurnover: number | null;
  daysInventoryOutstanding: number | null;
  daysOfSupplyAvailable: number | null;
  daysOfSupplyTotal: number | null;
  daysOfSupplyStatus: string | null;
  turnoverStatus: string | null;
  metricScore: number | null;
  cumulativeContributionPercent: number | null;
  abcClass: AbcClass;
  xyzClass: XyzClass;
  abcXyz: string;
  lifecycleFlag: LifecycleFlag;
  dataQuality: DataQuality;
  weeklyDemands: number[];
  cv: number | null;
  recommendations: string[];
  changeReason: string | null;
  previousAbcClass: string | null;
};

/**
 * Stage 20.1 ABC / turnover analysis.
 * Never mutates on_hand, revision, reservations, shipped_quantity, or inventory txs.
 */
export class AbcAnalysisService {
  private readonly aging: InventoryAgingMetricsService;

  constructor(private readonly db: SqliteDatabase) {
    this.aging = new InventoryAgingMetricsService(db);
  }

  ensureDefaultPolicy(warehouseId: number): AbcPolicy {
    const existing = this.listPolicies(warehouseId).find((p) => p.active);
    if (existing) return existing;
    return this.savePolicy({
      warehouseId,
      policyCode: "DEFAULT",
      analysisPeriodDays: 365,
      classificationMethod: "OUTBOUND_QUANTITY",
    });
  }

  listPolicies(warehouseId?: number | null): AbcPolicy[] {
    const rows =
      warehouseId != null
        ? (this.db
            .prepare(
              `SELECT * FROM abc_policies WHERE warehouse_id = ? ORDER BY active DESC, id`,
            )
            .all(warehouseId) as Record<string, unknown>[])
        : (this.db
            .prepare(`SELECT * FROM abc_policies ORDER BY warehouse_id, id`)
            .all() as Record<string, unknown>[]);
    return rows.map(mapPolicy);
  }

  getPolicy(id: number): AbcPolicy | null {
    const row = this.db
      .prepare(`SELECT * FROM abc_policies WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapPolicy(row) : null;
  }

  savePolicy(input: AbcPolicyInput): AbcPolicy {
    const warehouseId = input.warehouseId;
    if (!Number.isInteger(warehouseId) || warehouseId < 1) {
      throw new ValidationError("warehouse_id required");
    }
    const wh = this.db
      .prepare(`SELECT id FROM warehouses WHERE id = ?`)
      .get(warehouseId);
    if (!wh) throw new ValidationError("WAREHOUSE_NOT_FOUND");

    const method = input.classificationMethod ?? "OUTBOUND_QUANTITY";
    const wq = input.metricWeightQuantity ?? 0.4;
    const wf = input.metricWeightFrequency ?? 0.4;
    const wv = input.metricWeightValue ?? 0.2;
    const wm = input.metricWeightMargin ?? 0;
    if (method === "COMPOSITE_SCORE") {
      const sum = wq + wf + wv + wm;
      if (Math.abs(sum - 1) > 0.001) {
        throw new ValidationError("composite_weights_must_sum_to_1");
      }
    }
    const a = input.aThresholdPercent ?? 80;
    const b = input.bThresholdPercent ?? 95;
    if (!(b > a) || a <= 0 || b > 100) {
      throw new ValidationError("invalid_abc_thresholds");
    }

    const now = new Date().toISOString();
    const code = (input.policyCode ?? "DEFAULT").trim() || "DEFAULT";
    const existing = this.db
      .prepare(`SELECT id FROM abc_policies WHERE warehouse_id = ? AND policy_code = ?`)
      .get(warehouseId, code) as { id: number } | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE abc_policies SET
             analysis_period_days = ?, classification_method = ?,
             metric_weight_quantity = ?, metric_weight_frequency = ?,
             metric_weight_value = ?, metric_weight_margin = ?,
             a_threshold_percent = ?, b_threshold_percent = ?,
             xyz_x_max_cv = ?, xyz_y_max_cv = ?,
             minimum_history_days = ?, minimum_transaction_count = ?,
             include_returns = ?, include_reversals = ?, include_adjustments = ?,
             exclude_cancelled = ?, high_dos_days = ?, low_dos_days = ?,
             low_movement_outbound_days = ?, timezone = ?, active = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.analysisPeriodDays ?? 365,
          method,
          wq,
          wf,
          wv,
          wm,
          a,
          b,
          input.xyzXMaxCv ?? 0.5,
          input.xyzYMaxCv ?? 1.0,
          input.minimumHistoryDays ?? 14,
          input.minimumTransactionCount ?? 1,
          input.includeReturns === true ? 1 : 0,
          input.includeReversals === true ? 1 : 0,
          input.includeAdjustments === true ? 1 : 0,
          input.excludeCancelled === false ? 0 : 1,
          input.highDosDays ?? 180,
          input.lowDosDays ?? 14,
          input.lowMovementOutboundDays ?? 90,
          input.timezone ?? "Europe/Rome",
          input.active === false ? 0 : 1,
          now,
          existing.id,
        );
      return this.getPolicy(existing.id)!;
    }

    const info = this.db
      .prepare(
        `INSERT INTO abc_policies (
           warehouse_id, policy_code, analysis_period_days, comparison_period_days,
           classification_method, metric_weight_quantity, metric_weight_frequency,
           metric_weight_value, metric_weight_margin, a_threshold_percent, b_threshold_percent,
           xyz_x_max_cv, xyz_y_max_cv, minimum_history_days, minimum_transaction_count,
           include_returns, include_reversals, include_adjustments, exclude_cancelled,
           high_dos_days, low_dos_days, low_movement_outbound_days, timezone, active,
           created_at, updated_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        warehouseId,
        code,
        input.analysisPeriodDays ?? 365,
        method,
        wq,
        wf,
        wv,
        wm,
        a,
        b,
        input.xyzXMaxCv ?? 0.5,
        input.xyzYMaxCv ?? 1.0,
        input.minimumHistoryDays ?? 14,
        input.minimumTransactionCount ?? 1,
        input.includeReturns === true ? 1 : 0,
        input.includeReversals === true ? 1 : 0,
        input.includeAdjustments === true ? 1 : 0,
        input.excludeCancelled === false ? 0 : 1,
        input.highDosDays ?? 180,
        input.lowDosDays ?? 14,
        input.lowMovementOutboundDays ?? 90,
        input.timezone ?? "Europe/Rome",
        input.active === false ? 0 : 1,
        now,
        now,
      );
    return this.getPolicy(Number(info.lastInsertRowid))!;
  }

  getRun(id: number): AbcCalculationRun | null {
    const row = this.db
      .prepare(`SELECT * FROM abc_calculation_runs WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapRun(row) : null;
  }

  listRuns(warehouseId: number, limit = 50): AbcCalculationRun[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM abc_calculation_runs
         WHERE warehouse_id = ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(warehouseId, limit) as Record<string, unknown>[];
    return rows.map(mapRun);
  }

  /**
   * dry-run / preview / commit.
   * Commit is idempotent on (warehouse, policy, payload_hash).
   */
  run(input: {
    warehouseId: number;
    policyId?: number | null;
    mode: AbcRunMode;
    periodEnd?: string | null;
    periodDays?: number | null;
    actor?: string | null;
  }): AbcCalculationRun {
    const policy =
      input.policyId != null
        ? this.getPolicy(input.policyId)
        : this.ensureDefaultPolicy(input.warehouseId);
    if (!policy || policy.warehouseId !== input.warehouseId) {
      throw new ValidationError("abc_policy_not_found");
    }
    if (
      (policy.classificationMethod === "OUTBOUND_VALUE" ||
        policy.classificationMethod === "CURRENT_STOCK_VALUE") &&
      !this.hasAnyReliableCost(input.warehouseId)
    ) {
      // Still allow run but results will be largely UNCLASSIFIED / DATA_INCOMPLETE
    }

    const periodEnd = input.periodEnd?.trim() || new Date().toISOString();
    const periodDays = input.periodDays ?? policy.analysisPeriodDays;
    const bounds = periodBounds(periodEnd, periodDays);
    const now = new Date().toISOString();
    const runNo = this.nextRunNo(now);

    const metrics = this.collectMetrics(policy, bounds.periodStart, bounds.periodEnd);
    this.classifyAbc(metrics, policy);
    this.classifyXyz(metrics, policy);
    this.assignLifecycleAndAlertsHints(metrics, policy, bounds.periodDays);

    const payloadHash = this.computePayloadHash({
      warehouseId: policy.warehouseId,
      policyId: policy.id,
      method: policy.classificationMethod,
      a: policy.aThresholdPercent,
      b: policy.bThresholdPercent,
      periodStart: bounds.periodStart,
      periodEnd: bounds.periodEnd,
      rows: metrics.map((m) => ({
        p: m.productId,
        s: m.metricScore,
        n: m.netOutboundQuantity,
        o: m.outboundShipmentCount,
        q: m.currentOnHand,
      })),
    });

    if (input.mode === "commit") {
      const dup = this.db
        .prepare(
          `SELECT id FROM abc_calculation_runs
           WHERE warehouse_id = ? AND policy_id = ? AND payload_hash = ?
             AND mode = 'commit'
             AND status IN ('completed', 'completed_with_warning')
           LIMIT 1`,
        )
        .get(policy.warehouseId, policy.id, payloadHash) as { id: number } | undefined;
      if (dup) return this.getRun(dup.id)!;
    }

    const classified = metrics.filter((m) => m.abcClass !== "UNCLASSIFIED").length;
    const unclassified = metrics.length - classified;
    const warnings = metrics.filter((m) => m.dataQuality === "LOW" || m.dataQuality === "UNKNOWN")
      .length;
    const dataQuality = this.rollupQuality(metrics);
    const coverage =
      metrics.length === 0
        ? 0
        : metrics.filter((m) => m.dataQuality === "HIGH" || m.dataQuality === "MEDIUM").length /
          metrics.length;

    const info = this.db
      .prepare(
        `INSERT INTO abc_calculation_runs (
           run_no, warehouse_id, policy_id, mode, status, period_start, period_end,
           classification_method, a_threshold_percent, b_threshold_percent, payload_hash,
           product_count, classified_count, unclassified_count, warning_count,
           data_quality, source_coverage, average_inventory_method, preview_json,
           error_message, classification_version, started_by, started_at, completed_at,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'opening_closing_estimated',
           NULL, NULL, NULL, ?, ?, NULL, ?, ?)`,
      )
      .run(
        runNo,
        policy.warehouseId,
        policy.id,
        input.mode,
        bounds.periodStart,
        bounds.periodEnd,
        policy.classificationMethod,
        policy.aThresholdPercent,
        policy.bThresholdPercent,
        payloadHash,
        metrics.length,
        classified,
        unclassified,
        warnings,
        dataQuality,
        coverage,
        input.actor ?? null,
        now,
        now,
        now,
      );
    const runId = Number(info.lastInsertRowid);

    try {
      const runTx = this.db.transaction(() => {
        this.persistMetrics(runId, policy.warehouseId, metrics, now);
        this.persistDemand(runId, policy.warehouseId, metrics, now);
        this.persistTurnoverSnapshot(runId, policy.warehouseId, bounds, metrics, dataQuality, now);
        const alerts = this.buildAlerts(metrics, policy);
        this.persistAlerts(runId, policy.warehouseId, alerts, now);

        let version: number | null = null;
        if (input.mode === "commit") {
          version = this.nextClassificationVersion(policy.warehouseId);
          this.publishClassifications(runId, policy.warehouseId, metrics, version, now);
        } else if (input.mode === "preview") {
          this.persistPreviewClassifications(runId, policy.warehouseId, metrics, now);
        }

        const status =
          warnings > 0 || alerts.some((a) => a.severity === "error")
            ? "completed_with_warning"
            : "completed";
        const preview =
          input.mode === "commit"
            ? null
            : JSON.stringify({
                mode: input.mode,
                productCount: metrics.length,
                classified,
                unclassified,
                sample: metrics.slice(0, 20).map((m) => ({
                  productId: m.productId,
                  abc: m.abcClass,
                  xyz: m.xyzClass,
                  score: m.metricScore,
                })),
              });

        this.db
          .prepare(
            `UPDATE abc_calculation_runs SET
               status = ?, completed_at = ?, updated_at = ?,
               classification_version = ?, preview_json = ?, warning_count = ?
             WHERE id = ?`,
          )
          .run(status, now, now, version, preview, warnings + alerts.length, runId);

        if (input.mode === "dry-run") {
          this.db.prepare(`DELETE FROM abc_product_metrics WHERE run_id = ?`).run(runId);
          this.db
            .prepare(`DELETE FROM demand_variability_snapshots WHERE run_id = ?`)
            .run(runId);
          this.db.prepare(`DELETE FROM turnover_snapshots WHERE run_id = ?`).run(runId);
          this.db.prepare(`DELETE FROM inventory_structure_alerts WHERE run_id = ?`).run(runId);
          this.db
            .prepare(`DELETE FROM abc_classification_results WHERE run_id = ?`)
            .run(runId);
          this.db
            .prepare(
              `UPDATE abc_calculation_runs SET status = 'preview', preview_json = ? WHERE id = ?`,
            )
            .run(preview, runId);
        }
      });
      runTx();
    } catch (error) {
      this.db
        .prepare(
          `UPDATE abc_calculation_runs SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?`,
        )
        .run(error instanceof Error ? error.message : String(error), now, runId);
      throw error;
    }

    return this.getRun(runId)!;
  }

  dashboard(warehouseId: number, runId?: number | null): AbcDashboard {
    const run =
      runId != null
        ? this.getRun(runId)
        : this.listRuns(warehouseId, 1).find((r) =>
            ["completed", "completed_with_warning", "preview"].includes(r.status),
          ) ?? null;

    if (!run) {
      return {
        warehouseId,
        runId: null,
        periodStart: null,
        periodEnd: null,
        calculatedAt: null,
        dataQuality: "UNKNOWN",
        sourceCoverage: null,
        countA: 0,
        countB: 0,
        countC: 0,
        countUnclassified: 0,
        avgInventoryTurnover: null,
        avgDaysInventoryOutstanding: null,
        noTurnoverSkuCount: 0,
        highStockLowMovementCount: 0,
        lowStockHighMovementCount: 0,
        aOutOfStockCount: 0,
        cAgedOver180Count: 0,
        dataIncompleteCount: 0,
        sellThroughSkuRate: null,
        distribution: [],
        xyzMatrix: [],
      };
    }

    const classRows = this.db
      .prepare(
        `SELECT abc_class, COUNT(*) AS c FROM (
           SELECT m.product_id,
             COALESCE(
               (SELECT abc_class FROM abc_classification_results c
                WHERE c.run_id = m.run_id AND c.product_id = m.product_id),
               'UNCLASSIFIED'
             ) AS abc_class
           FROM abc_product_metrics m WHERE m.run_id = ?
         ) GROUP BY abc_class`,
      )
      .all(run.id) as Array<{ abc_class: string; c: number }>;

    // For preview runs without classification_results, read from metrics join stored score order — use alerts + recompute from metrics table fields if we stored abc in metrics... we didn't store abc_class on metrics. Store via classification_results only on commit.
    // For preview: reconstruct from preview_json sample is incomplete. Better: always write a temp classification_results with is_current=0 for preview, or store abc on metrics.
    // Quick fix: on preview also write classification_results with is_current=0.

    let countA = 0;
    let countB = 0;
    let countC = 0;
    let countUnclassified = 0;
    for (const r of classRows) {
      if (r.abc_class === "A") countA = r.c;
      else if (r.abc_class === "B") countB = r.c;
      else if (r.abc_class === "C") countC = r.c;
      else countUnclassified += r.c;
    }

    // Prefer classification_results for this run
    const byRun = this.db
      .prepare(
        `SELECT abc_class, COUNT(*) AS c FROM abc_classification_results WHERE run_id = ? GROUP BY abc_class`,
      )
      .all(run.id) as Array<{ abc_class: string; c: number }>;
    if (byRun.length > 0) {
      countA = countB = countC = countUnclassified = 0;
      for (const r of byRun) {
        if (r.abc_class === "A") countA = r.c;
        else if (r.abc_class === "B") countB = r.c;
        else if (r.abc_class === "C") countC = r.c;
        else countUnclassified += r.c;
      }
    }

    const turnover = this.db
      .prepare(`SELECT * FROM turnover_snapshots WHERE run_id = ?`)
      .get(run.id) as Record<string, unknown> | undefined;

    const alerts = this.db
      .prepare(
        `SELECT alert_code, COUNT(*) AS c FROM inventory_structure_alerts WHERE run_id = ? GROUP BY alert_code`,
      )
      .all(run.id) as Array<{ alert_code: string; c: number }>;
    const alertCount = (code: string) => alerts.find((a) => a.alert_code === code)?.c ?? 0;

    const matrix = this.db
      .prepare(
        `SELECT abc_xyz, COUNT(*) AS c FROM abc_classification_results WHERE run_id = ? GROUP BY abc_xyz`,
      )
      .all(run.id) as Array<{ abc_xyz: string; c: number }>;

    const totalOb = this.db
      .prepare(
        `SELECT COALESCE(SUM(net_outbound_quantity), 0) AS s FROM abc_product_metrics WHERE run_id = ?`,
      )
      .get(run.id) as { s: number };

    const dist = ["A", "B", "C", "UNCLASSIFIED"].map((abcClass) => {
      const count =
        abcClass === "A"
          ? countA
          : abcClass === "B"
            ? countB
            : abcClass === "C"
              ? countC
              : countUnclassified;
      const ob = this.db
        .prepare(
          `SELECT COALESCE(SUM(m.net_outbound_quantity), 0) AS s
           FROM abc_product_metrics m
           JOIN abc_classification_results c ON c.run_id = m.run_id AND c.product_id = m.product_id
           WHERE m.run_id = ? AND c.abc_class = ?`,
        )
        .get(run.id, abcClass) as { s: number };
      return {
        abcClass,
        count,
        outboundShare: Number(totalOb.s) > 0 ? (Number(ob.s) / Number(totalOb.s)) * 100 : 0,
      };
    });

    return {
      warehouseId,
      runId: run.id,
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      calculatedAt: run.completedAt,
      dataQuality: run.dataQuality,
      sourceCoverage: run.sourceCoverage,
      countA,
      countB,
      countC,
      countUnclassified,
      avgInventoryTurnover:
        turnover?.avg_inventory_turnover == null
          ? null
          : Number(turnover.avg_inventory_turnover),
      avgDaysInventoryOutstanding:
        turnover?.avg_days_inventory_outstanding == null
          ? null
          : Number(turnover.avg_days_inventory_outstanding),
      noTurnoverSkuCount: Number(turnover?.no_turnover_sku_count ?? 0),
      highStockLowMovementCount: alertCount("HIGH_STOCK_LOW_MOVEMENT"),
      lowStockHighMovementCount: alertCount("LOW_STOCK_HIGH_MOVEMENT"),
      aOutOfStockCount: alertCount("abc_a_out_of_stock"),
      cAgedOver180Count: alertCount("abc_c_excess_stock") + alertCount("abc_high_value_aged_stock"),
      dataIncompleteCount: alertCount("abc_data_incomplete"),
      sellThroughSkuRate:
        turnover?.sell_through_sku_rate == null ? null : Number(turnover.sell_through_sku_rate),
      distribution: dist,
      xyzMatrix: matrix.map((m) => ({ abcXyz: m.abc_xyz, count: m.c })),
    };
  }

  listProductMetrics(filter: AbcAnalysisFilter): {
    items: AbcProductMetricRow[];
    total: number;
    page: number;
    pageSize: number;
  } {
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, filter.pageSize ?? 50));
    const run =
      filter.runId != null
        ? this.getRun(filter.runId)
        : this.listRuns(filter.warehouseId, 20).find((r) =>
            ["completed", "completed_with_warning"].includes(r.status),
          ) ??
          this.listRuns(filter.warehouseId, 20).find((r) => r.status === "preview" || r.mode === "preview");
    if (!run) return { items: [], total: 0, page, pageSize };

    const rows = this.db
      .prepare(
        `SELECT m.*, p.reference, p.name,
           c.abc_class, c.xyz_class, c.abc_xyz, c.lifecycle_flag AS life2, c.data_quality AS dq2
         FROM abc_product_metrics m
         JOIN products p ON p.id = m.product_id
         LEFT JOIN abc_classification_results c
           ON c.run_id = m.run_id AND c.product_id = m.product_id
         WHERE m.run_id = ?
         ORDER BY CASE WHEN m.metric_score IS NULL THEN 1 ELSE 0 END, m.metric_score DESC, m.product_id`,
      )
      .all(run.id) as Array<Record<string, unknown>>;

    const alertsByProduct = new Map<number, string[]>();
    const alertRows = this.db
      .prepare(
        `SELECT product_id, recommendation_code, alert_code FROM inventory_structure_alerts
         WHERE run_id = ? AND product_id IS NOT NULL`,
      )
      .all(run.id) as Array<{
      product_id: number;
      recommendation_code: string | null;
      alert_code: string;
    }>;
    for (const a of alertRows) {
      const list = alertsByProduct.get(a.product_id) ?? [];
      list.push(a.recommendation_code ?? a.alert_code);
      alertsByProduct.set(a.product_id, list);
    }

    let items: AbcProductMetricRow[] = rows.map((r) => ({
      productId: Number(r.product_id),
      productReference: String(r.reference),
      productName: String(r.name),
      warehouseId: Number(r.warehouse_id),
      currentOnHand: Number(r.current_on_hand),
      availableQuantity: Number(r.available_quantity),
      reservedQuantity: Number(r.reserved_quantity),
      outboundQuantityPeriod: Number(r.outbound_quantity_period),
      outboundOrderCount: Number(r.outbound_order_count),
      outboundShipmentCount: Number(r.outbound_shipment_count),
      outboundActiveDays: Number(r.outbound_active_days),
      averageDailyOutbound:
        r.average_daily_outbound == null ? null : Number(r.average_daily_outbound),
      lastOutboundAt: (r.last_outbound_at as string | null) ?? null,
      lastInboundAt: (r.last_inbound_at as string | null) ?? null,
      daysSinceLastOutbound:
        r.days_since_last_outbound == null ? null : Number(r.days_since_last_outbound),
      daysSinceLastMovement:
        r.days_since_last_movement == null ? null : Number(r.days_since_last_movement),
      netOutboundQuantity: Number(r.net_outbound_quantity),
      inventoryAgeWeightedAverage:
        r.inventory_age_weighted_average == null
          ? null
          : Number(r.inventory_age_weighted_average),
      oldestStockAgeDays:
        r.oldest_stock_age_days == null ? null : Number(r.oldest_stock_age_days),
      unitCost: r.unit_cost == null ? null : Number(r.unit_cost),
      currentStockValue: r.current_stock_value == null ? null : Number(r.current_stock_value),
      averageInventoryQuantity:
        r.average_inventory_quantity == null ? null : Number(r.average_inventory_quantity),
      averageInventoryEstimated: Number(r.average_inventory_estimated) === 1,
      inventoryTurnover: r.inventory_turnover == null ? null : Number(r.inventory_turnover),
      daysInventoryOutstanding:
        r.days_inventory_outstanding == null ? null : Number(r.days_inventory_outstanding),
      daysOfSupplyAvailable:
        r.days_of_supply_available == null ? null : Number(r.days_of_supply_available),
      daysOfSupplyStatus: (r.days_of_supply_status as string | null) ?? null,
      turnoverStatus: (r.turnover_status as string | null) ?? null,
      metricScore: r.metric_score == null ? null : Number(r.metric_score),
      cumulativeContributionPercent:
        r.cumulative_contribution_percent == null
          ? null
          : Number(r.cumulative_contribution_percent),
      abcClass: ((r.abc_class as string) ?? "UNCLASSIFIED") as AbcClass,
      xyzClass: ((r.xyz_class as string) ?? "UNCLASSIFIED") as XyzClass,
      abcXyz: String(r.abc_xyz ?? "UNCLASSIFIED"),
      lifecycleFlag: ((r.life2 as string) ??
        (r.lifecycle_flag as string) ??
        "ACTIVE") as LifecycleFlag,
      dataQuality: ((r.dq2 as string) ?? (r.data_quality as string) ?? "UNKNOWN") as DataQuality,
      recommendations: alertsByProduct.get(Number(r.product_id)) ?? [],
    }));

    if (filter.abcClass) items = items.filter((i) => i.abcClass === filter.abcClass);
    if (filter.xyzClass) items = items.filter((i) => i.xyzClass === filter.xyzClass);
    if (filter.lifecycle) items = items.filter((i) => i.lifecycleFlag === filter.lifecycle);
    if (filter.dataQuality) items = items.filter((i) => i.dataQuality === filter.dataQuality);
    if (filter.noMovement) {
      items = items.filter(
        (i) => i.netOutboundQuantity === 0 && (i.daysSinceLastOutbound == null || i.daysSinceLastOutbound > 0),
      );
    }

    const total = items.length;
    const start = (page - 1) * pageSize;
    return { items: items.slice(start, start + pageSize), total, page, pageSize };
  }

  listAlerts(runId: number) {
    return this.db
      .prepare(
        `SELECT * FROM inventory_structure_alerts WHERE run_id = ? ORDER BY id`,
      )
      .all(runId) as Array<Record<string, unknown>>;
  }

  exportCsv(filter: AbcAnalysisFilter): string {
    const page = this.listProductMetrics({ ...filter, page: 1, pageSize: 100_000 });
    const headers = [
      "sku",
      "name",
      "warehouse_id",
      "abc",
      "xyz",
      "abc_xyz",
      "on_hand",
      "available",
      "net_outbound",
      "outbound_shipments",
      "active_days",
      "avg_daily_outbound",
      "days_of_supply",
      "dos_status",
      "turnover",
      "dio",
      "turnover_status",
      "weighted_age",
      "data_quality",
      "lifecycle",
    ];
    const lines = [headers.map(escapeCsvField).join(",")];
    for (const r of page.items) {
      lines.push(
        [
          r.productReference,
          r.productName,
          r.warehouseId,
          r.abcClass,
          r.xyzClass,
          r.abcXyz,
          r.currentOnHand,
          r.availableQuantity,
          r.netOutboundQuantity,
          r.outboundShipmentCount,
          r.outboundActiveDays,
          r.averageDailyOutbound,
          r.daysOfSupplyAvailable,
          r.daysOfSupplyStatus,
          r.inventoryTurnover,
          r.daysInventoryOutstanding,
          r.turnoverStatus,
          r.inventoryAgeWeightedAverage,
          r.dataQuality,
          r.lifecycleFlag,
        ]
          .map((v) => escapeCsvField(v as string | number | null | undefined))
          .join(","),
      );
    }
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  // --- internals ---

  private hasAnyReliableCost(warehouseId: number): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS ok FROM inventory_aging_layers l
         JOIN locations loc ON loc.id = l.location_id
         WHERE loc.warehouse_id = ? AND l.unit_cost IS NOT NULL AND l.remaining_quantity > 0
         LIMIT 1`,
      )
      .get(warehouseId) as { ok: number } | undefined;
    return !!row;
  }

  private collectMetrics(
    policy: AbcPolicy,
    periodStart: string,
    periodEnd: string,
  ): InternalMetric[] {
    const periodDays = Math.max(
      1,
      Math.round((Date.parse(periodEnd) - Date.parse(periodStart)) / 86_400_000),
    );

    const products = this.db
      .prepare(
        `SELECT DISTINCT p.id, p.reference, p.name, p.is_active
         FROM products p
         WHERE EXISTS (
           SELECT 1 FROM product_locations pl
           JOIN locations l ON l.id = pl.location_id
           WHERE pl.product_id = p.id AND l.warehouse_id = ? AND pl.quantity > 0
         )
         OR EXISTS (
           SELECT 1 FROM inventory_transactions t
           JOIN locations l ON l.id = t.location_id
           WHERE t.product_id = p.id AND l.warehouse_id = ?
             AND t.transaction_type = 'outbound_shipment'
             AND t.created_at >= ? AND t.created_at <= ?
         )`,
      )
      .all(policy.warehouseId, policy.warehouseId, periodStart, periodEnd) as Array<{
      id: number;
      reference: string;
      name: string;
      is_active: number;
    }>;

    const metrics: InternalMetric[] = [];
    for (const p of products) {
      const stock = this.db
        .prepare(
          `SELECT COALESCE(SUM(pl.quantity), 0) AS qty
           FROM product_locations pl
           JOIN locations l ON l.id = pl.location_id
           WHERE pl.product_id = ? AND l.warehouse_id = ?`,
        )
        .get(p.id, policy.warehouseId) as { qty: number };

      const reserved = this.db
        .prepare(
          `SELECT COALESCE(SUM(r.active_quantity), 0) AS qty
           FROM inventory_reservations r
           JOIN locations l ON l.id = r.location_id
           WHERE r.product_id = ? AND l.warehouse_id = ?
             AND r.status = 'active'`,
        )
        .get(p.id, policy.warehouseId) as { qty: number };

      const onHand = Number(stock.qty);
      const reservedQty = Number(reserved.qty);
      const available = Math.max(0, onHand - reservedQty);

      // HIGH: confirmed outbound_shipment txs (excludes draft/cancelled by not existing)
      const shipAgg = this.db
        .prepare(
          `SELECT
             COALESCE(SUM(ABS(t.quantity_delta)), 0) AS qty,
             COUNT(*) AS tx_count,
             COUNT(DISTINCT date(t.created_at)) AS active_days,
             COUNT(DISTINCT t.source_id) AS shipment_count,
             MAX(t.created_at) AS last_out
           FROM inventory_transactions t
           JOIN locations l ON l.id = t.location_id
           WHERE t.product_id = ? AND l.warehouse_id = ?
             AND t.transaction_type = 'outbound_shipment'
             AND t.quantity_delta < 0
             AND t.created_at >= ? AND t.created_at <= ?`,
        )
        .get(p.id, policy.warehouseId, periodStart, periodEnd) as {
        qty: number;
        tx_count: number;
        active_days: number;
        shipment_count: number;
        last_out: string | null;
      };

      const orderCount = this.db
        .prepare(
          `SELECT COUNT(DISTINCT t.source_ref) AS c
           FROM inventory_transactions t
           JOIN locations l ON l.id = t.location_id
           WHERE t.product_id = ? AND l.warehouse_id = ?
             AND t.transaction_type = 'outbound_shipment'
             AND t.created_at >= ? AND t.created_at <= ?`,
        )
        .get(p.id, policy.warehouseId, periodStart, periodEnd) as { c: number };

      // Opening estimate: reconstruct from current + reverse period deltas (estimated)
      const periodDelta = this.db
        .prepare(
          `SELECT COALESCE(SUM(t.quantity_delta), 0) AS d
           FROM inventory_transactions t
           JOIN locations l ON l.id = t.location_id
           WHERE t.product_id = ? AND l.warehouse_id = ?
             AND t.created_at >= ? AND t.created_at <= ?`,
        )
        .get(p.id, policy.warehouseId, periodStart, periodEnd) as { d: number };
      const opening = Math.max(0, onHand - Number(periodDelta.d));
      const avgInv = (opening + onHand) / 2;

      const outboundQty = Number(shipAgg.qty);
      const netOutbound = outboundQty; // returns/reversals not formal yet
      const avgDaily = outboundQty / periodDays;

      let inventoryTurnover: number | null = null;
      let dio: number | null = null;
      let turnoverStatus: string | null = "ESTIMATED";
      if (avgInv > 0 && netOutbound > 0) {
        inventoryTurnover = netOutbound / avgInv;
        dio = periodDays / inventoryTurnover;
      } else if (netOutbound === 0) {
        inventoryTurnover = 0;
        dio = null;
        turnoverStatus = "NO_TURNOVER";
      }

      let dosAvail: number | null = null;
      let dosTotal: number | null = null;
      let dosStatus: string | null = "OK";
      if (avgDaily <= 0) {
        dosStatus = onHand <= 0 ? "ZERO_STOCK" : "NO_DEMAND";
        dosAvail = null;
        dosTotal = null;
      } else {
        dosAvail = available / avgDaily;
        dosTotal = onHand / avgDaily;
      }

      // Aging reuse
      const agingPage = this.aging.listRelationMetrics({
        warehouseId: policy.warehouseId,
        productId: p.id,
        page: 1,
        pageSize: 500,
        asOf: periodEnd,
      });
      let weightedAge: number | null = null;
      let oldest: number | null = null;
      let youngest: number | null = null;
      let lastIn: string | null = null;
      let lastMove: string | null = null;
      let daysSinceMove: number | null = null;
      let costSum = 0;
      let costQty = 0;
      for (const rel of agingPage.items) {
        if (rel.weightedAverageAgeDays != null) {
          weightedAge =
            weightedAge == null
              ? rel.weightedAverageAgeDays
              : (weightedAge + rel.weightedAverageAgeDays) / 2;
        }
        if (rel.oldestStockAgeDays != null) {
          oldest = oldest == null ? rel.oldestStockAgeDays : Math.max(oldest, rel.oldestStockAgeDays);
        }
        if (rel.youngestStockAgeDays != null) {
          youngest =
            youngest == null ? rel.youngestStockAgeDays : Math.min(youngest, rel.youngestStockAgeDays);
        }
        if (rel.lastInboundAt && (!lastIn || rel.lastInboundAt > lastIn)) lastIn = rel.lastInboundAt;
        if (rel.lastMovementAt && (!lastMove || rel.lastMovementAt > lastMove)) {
          lastMove = rel.lastMovementAt;
        }
        if (rel.daysSinceLastMovement != null) {
          daysSinceMove =
            daysSinceMove == null
              ? rel.daysSinceLastMovement
              : Math.min(daysSinceMove, rel.daysSinceLastMovement);
        }
        if (rel.stockValue != null) {
          costSum += rel.stockValue;
          costQty += rel.currentQuantity;
        }
      }

      const unitCost = costQty > 0 ? costSum / costQty : null;
      const stockValue = unitCost != null ? unitCost * onHand : null;

      // Weekly demand buckets (Europe/Rome)
      const txDays = this.db
        .prepare(
          `SELECT t.created_at, ABS(t.quantity_delta) AS q
           FROM inventory_transactions t
           JOIN locations l ON l.id = t.location_id
           WHERE t.product_id = ? AND l.warehouse_id = ?
             AND t.transaction_type = 'outbound_shipment'
             AND t.quantity_delta < 0
             AND t.created_at >= ? AND t.created_at <= ?`,
        )
        .all(p.id, policy.warehouseId, periodStart, periodEnd) as Array<{
        created_at: string;
        q: number;
      }>;
      const weekMap = new Map<string, number>();
      for (const t of txDays) {
        const day = toZonedDateKey(t.created_at, policy.timezone);
        const week = day.slice(0, 8) + String(Math.ceil(Number(day.slice(8, 10)) / 7)).padStart(2, "0");
        weekMap.set(week, (weekMap.get(week) ?? 0) + Number(t.q));
      }
      const weeklyDemands = [...weekMap.values()];
      const { cv } = meanStdCv(weeklyDemands);

      let dataQuality: DataQuality = "HIGH";
      if (shipAgg.tx_count === 0 && onHand > 0) dataQuality = "MEDIUM";
      if (unitCost == null && (policy.classificationMethod === "OUTBOUND_VALUE" ||
        policy.classificationMethod === "CURRENT_STOCK_VALUE" ||
        policy.classificationMethod === "COMPOSITE_SCORE")) {
        dataQuality = dataQuality === "HIGH" ? "MEDIUM" : dataQuality;
      }

      const lastOutboundAt = shipAgg.last_out;
      metrics.push({
        productId: p.id,
        productReference: p.reference,
        productName: p.name,
        isActive: Number(p.is_active) !== 0,
        currentOnHand: onHand,
        reservedQuantity: reservedQty,
        availableQuantity: available,
        outboundQuantityPeriod: outboundQty,
        outboundOrderCount: Number(orderCount.c),
        outboundShipmentCount: Number(shipAgg.shipment_count),
        outboundActiveDays: Number(shipAgg.active_days),
        averageDailyOutbound: avgDaily,
        lastOutboundAt,
        lastInboundAt: lastIn,
        daysSinceLastOutbound: daysBetween(lastOutboundAt, periodEnd),
        daysSinceLastMovement: daysSinceMove ?? daysBetween(lastMove, periodEnd),
        movementTransactionCount: Number(shipAgg.tx_count),
        returnQuantity: 0,
        reversalQuantity: 0,
        netOutboundQuantity: netOutbound,
        inventoryAgeWeightedAverage: weightedAge,
        oldestStockAgeDays: oldest,
        youngestStockAgeDays: youngest,
        unitCost,
        currentStockValue: stockValue,
        averageInventoryQuantity: avgInv,
        averageInventoryEstimated: true,
        inventoryTurnover,
        daysInventoryOutstanding: dio,
        daysOfSupplyAvailable: dosAvail,
        daysOfSupplyTotal: dosTotal,
        daysOfSupplyStatus: dosStatus,
        turnoverStatus,
        metricScore: null,
        cumulativeContributionPercent: null,
        abcClass: "UNCLASSIFIED",
        xyzClass: "UNCLASSIFIED",
        abcXyz: "UNCLASSIFIED",
        lifecycleFlag: "ACTIVE",
        dataQuality,
        weeklyDemands,
        cv,
        recommendations: [],
        changeReason: null,
        previousAbcClass: null,
      });
    }
    return metrics;
  }

  private classifyAbc(metrics: InternalMetric[], policy: AbcPolicy): void {
    const method = policy.classificationMethod;
    const scoreOf = (m: InternalMetric): number | null => {
      switch (method) {
        case "OUTBOUND_QUANTITY":
          return m.netOutboundQuantity;
        case "OUTBOUND_FREQUENCY":
          // Defined as: count of formal outbound shipment documents in period
          return m.outboundShipmentCount;
        case "OUTBOUND_VALUE":
          if (m.unitCost == null) return null;
          return m.netOutboundQuantity * m.unitCost;
        case "CURRENT_STOCK_VALUE":
          return m.currentStockValue;
        case "COMPOSITE_SCORE":
          return null; // filled after normalize
        default:
          return m.netOutboundQuantity;
      }
    };

    if (method === "COMPOSITE_SCORE") {
      const norms = (vals: number[]) => {
        const max = Math.max(...vals, 0);
        return max <= 0 ? vals.map(() => 0) : vals.map((v) => v / max);
      };
      const qN = norms(metrics.map((m) => m.netOutboundQuantity));
      const fN = norms(metrics.map((m) => m.outboundShipmentCount));
      const vN = norms(
        metrics.map((m) =>
          m.unitCost != null ? m.netOutboundQuantity * m.unitCost : 0,
        ),
      );
      metrics.forEach((m, i) => {
        if (
          m.unitCost == null &&
          policy.metricWeightValue > 0 &&
          policy.metricWeightQuantity + policy.metricWeightFrequency <= 0
        ) {
          m.metricScore = null;
          m.dataQuality = "LOW";
          return;
        }
        m.metricScore =
          qN[i]! * policy.metricWeightQuantity +
          fN[i]! * policy.metricWeightFrequency +
          vN[i]! * policy.metricWeightValue;
      });
    } else {
      for (const m of metrics) {
        m.metricScore = scoreOf(m);
        if (
          (method === "OUTBOUND_VALUE" || method === "CURRENT_STOCK_VALUE") &&
          m.metricScore == null
        ) {
          m.dataQuality = "LOW";
        }
      }
    }

    const prevMap = new Map<number, string>();
    const prev = this.db
      .prepare(
        `SELECT product_id, abc_class FROM abc_classification_results
         WHERE warehouse_id = ? AND is_current = 1`,
      )
      .all(policy.warehouseId) as Array<{ product_id: number; abc_class: string }>;
    for (const r of prev) prevMap.set(r.product_id, r.abc_class);

    const classifiable = metrics.filter((m) => {
      if (!m.isActive) {
        m.lifecycleFlag = "DISCONTINUED";
        m.abcClass = "UNCLASSIFIED";
        return false;
      }
      if (m.metricScore == null) {
        m.abcClass = "UNCLASSIFIED";
        m.lifecycleFlag = "NO_HISTORY";
        return false;
      }
      if (
        m.movementTransactionCount < policy.minimumTransactionCount &&
        m.netOutboundQuantity <= 0 &&
        m.currentOnHand <= 0
      ) {
        m.abcClass = "UNCLASSIFIED";
        m.lifecycleFlag = "NO_HISTORY";
        return false;
      }
      return true;
    });

    classifiable.sort((a, b) => (b.metricScore ?? 0) - (a.metricScore ?? 0));
    const total = classifiable.reduce((s, m) => s + Math.max(0, m.metricScore ?? 0), 0);
    let cumulative = 0;
    for (const m of classifiable) {
      const score = Math.max(0, m.metricScore ?? 0);
      cumulative += score;
      const pct = total > 0 ? (cumulative / total) * 100 : 100;
      m.cumulativeContributionPercent = pct;
      if (total === 0 || score === 0 && m.netOutboundQuantity === 0) {
        // zero-activity stock still gets C if included
        m.abcClass = "C";
      } else if (pct <= policy.aThresholdPercent) {
        m.abcClass = "A";
      } else if (pct <= policy.bThresholdPercent) {
        m.abcClass = "B";
      } else {
        m.abcClass = "C";
      }
      m.previousAbcClass = prevMap.get(m.productId) ?? null;
      if (m.previousAbcClass && m.previousAbcClass !== m.abcClass) {
        m.changeReason = "demand_or_policy_change";
      }
    }

    for (const m of metrics) {
      if (m.abcClass === "UNCLASSIFIED" && m.currentOnHand > 0 && m.netOutboundQuantity === 0) {
        m.lifecycleFlag = "DORMANT";
      }
    }
  }

  private classifyXyz(metrics: InternalMetric[], policy: AbcPolicy): void {
    for (const m of metrics) {
      if (m.cv == null || m.weeklyDemands.length < 2) {
        m.xyzClass = "UNCLASSIFIED";
      } else if (m.cv <= policy.xyzXMaxCv) {
        m.xyzClass = "X";
      } else if (m.cv <= policy.xyzYMaxCv) {
        m.xyzClass = "Y";
      } else {
        m.xyzClass = "Z";
      }
      m.abcXyz =
        m.abcClass === "UNCLASSIFIED" || m.xyzClass === "UNCLASSIFIED"
          ? "UNCLASSIFIED"
          : `${m.abcClass}${m.xyzClass}`;
    }
  }

  private assignLifecycleAndAlertsHints(
    metrics: InternalMetric[],
    policy: AbcPolicy,
    _periodDays: number,
  ): void {
    for (const m of metrics) {
      if (m.lifecycleFlag === "DISCONTINUED" || m.lifecycleFlag === "NO_HISTORY") continue;
      if (
        m.daysSinceLastOutbound != null &&
        m.daysSinceLastOutbound >= policy.lowMovementOutboundDays
      ) {
        m.lifecycleFlag = "SLOW";
      }
      if (m.daysSinceLastOutbound == null && m.netOutboundQuantity === 0) {
        m.lifecycleFlag = "DORMANT";
      }
      // NEW: created recently — products have created_at
      const created = this.db
        .prepare(`SELECT created_at FROM products WHERE id = ?`)
        .get(m.productId) as { created_at: string } | undefined;
      if (created && daysBetween(created.created_at, new Date().toISOString()) != null) {
        const age = daysBetween(created.created_at, new Date().toISOString())!;
        if (age <= policy.minimumHistoryDays) m.lifecycleFlag = "NEW";
      }
    }
  }

  private buildAlerts(
    metrics: InternalMetric[],
    policy: AbcPolicy,
  ): Array<{
    productId: number | null;
    alertCode: string;
    severity: string;
    recommendationCode: string;
    suggestedAction: string;
    reason: string;
    snapshot: Record<string, unknown>;
  }> {
    const alerts: Array<{
      productId: number | null;
      alertCode: string;
      severity: string;
      recommendationCode: string;
      suggestedAction: string;
      reason: string;
      snapshot: Record<string, unknown>;
    }> = [];

    for (const m of metrics) {
      if (m.abcClass === "A" && m.availableQuantity <= 0) {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_a_out_of_stock",
          severity: "error",
          recommendationCode: "raise_safety_stock",
          suggestedAction: "提高安全库存",
          reason: "A-class SKU has zero available stock",
          snapshot: { abc: m.abcClass, available: m.availableQuantity },
        });
      }
      if (
        m.abcClass === "A" &&
        m.daysOfSupplyAvailable != null &&
        m.daysOfSupplyAvailable < policy.lowDosDays
      ) {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_a_low_days_of_supply",
          severity: "warning",
          recommendationCode: "check_stockout_risk",
          suggestedAction: "检查缺货风险",
          reason: `A-class DOS ${m.daysOfSupplyAvailable} < ${policy.lowDosDays}`,
          snapshot: { dos: m.daysOfSupplyAvailable },
        });
        alerts.push({
          productId: m.productId,
          alertCode: "LOW_STOCK_HIGH_MOVEMENT",
          severity: "warning",
          recommendationCode: "raise_safety_stock",
          suggestedAction: "提高安全库存",
          reason: "Low stock high movement",
          snapshot: { abc: m.abcClass, dos: m.daysOfSupplyAvailable },
        });
      }
      if (
        m.abcClass === "C" &&
        m.daysOfSupplyAvailable != null &&
        m.daysOfSupplyAvailable > policy.highDosDays
      ) {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_c_excess_stock",
          severity: "info",
          recommendationCode: "lower_safety_stock",
          suggestedAction: "降低安全库存",
          reason: "C-class excess days of supply",
          snapshot: { dos: m.daysOfSupplyAvailable },
        });
        alerts.push({
          productId: m.productId,
          alertCode: "HIGH_STOCK_LOW_MOVEMENT",
          severity: "info",
          recommendationCode: "move_to_low_freq_zone",
          suggestedAction: "移至低频储存区",
          reason: "High stock low movement",
          snapshot: { dos: m.daysOfSupplyAvailable, abc: m.abcClass },
        });
      }
      if (m.turnoverStatus === "NO_TURNOVER" && m.currentOnHand > 0) {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_turnover_zero",
          severity: "warning",
          recommendationCode: "review_no_movement",
          suggestedAction: "检查无动销库存",
          reason: "No turnover with on-hand stock",
          snapshot: { onHand: m.currentOnHand },
        });
        alerts.push({
          productId: m.productId,
          alertCode: "abc_no_movement_stock",
          severity: "info",
          recommendationCode: "review_no_movement",
          suggestedAction: "检查无动销库存",
          reason: "No movement stock",
          snapshot: {},
        });
      }
      if (
        m.currentStockValue != null &&
        m.currentStockValue > 0 &&
        (m.oldestStockAgeDays ?? 0) >= 180
      ) {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_high_value_aged_stock",
          severity: "warning",
          recommendationCode: "clear_aged_stock",
          suggestedAction: "优先清理旧库存",
          reason: "High value aged stock",
          snapshot: { value: m.currentStockValue, age: m.oldestStockAgeDays },
        });
      }
      if (m.dataQuality === "LOW" || m.dataQuality === "UNKNOWN") {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_data_incomplete",
          severity: "info",
          recommendationCode: "check_data_quality",
          suggestedAction: "检查数据完整性",
          reason: `Data quality ${m.dataQuality}`,
          snapshot: { dataQuality: m.dataQuality },
        });
      }
      if (m.unitCost == null) {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_cost_unavailable",
          severity: "info",
          recommendationCode: "check_data_quality",
          suggestedAction: "检查数据完整性",
          reason: "Unit cost unavailable — not treated as zero",
          snapshot: {},
        });
      }
      if (m.xyzClass === "UNCLASSIFIED") {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_xyz_unclassified",
          severity: "info",
          recommendationCode: "check_data_quality",
          suggestedAction: "检查数据完整性",
          reason: "XYZ unclassified (insufficient history or zero mean)",
          snapshot: { cv: m.cv },
        });
      }
      if (
        m.previousAbcClass &&
        m.abcClass !== "UNCLASSIFIED" &&
        m.previousAbcClass !== m.abcClass &&
        ((m.previousAbcClass === "A" && m.abcClass === "C") ||
          (m.previousAbcClass === "C" && m.abcClass === "A"))
      ) {
        alerts.push({
          productId: m.productId,
          alertCode: "abc_classification_changed_significantly",
          severity: "warning",
          recommendationCode: "review_classification_change",
          suggestedAction: "检查分类变化",
          reason: `${m.previousAbcClass} → ${m.abcClass}`,
          snapshot: { from: m.previousAbcClass, to: m.abcClass },
        });
      }
    }
    return alerts;
  }

  private persistMetrics(
    runId: number,
    warehouseId: number,
    metrics: InternalMetric[],
    now: string,
  ): void {
    const ins = this.db.prepare(
      `INSERT INTO abc_product_metrics (
         run_id, warehouse_id, product_id, current_on_hand, available_quantity, reserved_quantity,
         outbound_quantity_period, outbound_order_count, outbound_shipment_count, outbound_active_days,
         average_daily_outbound, average_weekly_outbound, average_monthly_outbound,
         last_outbound_at, last_inbound_at, days_since_last_outbound, days_since_last_movement,
         movement_transaction_count, return_quantity, reversal_quantity, net_outbound_quantity,
         inventory_age_weighted_average, oldest_stock_age_days, youngest_stock_age_days,
         unit_cost, current_stock_value, average_inventory_quantity, average_inventory_value,
         cost_of_goods_moved, average_inventory_estimated, inventory_turnover,
         days_inventory_outstanding, days_of_supply_available, days_of_supply_total,
         days_of_supply_status, turnover_status, metric_score, cumulative_contribution_percent,
         data_quality, source_coverage, lifecycle_flag, created_at
       ) VALUES (
         ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
       )`,
    );
    for (const m of metrics) {
      ins.run(
        runId,
        warehouseId,
        m.productId,
        m.currentOnHand,
        m.availableQuantity,
        m.reservedQuantity,
        m.outboundQuantityPeriod,
        m.outboundOrderCount,
        m.outboundShipmentCount,
        m.outboundActiveDays,
        m.averageDailyOutbound,
        m.averageDailyOutbound != null ? m.averageDailyOutbound * 7 : null,
        m.averageDailyOutbound != null ? m.averageDailyOutbound * 30 : null,
        m.lastOutboundAt,
        m.lastInboundAt,
        m.daysSinceLastOutbound,
        m.daysSinceLastMovement,
        m.movementTransactionCount,
        m.returnQuantity,
        m.reversalQuantity,
        m.netOutboundQuantity,
        m.inventoryAgeWeightedAverage,
        m.oldestStockAgeDays,
        m.youngestStockAgeDays,
        m.unitCost,
        m.currentStockValue,
        m.averageInventoryQuantity,
        m.unitCost != null && m.averageInventoryQuantity != null
          ? m.unitCost * m.averageInventoryQuantity
          : null,
        m.unitCost != null ? m.unitCost * m.netOutboundQuantity : null,
        m.averageInventoryEstimated ? 1 : 0,
        m.inventoryTurnover,
        m.daysInventoryOutstanding,
        m.daysOfSupplyAvailable,
        m.daysOfSupplyTotal,
        m.daysOfSupplyStatus,
        m.turnoverStatus,
        m.metricScore,
        m.cumulativeContributionPercent,
        m.dataQuality,
        m.dataQuality === "HIGH" ? 1 : m.dataQuality === "MEDIUM" ? 0.7 : 0.3,
        m.lifecycleFlag,
        now,
      );
    }
  }

  private persistDemand(
    runId: number,
    warehouseId: number,
    metrics: InternalMetric[],
    now: string,
  ): void {
    const ins = this.db.prepare(
      `INSERT INTO demand_variability_snapshots (
         run_id, warehouse_id, product_id, bucket_grain, bucket_count,
         mean_demand, stddev_demand, cv, xyz_class, created_at
       ) VALUES (?, ?, ?, 'weekly', ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of metrics) {
      const { mean, stddev, cv } = meanStdCv(m.weeklyDemands);
      ins.run(
        runId,
        warehouseId,
        m.productId,
        m.weeklyDemands.length,
        mean,
        stddev,
        cv,
        m.xyzClass,
        now,
      );
    }
  }

  private persistTurnoverSnapshot(
    runId: number,
    warehouseId: number,
    bounds: { periodStart: string; periodEnd: string },
    metrics: InternalMetric[],
    dataQuality: DataQuality,
    now: string,
  ): void {
    const withStock = metrics.filter((m) => m.currentOnHand > 0).length;
    const withOut = metrics.filter((m) => m.netOutboundQuantity > 0).length;
    const turnovers = metrics
      .map((m) => m.inventoryTurnover)
      .filter((v): v is number => v != null && v > 0);
    const dios = metrics
      .map((m) => m.daysInventoryOutstanding)
      .filter((v): v is number => v != null);
    const avgTurn =
      turnovers.length > 0 ? turnovers.reduce((a, b) => a + b, 0) / turnovers.length : null;
    const avgDio = dios.length > 0 ? dios.reduce((a, b) => a + b, 0) / dios.length : null;
    const noTurn = metrics.filter((m) => m.turnoverStatus === "NO_TURNOVER").length;
    const qtyOut = metrics.reduce((s, m) => s + m.netOutboundQuantity, 0);
    const qtyAvg = metrics.reduce((s, m) => s + (m.averageInventoryQuantity ?? 0), 0);

    this.db
      .prepare(
        `INSERT INTO turnover_snapshots (
           run_id, warehouse_id, period_start, period_end, sku_with_stock, sku_with_outbound,
           sell_through_sku_rate, sell_through_qty_rate, avg_inventory_turnover,
           avg_days_inventory_outstanding, no_turnover_sku_count, average_inventory_method,
           data_quality, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'opening_closing_estimated', ?, ?)`,
      )
      .run(
        runId,
        warehouseId,
        bounds.periodStart,
        bounds.periodEnd,
        withStock,
        withOut,
        withStock > 0 ? withOut / withStock : null,
        qtyAvg > 0 ? qtyOut / qtyAvg : null,
        avgTurn,
        avgDio,
        noTurn,
        dataQuality,
        now,
      );
  }

  private persistAlerts(
    runId: number,
    warehouseId: number,
    alerts: Array<{
      productId: number | null;
      alertCode: string;
      severity: string;
      recommendationCode: string;
      suggestedAction: string;
      reason: string;
      snapshot: Record<string, unknown>;
    }>,
    now: string,
  ): void {
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO inventory_structure_alerts (
         run_id, warehouse_id, product_id, alert_code, severity, recommendation_code,
         suggested_action, reason, metric_snapshot_json, generated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const a of alerts) {
      ins.run(
        runId,
        warehouseId,
        a.productId,
        a.alertCode,
        a.severity,
        a.recommendationCode,
        a.suggestedAction,
        a.reason,
        JSON.stringify(a.snapshot),
        now,
      );
    }
  }

  private publishClassifications(
    runId: number,
    warehouseId: number,
    metrics: InternalMetric[],
    version: number,
    now: string,
  ): void {
    this.db
      .prepare(
        `UPDATE abc_classification_results
         SET is_current = 0, valid_to = ?
         WHERE warehouse_id = ? AND is_current = 1`,
      )
      .run(now, warehouseId);

    const ins = this.db.prepare(
      `INSERT INTO abc_classification_results (
         run_id, warehouse_id, product_id, classification_version,
         abc_class, xyz_class, abc_xyz, lifecycle_flag, metric_score,
         cumulative_contribution_percent, previous_abc_class, change_reason,
         data_quality, valid_from, valid_to, calculated_at, is_current, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?)`,
    );
    for (const m of metrics) {
      ins.run(
        runId,
        warehouseId,
        m.productId,
        version,
        m.abcClass,
        m.xyzClass,
        m.abcXyz,
        m.lifecycleFlag,
        m.metricScore,
        m.cumulativeContributionPercent,
        m.previousAbcClass,
        m.changeReason,
        m.dataQuality,
        now,
        now,
        now,
      );
    }
  }

  /** Preview also stores non-current classification rows for UI. */
  persistPreviewClassifications(
    runId: number,
    warehouseId: number,
    metrics: InternalMetric[],
    now: string,
  ): void {
    const ins = this.db.prepare(
      `INSERT INTO abc_classification_results (
         run_id, warehouse_id, product_id, classification_version,
         abc_class, xyz_class, abc_xyz, lifecycle_flag, metric_score,
         cumulative_contribution_percent, previous_abc_class, change_reason,
         data_quality, valid_from, valid_to, calculated_at, is_current, created_at
       ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, ?)`,
    );
    for (const m of metrics) {
      ins.run(
        runId,
        warehouseId,
        m.productId,
        m.abcClass,
        m.xyzClass,
        m.abcXyz,
        m.lifecycleFlag,
        m.metricScore,
        m.cumulativeContributionPercent,
        m.previousAbcClass,
        m.changeReason,
        m.dataQuality,
        now,
        now,
        now,
      );
    }
  }

  private rollupQuality(metrics: InternalMetric[]): DataQuality {
    if (metrics.length === 0) return "UNKNOWN";
    const ranks: Record<DataQuality, number> = {
      HIGH: 4,
      MEDIUM: 3,
      LOW: 2,
      UNKNOWN: 1,
    };
    let min = 4;
    for (const m of metrics) min = Math.min(min, ranks[m.dataQuality]);
    return (Object.keys(ranks) as DataQuality[]).find((k) => ranks[k] === min) ?? "UNKNOWN";
  }

  private computePayloadHash(input: unknown): string {
    return createHash("sha256").update(JSON.stringify(input)).digest("hex");
  }

  private nextRunNo(nowIso: string): string {
    const day = nowIso.slice(0, 10).replace(/-/g, "");
    const row = this.db
      .prepare(`SELECT last_seq FROM abc_run_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (row?.last_seq ?? 0) + 1;
    if (row) {
      this.db.prepare(`UPDATE abc_run_sequences SET last_seq = ? WHERE day = ?`).run(next, day);
    } else {
      this.db
        .prepare(`INSERT INTO abc_run_sequences (day, last_seq) VALUES (?, ?)`)
        .run(day, next);
    }
    return `ABC-${day}-${String(next).padStart(4, "0")}`;
  }

  private nextClassificationVersion(warehouseId: number): number {
    const row = this.db
      .prepare(
        `SELECT last_seq FROM abc_classification_version_sequences WHERE warehouse_id = ?`,
      )
      .get(warehouseId) as { last_seq: number } | undefined;
    const next = (row?.last_seq ?? 0) + 1;
    if (row) {
      this.db
        .prepare(
          `UPDATE abc_classification_version_sequences SET last_seq = ? WHERE warehouse_id = ?`,
        )
        .run(next, warehouseId);
    } else {
      this.db
        .prepare(
          `INSERT INTO abc_classification_version_sequences (warehouse_id, last_seq) VALUES (?, ?)`,
        )
        .run(warehouseId, next);
    }
    return next;
  }
}
