import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError } from "../../db/validation.js";
import {
  AUDIT_RULE_IDS,
  isGlobalProductAuditRule,
  MAX_AUDIT_ISSUES,
  type AuditRuleId,
} from "./auditConstants.js";
import { AUDIT_RULE_BY_ID, AUDIT_RULES } from "./auditRules.js";
import type {
  AuditIssue,
  RunWarehouseAuditInput,
  WarehouseAuditResult,
} from "./auditTypes.js";

function isAuditRuleId(value: string): value is AuditRuleId {
  return (AUDIT_RULE_IDS as readonly string[]).includes(value);
}

function createRunId(): string {
  return `audit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Read-only warehouse data audit. Never mutates business tables.
 */
export class WarehouseAuditService {
  constructor(private readonly db: SqliteDatabase) {}

  listRuleIds(): AuditRuleId[] {
    return AUDIT_RULES.map((r) => r.id);
  }

  run(rawInput: unknown): WarehouseAuditResult {
    const input = this.parseInput(rawInput);
    const startedAt = new Date();
    const runId = createRunId();
    const issues: AuditIssue[] = [];
    let truncated = false;
    let seq = 0;

    const scope =
      input.warehouseId !== undefined ? "single_warehouse" : "all_warehouses";

    const skippedRuleIds: AuditRuleId[] = [];
    const checkedRuleIds: AuditRuleId[] = [];
    for (const ruleId of input.ruleIds) {
      if (scope === "single_warehouse" && isGlobalProductAuditRule(ruleId)) {
        skippedRuleIds.push(ruleId);
      } else {
        checkedRuleIds.push(ruleId);
      }
    }

    if (checkedRuleIds.length === 0) {
      throw new ValidationError(
        "所选规则均为全局产品主数据规则，无法在单仓库检查中运行。请运行“全部仓库”检查，或选择可归属仓库的规则。",
      );
    }

    const emit = (issue: AuditIssue): boolean => {
      if (issues.length >= MAX_AUDIT_ISSUES) {
        truncated = true;
        return false;
      }
      issues.push(issue);
      if (issues.length >= MAX_AUDIT_ISSUES) {
        truncated = true;
        return false;
      }
      return true;
    };

    const nextIssueId = (ruleId: AuditRuleId, suffix: string): string => {
      seq += 1;
      return `${runId}-${ruleId}-${suffix}-${seq}`;
    };

    const ctx = {
      db: this.db,
      warehouseId: input.warehouseId ?? null,
      emit,
      nextIssueId,
    };

    for (const ruleId of checkedRuleIds) {
      if (truncated) break;
      const rule = AUDIT_RULE_BY_ID.get(ruleId);
      if (!rule) {
        throw new ValidationError(`unknown audit rule: ${ruleId}`);
      }
      rule.run(ctx);
    }

    const completedAt = new Date();
    const summary = {
      totalIssues: issues.length,
      critical: issues.filter((i) => i.severity === "critical").length,
      error: issues.filter((i) => i.severity === "error").length,
      warning: issues.filter((i) => i.severity === "warning").length,
      info: issues.filter((i) => i.severity === "info").length,
      truncated,
      maxIssues: MAX_AUDIT_ISSUES,
    };

    const result: WarehouseAuditResult = {
      runId,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      durationMs: completedAt.getTime() - startedAt.getTime(),
      scope,
      checkedRuleIds,
      skippedRuleIds,
      summary,
      issues,
    };
    if (input.warehouseId !== undefined) {
      result.warehouseId = input.warehouseId;
    }
    return result;
  }

  private parseInput(rawInput: unknown): {
    warehouseId?: number;
    ruleIds: AuditRuleId[];
  } {
    if (rawInput === null || rawInput === undefined) {
      return { ruleIds: [...AUDIT_RULE_IDS] };
    }
    if (typeof rawInput !== "object" || Array.isArray(rawInput)) {
      throw new ValidationError("audit input must be an object");
    }
    const input = rawInput as Record<string, unknown>;

    let warehouseId: number | undefined;
    if (input.warehouseId !== undefined && input.warehouseId !== null) {
      if (
        typeof input.warehouseId !== "number" ||
        !Number.isInteger(input.warehouseId) ||
        input.warehouseId < 1
      ) {
        throw new ValidationError("warehouseId must be a positive integer");
      }
      warehouseId = input.warehouseId;
      const exists = this.db
        .prepare("SELECT id FROM warehouses WHERE id = ?")
        .get(warehouseId) as { id: number } | undefined;
      if (!exists) {
        throw new NotFoundError(`warehouse not found: ${warehouseId}`);
      }
    }

    let ruleIds: AuditRuleId[];
    if (input.ruleIds === undefined || input.ruleIds === null) {
      ruleIds = [...AUDIT_RULE_IDS];
    } else {
      if (!Array.isArray(input.ruleIds) || input.ruleIds.length === 0) {
        throw new ValidationError("ruleIds must be a non-empty array");
      }
      ruleIds = [];
      for (const id of input.ruleIds) {
        if (typeof id !== "string" || !isAuditRuleId(id)) {
          throw new ValidationError(`unknown audit rule: ${String(id)}`);
        }
        if (!ruleIds.includes(id)) {
          ruleIds.push(id);
        }
      }
    }

    return warehouseId !== undefined ? { warehouseId, ruleIds } : { ruleIds };
  }
}

export type { RunWarehouseAuditInput };
