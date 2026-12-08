import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import type { OpsRuleCode, OpsSeverity } from "./operationsTypes.js";
import { OPS_RULE_CODES } from "./operationsTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(iso = nowIso()): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

const DEFAULT_THRESHOLDS: Record<string, Record<string, number>> = {
  LOW_STOCK: { minRatio: 1.0 },
  BELOW_SAFETY_STOCK: {},
  EXCESS_STOCK: { maxRatio: 1.0 },
  HIGH_DAYS_OF_SUPPLY: { days: 90 },
  PICKING_SHORT_RATE_HIGH: { rate: 0.1 },
  COUNT_ACCURACY_BELOW_TARGET: { rate: 0.95 },
  INVENTORY_ACCURACY_BELOW_TARGET: { rate: 0.95 },
};

export class OperationsPolicyService {
  constructor(private readonly db: SqliteDatabase) {}

  private nextPolicyNo(): string {
    const day = dayStamp();
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO operations_policy_sequences (day, last_seq) VALUES (?, 0)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq AS s FROM operations_policy_sequences WHERE day = ?`)
        .get(day) as { s: number };
      return `OPOL-${day}-${String(row.s).padStart(4, "0")}`;
    })();
  }

  ensureDefaultPolicies(warehouseId: number, createdBy = "system"): number {
    const existing = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM operations_alert_policies
             WHERE warehouse_id = ? AND is_active = 1`,
          )
          .get(warehouseId) as { c: number }
      ).c,
    );
    if (existing > 0) return existing;

    const ts = nowIso();
    const defaults: Array<{
      rule: OpsRuleCode;
      severity: OpsSeverity;
      moduleHint: string;
    }> = [
      { rule: "OUT_OF_STOCK", severity: "critical", moduleHint: "inventory" },
      { rule: "LOW_STOCK", severity: "warning", moduleHint: "inventory" },
      { rule: "BELOW_SAFETY_STOCK", severity: "error", moduleHint: "inventory" },
      { rule: "EXCESS_STOCK", severity: "warning", moduleHint: "inventory" },
      { rule: "NEGATIVE_AVAILABLE_RISK", severity: "critical", moduleHint: "inventory" },
      { rule: "RESERVATION_EXCEEDS_AVAILABLE", severity: "error", moduleHint: "inventory" },
      { rule: "ABC_A_OUT_OF_STOCK", severity: "critical", moduleHint: "abc" },
      { rule: "AGING_OVER_90_DAYS", severity: "warning", moduleHint: "aging" },
      { rule: "AGING_OVER_180_DAYS", severity: "error", moduleHint: "aging" },
      { rule: "EXPIRED_STOCK", severity: "critical", moduleHint: "aging" },
      { rule: "EXPIRING_30_DAYS", severity: "error", moduleHint: "aging" },
      { rule: "LOCATION_CAPACITY_EXCEEDED", severity: "error", moduleHint: "capacity" },
      { rule: "LOCATION_BLOCKED_WITH_STOCK", severity: "warning", moduleHint: "capacity" },
      { rule: "PICKING_TASK_OVERDUE", severity: "warning", moduleHint: "picking" },
      { rule: "PICKING_SHORT_RATE_HIGH", severity: "error", moduleHint: "picking" },
      { rule: "PUTAWAY_TASK_OVERDUE", severity: "warning", moduleHint: "putaway" },
      { rule: "CYCLE_COUNT_OVERDUE", severity: "warning", moduleHint: "cycle_count" },
      { rule: "HIGH_VARIANCE_LOCATION", severity: "error", moduleHint: "cycle_count" },
      { rule: "REPLENISHMENT_REQUIRED", severity: "warning", moduleHint: "replenishment" },
      { rule: "REPLENISHMENT_CRITICAL", severity: "critical", moduleHint: "replenishment" },
      { rule: "PICK_FACE_STOCKOUT_RISK", severity: "error", moduleHint: "replenishment" },
      { rule: "INVENTORY_ACCURACY_BELOW_TARGET", severity: "error", moduleHint: "accuracy" },
      { rule: "UNKNOWN_SOURCE_STOCK_HIGH", severity: "warning", moduleHint: "accuracy" },
    ];

    this.db.transaction(() => {
      const ins = this.db.prepare(
        `INSERT INTO operations_alert_policies (
           policy_no, warehouse_id, policy_code, rule_code, severity, enabled,
           threshold_json, evaluation_period, cooldown_period_seconds, auto_close,
           snooze_max_hours, version, is_active, timezone, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 1, ?, 'on_demand', 0, 1, 168, 1, 1, 'Europe/Rome', ?, ?, ?)`,
      );
      for (const d of defaults) {
        ins.run(
          this.nextPolicyNo(),
          warehouseId,
          `default_${d.rule.toLowerCase()}`,
          d.rule,
          d.severity,
          JSON.stringify(DEFAULT_THRESHOLDS[d.rule] ?? {}),
          createdBy,
          ts,
          ts,
        );
      }
    })();
    return defaults.length;
  }

  listPolicies(warehouseId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT * FROM operations_alert_policies
         WHERE warehouse_id = ? AND is_active = 1
         ORDER BY rule_code, version DESC`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
  }

  getActivePolicyMap(warehouseId: number): Map<string, Record<string, unknown>> {
    this.ensureDefaultPolicies(warehouseId);
    const rows = this.listPolicies(warehouseId);
    const map = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const code = String(row.rule_code);
      if (!map.has(code)) map.set(code, row);
    }
    return map;
  }

  savePolicy(input: {
    warehouseId: number;
    ruleCode: string;
    severity: OpsSeverity;
    enabled?: boolean;
    thresholdJson?: Record<string, unknown>;
    cooldownPeriodSeconds?: number;
    autoClose?: boolean;
    snoozeMaxHours?: number;
    assignmentRule?: string | null;
    createdBy?: string | null;
  }): Record<string, unknown> {
    if (!OPS_RULE_CODES.includes(input.ruleCode as OpsRuleCode)) {
      throw new ValidationError("operations_unknown_rule");
    }
    const ts = nowIso();
    const prev = this.db
      .prepare(
        `SELECT * FROM operations_alert_policies
         WHERE warehouse_id = ? AND rule_code = ? AND is_active = 1
         ORDER BY version DESC LIMIT 1`,
      )
      .get(input.warehouseId, input.ruleCode) as Record<string, unknown> | undefined;

    return this.db.transaction(() => {
      if (prev) {
        this.db
          .prepare(
            `UPDATE operations_alert_policies SET is_active = 0, updated_at = ? WHERE id = ?`,
          )
          .run(ts, prev.id);
      }
      const version = prev ? Number(prev.version) + 1 : 1;
      const r = this.db
        .prepare(
          `INSERT INTO operations_alert_policies (
             policy_no, warehouse_id, policy_code, rule_code, severity, enabled,
             threshold_json, evaluation_period, cooldown_period_seconds, auto_close,
             assignment_rule, snooze_max_hours, version, is_active, timezone,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'on_demand', ?, ?, ?, ?, ?, 1, 'Europe/Rome', ?, ?, ?)`,
        )
        .run(
          this.nextPolicyNo(),
          input.warehouseId,
          `policy_${input.ruleCode.toLowerCase()}`,
          input.ruleCode,
          input.severity,
          input.enabled === false ? 0 : 1,
          JSON.stringify(input.thresholdJson ?? DEFAULT_THRESHOLDS[input.ruleCode] ?? {}),
          input.cooldownPeriodSeconds ?? 0,
          input.autoClose === false ? 0 : 1,
          input.assignmentRule ?? null,
          input.snoozeMaxHours ?? 168,
          version,
          input.createdBy ?? null,
          ts,
          ts,
        );
      return this.db
        .prepare(`SELECT * FROM operations_alert_policies WHERE id = ?`)
        .get(Number(r.lastInsertRowid)) as Record<string, unknown>;
    })();
  }

  policyVersionHash(warehouseId: number): string {
    const rows = this.listPolicies(warehouseId)
      .map((r) => `${r.rule_code}:${r.version}:${r.enabled}:${r.severity}`)
      .sort();
    return createHash("sha256").update(rows.join("|")).digest("hex").slice(0, 16);
  }
}
