import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import { StocktakeService } from "../stocktake/StocktakeService.js";
import { CycleCountPolicyService } from "./CycleCountPolicyService.js";
import { CycleCountRiskService } from "./CycleCountRiskService.js";
import type {
  CycleCountPlan,
  CycleCountTask,
  PlanCandidate,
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

function mapPlan(row: Record<string, unknown>): CycleCountPlan {
  return {
    id: row.id as number,
    plan_no: row.plan_no as string,
    warehouse_id: row.warehouse_id as number,
    policy_id: row.policy_id as number,
    policy_version: row.policy_version as number,
    period_start: row.period_start as string,
    period_end: row.period_end as string,
    status: row.status as CycleCountPlan["status"],
    scope_type: row.scope_type as string,
    planned_item_count: row.planned_item_count as number,
    planned_location_count: row.planned_location_count as number,
    estimated_duration_minutes: (row.estimated_duration_minutes as number | null) ?? null,
    risk_threshold: row.risk_threshold as number,
    created_by: (row.created_by as string | null) ?? null,
    created_at: row.created_at as string,
    published_at: (row.published_at as string | null) ?? null,
  };
}

function mapTask(row: Record<string, unknown>): CycleCountTask {
  return {
    id: row.id as number,
    task_no: row.task_no as string,
    plan_id: row.plan_id as number,
    warehouse_id: row.warehouse_id as number,
    stocktake_order_id: (row.stocktake_order_id as number | null) ?? null,
    count_type: row.count_type as CycleCountTask["count_type"],
    is_blind: row.is_blind as number,
    status: row.status as CycleCountTask["status"],
    zone: (row.zone as string | null) ?? null,
    aisle: (row.aisle as string | null) ?? null,
    priority: row.priority as number,
    estimated_minutes: (row.estimated_minutes as number | null) ?? null,
    item_count: row.item_count as number,
    location_count: row.location_count as number,
    due_at: (row.due_at as string | null) ?? null,
    started_at: (row.started_at as string | null) ?? null,
    completed_at: (row.completed_at as string | null) ?? null,
    parent_task_id: (row.parent_task_id as number | null) ?? null,
  };
}

export interface PlanPreviewInput {
  warehouseId: number;
  policyId?: number;
  periodStart?: string;
  periodEnd?: string;
  riskThreshold?: number;
  limit?: number;
  createdBy?: string | null;
}

export interface PlanPreviewResult {
  policy_id: number;
  policy_version: number;
  candidates: PlanCandidate[];
  planned_item_count: number;
  planned_location_count: number;
  estimated_duration_minutes: number;
  recommended_operator_count: number;
  suggested_due_at: string;
  /** Preview never mutates inventory. */
  inventory_unchanged: true;
}

export interface PlanPublishInput {
  warehouseId: number;
  policyId?: number;
  periodStart?: string;
  periodEnd?: string;
  riskThreshold?: number;
  limit?: number;
  splitBy?: "aisle" | "zone" | "sku_count" | "location_count";
  createdBy?: string | null;
  clientEventId?: string | null;
  isBlind?: boolean;
}

export class CycleCountPlanService {
  private readonly policies: CycleCountPolicyService;
  private readonly risk: CycleCountRiskService;
  private readonly stocktake: StocktakeService;

  constructor(private readonly db: SqliteDatabase) {
    this.policies = new CycleCountPolicyService(db);
    this.risk = new CycleCountRiskService(db);
    this.stocktake = new StocktakeService(db);
  }

  preview(input: PlanPreviewInput): PlanPreviewResult {
    const policy =
      input.policyId != null
        ? this.policies.get(input.policyId)
        : this.policies.getActiveForWarehouse(input.warehouseId);
    if (!policy) throw new ValidationError("cycle_count_policy_not_found");

    const threshold = input.riskThreshold ?? 20;
    const candidates = this.risk.buildCandidates(
      input.warehouseId,
      policy,
      threshold,
      input.limit ?? 10000,
    );
    const locs = new Set(candidates.map((c) => c.location_id));
    const minutes = Math.ceil(
      candidates.reduce((s, c) => s + c.estimated_minutes, 0),
    );
    const ops = Math.max(1, Math.ceil(minutes / 240));
    const due = new Date();
    due.setDate(due.getDate() + 7);

    return {
      policy_id: policy.id,
      policy_version: policy.version,
      candidates,
      planned_item_count: candidates.length,
      planned_location_count: locs.size,
      estimated_duration_minutes: minutes,
      recommended_operator_count: ops,
      suggested_due_at: due.toISOString(),
      inventory_unchanged: true,
    };
  }

  publish(input: PlanPublishInput): {
    plan: CycleCountPlan;
    tasks: CycleCountTask[];
    inventory_unchanged: true;
  } {
    if (input.clientEventId) {
      const existing = this.db
        .prepare(`SELECT id FROM cycle_count_plans WHERE client_event_id = ?`)
        .get(input.clientEventId) as { id: number } | undefined;
      if (existing) {
        const plan = this.getPlan(existing.id)!;
        const tasks = this.listTasks(plan.id);
        return { plan, tasks, inventory_unchanged: true };
      }
    }

    const run = this.db.transaction(() => {
      // 1–2 re-read policy & recompute scope
      const policy =
        input.policyId != null
          ? this.policies.get(input.policyId)
          : this.policies.getActiveForWarehouse(input.warehouseId);
      if (!policy) throw new ValidationError("cycle_count_policy_not_found");

      const wh = this.db
        .prepare(`SELECT id FROM warehouses WHERE id = ?`)
        .get(input.warehouseId) as { id: number } | undefined;
      if (!wh) throw new ValidationError("WAREHOUSE_NOT_FOUND");

      const threshold = input.riskThreshold ?? 20;
      const candidates = this.risk.buildCandidates(
        input.warehouseId,
        policy,
        threshold,
        input.limit ?? 10000,
      );
      if (candidates.length === 0) {
        throw new ValidationError("cycle_count_scope_empty");
      }

      // Active duplicate location check
      const activeLocs = this.db
        .prepare(
          `SELECT DISTINCT ti.location_id
           FROM cycle_count_task_items ti
           JOIN cycle_count_tasks t ON t.id = ti.task_id
           WHERE t.warehouse_id = ?
             AND t.status IN ('pending','assigned','in_progress','pending_review','recount_required','pending_approval','adjustment_pending')`,
        )
        .all(input.warehouseId) as Array<{ location_id: number }>;
      const activeSet = new Set(activeLocs.map((r) => r.location_id));
      const filtered = candidates.filter((c) => !activeSet.has(c.location_id));
      if (filtered.length === 0) {
        throw new ValidationError("cycle_count_active_task_duplicate");
      }

      const ts = nowIso();
      const day = dayKey();
      const seqRow = this.db
        .prepare(`SELECT last_seq FROM cycle_count_plan_sequences WHERE day = ?`)
        .get(day) as { last_seq: number } | undefined;
      const next = (seqRow?.last_seq ?? 0) + 1;
      if (seqRow) {
        this.db
          .prepare(`UPDATE cycle_count_plan_sequences SET last_seq = ? WHERE day = ?`)
          .run(next, day);
      } else {
        this.db
          .prepare(`INSERT INTO cycle_count_plan_sequences (day, last_seq) VALUES (?, ?)`)
          .run(day, next);
      }
      const planNo = `CCPLAN-${day}-${String(next).padStart(6, "0")}`;

      const periodStart = input.periodStart ?? ts.slice(0, 10);
      const periodEnd =
        input.periodEnd ??
        new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      const locs = new Set(filtered.map((c) => c.location_id));
      const minutes = Math.ceil(
        filtered.reduce((s, c) => s + c.estimated_minutes, 0),
      );

      const planIns = this.db
        .prepare(
          `INSERT INTO cycle_count_plans (
             plan_no, warehouse_id, policy_id, policy_version,
             period_start, period_end, status, scope_type,
             planned_item_count, planned_location_count, estimated_duration_minutes,
             risk_threshold, client_event_id, created_by, created_at, published_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'published', 'cycle', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          planNo,
          input.warehouseId,
          policy.id,
          policy.version,
          periodStart,
          periodEnd,
          filtered.length,
          locs.size,
          minutes,
          threshold,
          input.clientEventId ?? null,
          input.createdBy ?? null,
          ts,
          ts,
          ts,
        );
      const planId = Number(planIns.lastInsertRowid);

      const insertItem = this.db.prepare(
        `INSERT INTO cycle_count_plan_items (
           plan_id, product_id, location_id, batch_no, abc_class, xyz_class,
           risk_score, risk_breakdown_json, recommend_reasons_json,
           last_count_at, historical_variance_rate, movement_frequency,
           aging_days, inventory_value, exception_codes_json, estimated_minutes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      const planItemIds: Array<{
        id: number;
        candidate: PlanCandidate;
        aisle: string | null;
        zone: string | null;
      }> = [];

      for (const c of filtered) {
        const loc = this.db
          .prepare(`SELECT aisle, zone FROM locations WHERE id = ?`)
          .get(c.location_id) as { aisle: string | null; zone: string | null };
        const r = insertItem.run(
          planId,
          c.product_id,
          c.location_id,
          c.batch_no,
          c.abc_class,
          c.xyz_class,
          c.risk_score,
          JSON.stringify(c.risk_breakdown),
          JSON.stringify(c.recommend_reasons),
          c.last_count_at,
          c.historical_variance_rate,
          c.movement_frequency,
          c.aging_days,
          c.inventory_value,
          JSON.stringify(c.exception_codes),
          c.estimated_minutes,
        );
        planItemIds.push({
          id: Number(r.lastInsertRowid),
          candidate: c,
          aisle: loc?.aisle ?? null,
          zone: loc?.zone ?? null,
        });
      }

      // Split tasks
      const buckets = new Map<string, typeof planItemIds>();
      const splitBy = input.splitBy ?? "aisle";
      const maxSku = policy.task_max_sku;
      const maxLoc = policy.task_max_locations;

      for (const item of planItemIds) {
        let key = "all";
        if (splitBy === "aisle") key = item.aisle ?? "NA";
        else if (splitBy === "zone") key = item.zone ?? "NA";
        else key = "all";
        const list = buckets.get(key) ?? [];
        list.push(item);
        buckets.set(key, list);
      }

      const tasks: CycleCountTask[] = [];
      const isBlind = input.isBlind ?? policy.blind_default === 1;

      for (const [bucketKey, items] of buckets) {
        // Further split by max sku / locations
        const chunks: (typeof items)[] = [];
        let cur: typeof items = [];
        const locSeen = new Set<number>();
        for (const it of items) {
          if (
            cur.length >= maxSku ||
            (locSeen.size >= maxLoc && !locSeen.has(it.candidate.location_id))
          ) {
            chunks.push(cur);
            cur = [];
            locSeen.clear();
          }
          cur.push(it);
          locSeen.add(it.candidate.location_id);
        }
        if (cur.length) chunks.push(cur);

        for (const chunk of chunks) {
          const tSeqRow = this.db
            .prepare(`SELECT last_seq FROM cycle_count_task_sequences WHERE day = ?`)
            .get(day) as { last_seq: number } | undefined;
          const tNext = (tSeqRow?.last_seq ?? 0) + 1;
          if (tSeqRow) {
            this.db
              .prepare(`UPDATE cycle_count_task_sequences SET last_seq = ? WHERE day = ?`)
              .run(tNext, day);
          } else {
            this.db
              .prepare(
                `INSERT INTO cycle_count_task_sequences (day, last_seq) VALUES (?, ?)`,
              )
              .run(day, tNext);
          }
          const taskNo = `CCTASK-${day}-${String(tNext).padStart(6, "0")}`;
          const locationIds = [...new Set(chunk.map((c) => c.candidate.location_id))];

          // Create stocktake order (ledger SoR) — draft, no inventory change
          const order = this.stocktake.createOrder({
            warehouseId: input.warehouseId,
            scopeType: "locations",
            locationIds,
            remark: `cycle_count:${planNo}:${taskNo}`,
            createdBy: input.createdBy ?? null,
            countMode: "detailed",
            sourceType: "cycle_count_task",
            sourceRef: taskNo,
          });

          const due = new Date();
          due.setDate(due.getDate() + 7);
          const taskIns = this.db
            .prepare(
              `INSERT INTO cycle_count_tasks (
                 task_no, plan_id, warehouse_id, stocktake_order_id, count_type,
                 is_blind, status, zone, aisle, priority, estimated_minutes,
                 item_count, location_count, due_at, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, 50, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              taskNo,
              planId,
              input.warehouseId,
              order.id,
              isBlind ? "BLIND" : "DETAILED",
              isBlind ? 1 : 0,
              splitBy === "zone" ? bucketKey : null,
              splitBy === "aisle" ? bucketKey : null,
              Math.ceil(chunk.reduce((s, c) => s + c.candidate.estimated_minutes, 0)),
              chunk.length,
              locationIds.length,
              due.toISOString(),
              ts,
              ts,
            );
          const taskId = Number(taskIns.lastInsertRowid);

          const insertTi = this.db.prepare(
            `INSERT INTO cycle_count_task_items (
               task_id, plan_item_id, product_id, location_id, batch_no,
               status, risk_score, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
          );
          for (const c of chunk) {
            insertTi.run(
              taskId,
              c.id,
              c.candidate.product_id,
              c.candidate.location_id,
              c.candidate.batch_no,
              c.candidate.risk_score,
              ts,
              ts,
            );
          }

          this.writeEvent({
            eventType: "task_created",
            planId,
            taskId,
            operatorId: input.createdBy ?? null,
            clientEventId: null,
            payload: { taskNo, stocktakeOrderId: order.id, split: bucketKey },
          });

          tasks.push(mapTask(
            this.db
              .prepare(`SELECT * FROM cycle_count_tasks WHERE id = ?`)
              .get(taskId) as Record<string, unknown>,
          ));
        }
      }

      this.writeEvent({
        eventType: "plan_published",
        planId,
        operatorId: input.createdBy ?? null,
        clientEventId: input.clientEventId ?? null,
        payload: { planNo, taskCount: tasks.length, itemCount: filtered.length },
      });

      return { plan: this.getPlan(planId)!, tasks };
    });

    const result = run();
    return { ...result, inventory_unchanged: true };
  }

  getPlan(id: number): CycleCountPlan | null {
    const row = this.db
      .prepare(`SELECT * FROM cycle_count_plans WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapPlan(row) : null;
  }

  listPlans(warehouseId: number, page = 1, pageSize = 50): {
    items: CycleCountPlan[];
    total: number;
  } {
    const total = (
      this.db
        .prepare(`SELECT COUNT(*) AS c FROM cycle_count_plans WHERE warehouse_id = ?`)
        .get(warehouseId) as { c: number }
    ).c;
    const items = (
      this.db
        .prepare(
          `SELECT * FROM cycle_count_plans WHERE warehouse_id = ?
           ORDER BY id DESC LIMIT ? OFFSET ?`,
        )
        .all(warehouseId, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]
    ).map(mapPlan);
    return { items, total };
  }

  listTasks(planId: number): CycleCountTask[] {
    return (
      this.db
        .prepare(`SELECT * FROM cycle_count_tasks WHERE plan_id = ? ORDER BY id`)
        .all(planId) as Record<string, unknown>[]
    ).map(mapTask);
  }

  private writeEvent(input: {
    eventType: string;
    planId?: number | null;
    taskId?: number | null;
    taskItemId?: number | null;
    operatorId?: string | null;
    deviceId?: string | null;
    clientEventId?: string | null;
    payload?: unknown;
  }): void {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(`SELECT id FROM cycle_count_events WHERE client_event_id = ?`)
        .get(input.clientEventId) as { id: number } | undefined;
      if (dup) return;
    }
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO cycle_count_events (
           event_type, plan_id, task_id, task_item_id, operator_id, device_id,
           client_event_id, occurred_at, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventType,
        input.planId ?? null,
        input.taskId ?? null,
        input.taskItemId ?? null,
        input.operatorId ?? null,
        input.deviceId ?? null,
        input.clientEventId ?? null,
        ts,
        JSON.stringify(input.payload ?? {}),
        ts,
      );
  }
}

export { mapTask, mapPlan };
