import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import {
  DEFAULT_APPROVAL_RULES,
  DEFAULT_RECOUNT_RULES,
  DEFAULT_RISK_WEIGHTS,
  type ApprovalRules,
  type ConflictStrategy,
  type CycleCountPolicy,
  type RecountRules,
  type RiskWeights,
} from "./cycleCountTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapPolicy(row: Record<string, unknown>): CycleCountPolicy {
  return {
    id: row.id as number,
    policy_no: row.policy_no as string,
    warehouse_id: (row.warehouse_id as number | null) ?? null,
    name: row.name as string,
    version: row.version as number,
    is_active: row.is_active as number,
    abc_period_a_days: row.abc_period_a_days as number,
    abc_period_b_days: row.abc_period_b_days as number,
    abc_period_c_days: row.abc_period_c_days as number,
    xyz_period_x_days: row.xyz_period_x_days as number,
    xyz_period_y_days: row.xyz_period_y_days as number,
    xyz_period_z_days: row.xyz_period_z_days as number,
    high_value_threshold: (row.high_value_threshold as number | null) ?? null,
    risk_weights: parseJson(row.risk_weights_json as string, DEFAULT_RISK_WEIGHTS),
    recount_rules: parseJson(row.recount_rules_json as string, DEFAULT_RECOUNT_RULES),
    approval_rules: parseJson(row.approval_rules_json as string, DEFAULT_APPROVAL_RULES),
    blind_default: row.blind_default as number,
    conflict_strategy: row.conflict_strategy as ConflictStrategy,
    task_max_sku: row.task_max_sku as number,
    task_max_locations: row.task_max_locations as number,
    recount_require_different_operator: row.recount_require_different_operator as number,
    created_by: (row.created_by as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

export interface SavePolicyInput {
  id?: number;
  warehouseId?: number | null;
  name: string;
  abcPeriodADays?: number;
  abcPeriodBDays?: number;
  abcPeriodCDays?: number;
  xyzPeriodXDays?: number;
  xyzPeriodYDays?: number;
  xyzPeriodZDays?: number;
  highValueThreshold?: number | null;
  riskWeights?: Partial<RiskWeights>;
  recountRules?: Partial<RecountRules>;
  approvalRules?: Partial<ApprovalRules>;
  blindDefault?: boolean;
  conflictStrategy?: ConflictStrategy;
  taskMaxSku?: number;
  taskMaxLocations?: number;
  recountRequireDifferentOperator?: boolean;
  createdBy?: string | null;
}

export class CycleCountPolicyService {
  constructor(private readonly db: SqliteDatabase) {}

  list(warehouseId?: number | null): CycleCountPolicy[] {
    const rows =
      warehouseId == null
        ? (this.db
            .prepare(
              `SELECT * FROM cycle_count_policies WHERE is_active = 1 ORDER BY id DESC`,
            )
            .all() as Record<string, unknown>[])
        : (this.db
            .prepare(
              `SELECT * FROM cycle_count_policies
               WHERE is_active = 1 AND (warehouse_id IS NULL OR warehouse_id = ?)
               ORDER BY CASE WHEN warehouse_id IS NULL THEN 1 ELSE 0 END, id DESC`,
            )
            .all(warehouseId) as Record<string, unknown>[]);
    return rows.map(mapPolicy);
  }

  get(id: number): CycleCountPolicy | null {
    const row = this.db
      .prepare(`SELECT * FROM cycle_count_policies WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapPolicy(row) : null;
  }

  getActiveForWarehouse(warehouseId: number): CycleCountPolicy {
    const row = this.db
      .prepare(
        `SELECT * FROM cycle_count_policies
         WHERE is_active = 1 AND (warehouse_id = ? OR warehouse_id IS NULL)
         ORDER BY CASE WHEN warehouse_id = ? THEN 0 ELSE 1 END, id DESC
         LIMIT 1`,
      )
      .get(warehouseId, warehouseId) as Record<string, unknown> | undefined;
    if (row) return mapPolicy(row);
    return this.save({
      warehouseId,
      name: `Default Cycle Policy WH-${warehouseId}`,
      createdBy: "system",
    });
  }

  save(input: SavePolicyInput): CycleCountPolicy {
    const ts = nowIso();
    const weights = { ...DEFAULT_RISK_WEIGHTS, ...(input.riskWeights ?? {}) };
    const recount = { ...DEFAULT_RECOUNT_RULES, ...(input.recountRules ?? {}) };
    const approval = { ...DEFAULT_APPROVAL_RULES, ...(input.approvalRules ?? {}) };

    if (input.id != null) {
      const existing = this.get(input.id);
      if (!existing) throw new ValidationError("cycle_count_policy_not_found");
      const nextVersion = existing.version + 1;
      this.db
        .prepare(
          `UPDATE cycle_count_policies SET
             name = ?, version = ?,
             abc_period_a_days = ?, abc_period_b_days = ?, abc_period_c_days = ?,
             xyz_period_x_days = ?, xyz_period_y_days = ?, xyz_period_z_days = ?,
             high_value_threshold = ?,
             risk_weights_json = ?, recount_rules_json = ?, approval_rules_json = ?,
             blind_default = ?, conflict_strategy = ?,
             task_max_sku = ?, task_max_locations = ?,
             recount_require_different_operator = ?,
             updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          nextVersion,
          input.abcPeriodADays ?? existing.abc_period_a_days,
          input.abcPeriodBDays ?? existing.abc_period_b_days,
          input.abcPeriodCDays ?? existing.abc_period_c_days,
          input.xyzPeriodXDays ?? existing.xyz_period_x_days,
          input.xyzPeriodYDays ?? existing.xyz_period_y_days,
          input.xyzPeriodZDays ?? existing.xyz_period_z_days,
          input.highValueThreshold !== undefined
            ? input.highValueThreshold
            : existing.high_value_threshold,
          JSON.stringify(weights),
          JSON.stringify(recount),
          JSON.stringify(approval),
          input.blindDefault === undefined
            ? existing.blind_default
            : input.blindDefault
              ? 1
              : 0,
          input.conflictStrategy ?? existing.conflict_strategy,
          input.taskMaxSku ?? existing.task_max_sku,
          input.taskMaxLocations ?? existing.task_max_locations,
          input.recountRequireDifferentOperator === undefined
            ? existing.recount_require_different_operator
            : input.recountRequireDifferentOperator
              ? 1
              : 0,
          ts,
          input.id,
        );
      return this.get(input.id)!;
    }

    const day = dayKey();
    const seqRow = this.db
      .prepare(`SELECT last_seq FROM cycle_count_policy_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (seqRow?.last_seq ?? 0) + 1;
    if (seqRow) {
      this.db
        .prepare(`UPDATE cycle_count_policy_sequences SET last_seq = ? WHERE day = ?`)
        .run(next, day);
    } else {
      this.db
        .prepare(`INSERT INTO cycle_count_policy_sequences (day, last_seq) VALUES (?, ?)`)
        .run(day, next);
    }
    const policyNo = `CCPOL-${day}-${String(next).padStart(6, "0")}`;

    const result = this.db
      .prepare(
        `INSERT INTO cycle_count_policies (
           policy_no, warehouse_id, name, version, is_active,
           abc_period_a_days, abc_period_b_days, abc_period_c_days,
           xyz_period_x_days, xyz_period_y_days, xyz_period_z_days,
           high_value_threshold, risk_weights_json, recount_rules_json, approval_rules_json,
           blind_default, conflict_strategy, task_max_sku, task_max_locations,
           recount_require_different_operator, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        policyNo,
        input.warehouseId ?? null,
        input.name,
        input.abcPeriodADays ?? 30,
        input.abcPeriodBDays ?? 90,
        input.abcPeriodCDays ?? 180,
        input.xyzPeriodXDays ?? 30,
        input.xyzPeriodYDays ?? 90,
        input.xyzPeriodZDays ?? 180,
        input.highValueThreshold ?? null,
        JSON.stringify(weights),
        JSON.stringify(recount),
        JSON.stringify(approval),
        input.blindDefault === false ? 0 : 1,
        input.conflictStrategy ?? "CONFLICT_ON_CHANGE",
        input.taskMaxSku ?? 200,
        input.taskMaxLocations ?? 100,
        input.recountRequireDifferentOperator === false ? 0 : 1,
        input.createdBy ?? null,
        ts,
        ts,
      );

    return this.get(Number(result.lastInsertRowid))!;
  }
}
