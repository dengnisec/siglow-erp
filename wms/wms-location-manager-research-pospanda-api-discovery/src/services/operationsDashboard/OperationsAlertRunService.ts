import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/index.js";
import type { OpsAlertCandidate } from "./operationsTypes.js";
import { OperationsAlertEngine } from "./OperationsAlertEngine.js";
import { OperationsPolicyService } from "./OperationsPolicyService.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(iso = nowIso()): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

function stableInputHash(parts: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export class OperationsAlertRunService {
  private readonly engine: OperationsAlertEngine;
  private readonly policies: OperationsPolicyService;

  constructor(private readonly db: SqliteDatabase) {
    this.engine = new OperationsAlertEngine(db);
    this.policies = new OperationsPolicyService(db);
  }

  private nextRunNo(): string {
    const day = dayStamp();
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO operations_run_sequences (day, last_seq) VALUES (?, 0)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
        )
        .run(day);
      const row = this.db
        .prepare(`SELECT last_seq AS s FROM operations_run_sequences WHERE day = ?`)
        .get(day) as { s: number };
      return `ORUN-${day}-${String(row.s).padStart(4, "0")}`;
    })();
  }

  /** Bulk-allocate alert numbers (avoids per-row sequence savepoints at 100k scale). */
  private allocateAlertNos(count: number): string[] {
    if (count <= 0) return [];
    const day = dayStamp();
    const end = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO operations_alert_sequences (day, last_seq) VALUES (?, ?)
           ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + excluded.last_seq`,
        )
        .run(day, count);
      return (
        this.db
          .prepare(`SELECT last_seq AS s FROM operations_alert_sequences WHERE day = ?`)
          .get(day) as { s: number }
      ).s;
    })();
    const start = end - count + 1;
    const out: string[] = [];
    for (let s = start; s <= end; s += 1) {
      out.push(`OALT-${day}-${String(s).padStart(5, "0")}`);
    }
    return out;
  }

  private buildEvaluation(warehouseId: number): {
    candidates: OpsAlertCandidate[];
    inputHash: string;
    policyVersionHash: string;
    snapshotRevision: string;
  } {
    this.policies.ensureDefaultPolicies(warehouseId);
    const candidates = this.engine.evaluate(warehouseId);
    const policyVersionHash = this.policies.policyVersionHash(warehouseId);
    const snapshotRevision = this.engine.inventorySnapshotRevision(warehouseId);
    const inputHash = stableInputHash({
      warehouseId,
      policyVersionHash,
      snapshotRevision,
      candidateKeys: candidates.map((c) => c.dedupeKey).sort(),
    });
    return { candidates, inputHash, policyVersionHash, snapshotRevision };
  }

  preview(input: {
    warehouseId: number;
    createdBy?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    const ts = nowIso();
    const { candidates, inputHash, policyVersionHash, snapshotRevision } = this.buildEvaluation(
      input.warehouseId,
    );

    const openRows = this.db
      .prepare(
        `SELECT id, dedupe_key, status FROM operations_alerts
         WHERE warehouse_id = ? AND status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
      )
      .all(input.warehouseId) as Array<{ id: number; dedupe_key: string; status: string }>;
    const openMap = new Map(openRows.map((r) => [r.dedupe_key, r]));
    const candKeys = new Set(candidates.map((c) => c.dedupeKey));

    let wouldCreate = 0;
    let wouldUpdate = 0;
    let wouldResolve = 0;
    for (const c of candidates) {
      if (openMap.has(c.dedupeKey)) wouldUpdate += 1;
      else wouldCreate += 1;
    }
    for (const o of openRows) {
      if (!candKeys.has(o.dedupe_key)) wouldResolve += 1;
    }

    const runNo = this.nextRunNo();
    const run = this.db
      .prepare(
        `INSERT INTO operations_alert_runs (
           run_no, warehouse_id, mode, status, policy_version_hash, input_hash,
           evaluation_period, snapshot_revision, created_count, updated_count, resolved_count,
           client_event_id, created_by, created_at, data_quality, summary_json
         ) VALUES (?, ?, 'preview', 'preview', ?, ?, 'on_demand', ?, ?, ?, ?, ?, ?, ?, 'ok', ?)`,
      )
      .run(
        runNo,
        input.warehouseId,
        policyVersionHash,
        inputHash,
        snapshotRevision,
        wouldCreate,
        wouldUpdate,
        wouldResolve,
        input.clientEventId ?? null,
        input.createdBy ?? null,
        ts,
        JSON.stringify({
          sample: candidates.slice(0, 20).map((c) => ({
            rule: c.ruleCode,
            dedupeKey: c.dedupeKey,
            severity: c.severity,
            title: c.title,
          })),
        }),
      );

    return {
      runId: Number(run.lastInsertRowid),
      runNo,
      mode: "preview",
      status: "preview",
      inputHash,
      policyVersionHash,
      snapshotRevision,
      wouldCreate,
      wouldUpdate,
      wouldResolve,
      candidateCount: candidates.length,
      candidates: candidates.slice(0, 200),
      note: "Preview does not publish formal alerts",
    };
  }

  commit(input: {
    warehouseId: number;
    createdBy?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    if (input.clientEventId) {
      const dup = this.db
        .prepare(
          `SELECT * FROM operations_alert_runs
           WHERE warehouse_id = ? AND client_event_id = ? AND mode = 'commit'`,
        )
        .get(input.warehouseId, input.clientEventId) as Record<string, unknown> | undefined;
      if (dup) {
        return {
          runId: dup.id,
          runNo: dup.run_no,
          mode: "commit",
          status: "duplicate",
          duplicate: true,
          inputHash: dup.input_hash,
          createdCount: dup.created_count,
          updatedCount: dup.updated_count,
          resolvedCount: dup.resolved_count,
        };
      }
    }

    const ts = nowIso();
    const { candidates, inputHash, policyVersionHash, snapshotRevision } = this.buildEvaluation(
      input.warehouseId,
    );

    return this.db.transaction(() => {
      const runNo = this.nextRunNo();
      const runIns = this.db
        .prepare(
          `INSERT INTO operations_alert_runs (
             run_no, warehouse_id, mode, status, policy_version_hash, input_hash,
             evaluation_period, snapshot_revision, client_event_id, created_by, created_at,
             committed_at, data_quality
           ) VALUES (?, ?, 'commit', 'committed', ?, ?, 'on_demand', ?, ?, ?, ?, ?, 'ok')`,
        )
        .run(
          runNo,
          input.warehouseId,
          policyVersionHash,
          inputHash,
          snapshotRevision,
          input.clientEventId ?? null,
          input.createdBy ?? null,
          ts,
          ts,
        );
      const runId = Number(runIns.lastInsertRowid);

      let created = 0;
      let updated = 0;
      let resolved = 0;
      let recommendations = 0;
      const seenKeys = new Set<string>();
      const policyMap = this.policies.getActivePolicyMap(input.warehouseId);

      const openRows = this.db
        .prepare(
          `SELECT * FROM operations_alerts
           WHERE warehouse_id = ? AND status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
        )
        .all(input.warehouseId) as Array<Record<string, unknown>>;
      const openByDedupe = new Map(openRows.map((r) => [String(r.dedupe_key), r]));

      const selPrior = this.db.prepare(
        `SELECT * FROM operations_alerts
         WHERE warehouse_id = ? AND dedupe_key = ?
         ORDER BY id DESC LIMIT 1`,
      );
      const updExisting = this.db.prepare(
        `UPDATE operations_alerts SET
           last_seen_at = ?, occurrence_count = occurrence_count + 1,
           current_metric = ?, threshold_metric = ?, evidence_json = ?,
           severity = ?, title = ?, message = ?, last_run_id = ?, updated_at = ?
         WHERE id = ?`,
      );
      const updReopen = this.db.prepare(
        `UPDATE operations_alerts SET
           status = 'reopened', last_seen_at = ?, occurrence_count = occurrence_count + 1,
           current_metric = ?, threshold_metric = ?, evidence_json = ?,
           severity = ?, title = ?, message = ?, last_run_id = ?,
           resolved_at = NULL, closed_at = NULL, close_reason = NULL, updated_at = ?
         WHERE id = ?`,
      );
      const insAlert = this.db.prepare(
        `INSERT INTO operations_alerts (
           alert_no, warehouse_id, rule_code, module, severity, status,
           entity_type, entity_id, scope_key, dedupe_key, title, message,
           current_metric, threshold_metric, metric_unit, evidence_json,
           policy_id, policy_version, first_seen_at, last_seen_at, occurrence_count,
           last_run_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      );

      const toCreate = candidates.filter((c) => !openByDedupe.has(c.dedupeKey)).length;
      const alertNos = this.allocateAlertNos(Math.max(toCreate, 1));
      let alertNoIdx = 0;

      for (const c of candidates) {
        seenKeys.add(c.dedupeKey);
        const existing = openByDedupe.get(c.dedupeKey);

        if (existing) {
          updExisting.run(
            ts,
            c.currentMetric,
            c.thresholdMetric,
            JSON.stringify(c.evidence),
            c.severity,
            c.title,
            c.message,
            runId,
            ts,
            existing.id,
          );
          this.writeEvent(Number(existing.id), runId, "updated", String(existing.status), String(existing.status), {
            occurrenceCount: Number(existing.occurrence_count) + 1,
          }, input.createdBy);
          updated += 1;
          continue;
        }

        // Reopen previously resolved/closed if condition returns
        const prior = selPrior.get(input.warehouseId, c.dedupeKey) as
          | Record<string, unknown>
          | undefined;

        if (prior && ["resolved", "closed", "obsolete"].includes(String(prior.status))) {
          updReopen.run(
            ts,
            c.currentMetric,
            c.thresholdMetric,
            JSON.stringify(c.evidence),
            c.severity,
            c.title,
            c.message,
            runId,
            ts,
            prior.id,
          );
          this.writeEvent(Number(prior.id), runId, "reopened", String(prior.status), "reopened", {}, input.createdBy);
          updated += 1;
          openByDedupe.set(c.dedupeKey, { ...prior, status: "reopened" });
          if (c.recommendation) {
            this.insertRecommendation(runId, Number(prior.id), input.warehouseId, c, ts);
            recommendations += 1;
          }
          continue;
        }

        if (alertNoIdx >= alertNos.length) {
          alertNos.push(...this.allocateAlertNos(Math.max(1024, toCreate - alertNoIdx)));
        }
        const alertNo = alertNos[alertNoIdx++]!;
        const pol = policyMap.get(c.ruleCode);
        const ins = insAlert.run(
          alertNo,
          input.warehouseId,
          c.ruleCode,
          c.module,
          c.severity,
          c.entityType,
          c.entityId,
          c.scopeKey,
          c.dedupeKey,
          c.title,
          c.message,
          c.currentMetric,
          c.thresholdMetric,
          c.metricUnit,
          JSON.stringify(c.evidence),
          pol ? Number(pol.id) : null,
          pol ? Number(pol.version) : null,
          ts,
          ts,
          runId,
          ts,
          ts,
        );
        const alertId = Number(ins.lastInsertRowid);
        this.writeEvent(alertId, runId, "created", null, "open", { rule: c.ruleCode }, input.createdBy);
        created += 1;
        openByDedupe.set(c.dedupeKey, { id: alertId, dedupe_key: c.dedupeKey, status: "open" });
        if (c.recommendation) {
          this.insertRecommendation(runId, alertId, input.warehouseId, c, ts);
          recommendations += 1;
        }
      }

      // Auto-resolve open alerts whose condition disappeared (pre-commit open set only)
      for (const a of openRows) {
        const key = String(a.dedupe_key);
        if (seenKeys.has(key)) continue;
        const pol = this.db
          .prepare(
            `SELECT auto_close FROM operations_alert_policies p
             JOIN operations_alerts al ON al.policy_id = p.id
             WHERE al.id = ?`,
          )
          .get(a.id) as { auto_close: number } | undefined;
        if (pol && Number(pol.auto_close) === 0) continue;
        this.db
          .prepare(
            `UPDATE operations_alerts SET
               status = 'resolved', resolved_at = ?, last_run_id = ?, updated_at = ?,
               close_reason = 'auto_resolved_condition_cleared'
             WHERE id = ?`,
          )
          .run(ts, runId, ts, a.id);
        this.writeEvent(Number(a.id), runId, "auto_resolved", String(a.status), "resolved", {}, input.createdBy);
        resolved += 1;
      }

      // Expire snoozes
      this.db
        .prepare(
          `UPDATE operations_alerts SET status = 'open', snooze_until = NULL, updated_at = ?
           WHERE warehouse_id = ? AND status = 'snoozed'
             AND snooze_until IS NOT NULL AND snooze_until <= ?`,
        )
        .run(ts, input.warehouseId, ts);

      this.db
        .prepare(
          `UPDATE operations_alert_runs SET
             created_count = ?, updated_count = ?, resolved_count = ?, recommendation_count = ?
           WHERE id = ?`,
        )
        .run(created, updated, resolved, recommendations, runId);

      return {
        runId,
        runNo,
        mode: "commit",
        status: "committed",
        duplicate: false,
        inputHash,
        policyVersionHash,
        snapshotRevision,
        createdCount: created,
        updatedCount: updated,
        resolvedCount: resolved,
        recommendationCount: recommendations,
      };
    })();
  }

  private writeEvent(
    alertId: number,
    runId: number | null,
    eventType: string,
    fromStatus: string | null,
    toStatus: string | null,
    payload: Record<string, unknown>,
    actorId?: string | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO operations_alert_events (
           alert_id, run_id, event_type, from_status, to_status, payload_json, actor_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        alertId,
        runId,
        eventType,
        fromStatus,
        toStatus,
        JSON.stringify(payload),
        actorId ?? null,
        nowIso(),
      );
  }

  private insertRecommendation(
    runId: number,
    alertId: number,
    warehouseId: number,
    c: OpsAlertCandidate,
    ts: string,
  ): void {
    if (!c.recommendation) return;
    // Idempotent: skip if same code+alert already open for this run input
    const exists = this.db
      .prepare(
        `SELECT id FROM operations_recommendations
         WHERE alert_id = ? AND recommendation_code = ? AND status = 'open' LIMIT 1`,
      )
      .get(alertId, c.recommendation.code) as { id: number } | undefined;
    if (exists) return;
    this.db
      .prepare(
        `INSERT INTO operations_recommendations (
           recommendation_code, alert_id, warehouse_id, entity_type, entity_id,
           reason, evidence_json, suggested_action, target_module, target_navigation,
           run_id, status, generated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(
        c.recommendation.code,
        alertId,
        warehouseId,
        c.entityType,
        c.entityId,
        c.recommendation.reason,
        JSON.stringify(c.evidence),
        c.recommendation.suggestedAction,
        c.recommendation.targetModule,
        c.recommendation.targetNavigation,
        runId,
        ts,
      );
  }

  listRuns(warehouseId: number, limit = 50): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT * FROM operations_alert_runs WHERE warehouse_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(warehouseId, limit) as Array<Record<string, unknown>>;
  }
}
