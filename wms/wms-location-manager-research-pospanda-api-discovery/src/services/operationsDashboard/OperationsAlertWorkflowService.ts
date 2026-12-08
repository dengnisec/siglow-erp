import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { enrichOperationsAlertRow } from "./operationsAlertEnrichment.js";

function nowIso(): string {
  return new Date().toISOString();
}

export class OperationsAlertWorkflowService {
  constructor(private readonly db: SqliteDatabase) {}

  getAlert(alertId: number): Record<string, unknown> {
    const row = this.db
      .prepare(`SELECT * FROM operations_alerts WHERE id = ?`)
      .get(alertId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("operations_alert_not_found");
    return row;
  }

  listAlertsPage(input: {
    warehouseId: number;
    status?: string | null;
    severity?: string | null;
    ruleCode?: string | null;
    module?: string | null;
    ownerId?: string | null;
    overdueOnly?: boolean;
    text?: string | null;
    limit?: number;
    cursorCreatedAt?: string | null;
    cursorId?: number | null;
  }): { items: Array<Record<string, unknown>>; nextCursor: { createdAt: string; id: number } | null } {
    const limit = Math.min(200, Math.max(1, input.limit ?? 50));
    const clauses = [`warehouse_id = ?`];
    const params: unknown[] = [input.warehouseId];
    if (input.status) {
      clauses.push(`status = ?`);
      params.push(input.status);
    }
    if (input.severity) {
      clauses.push(`severity = ?`);
      params.push(input.severity);
    }
    if (input.ruleCode) {
      clauses.push(`rule_code = ?`);
      params.push(input.ruleCode);
    }
    if (input.module) {
      clauses.push(`module = ?`);
      params.push(input.module);
    }
    if (input.ownerId) {
      clauses.push(`owner_id = ?`);
      params.push(input.ownerId);
    }
    if (input.overdueOnly) {
      clauses.push(`due_at IS NOT NULL AND due_at < ? AND status NOT IN ('resolved','closed','obsolete')`);
      params.push(nowIso());
    }
    if (input.text) {
      clauses.push(`(title LIKE ? OR message LIKE ? OR alert_no LIKE ?)`);
      const q = `%${input.text}%`;
      params.push(q, q, q);
    }
    if (input.cursorCreatedAt != null && input.cursorId != null) {
      clauses.push(`(last_seen_at < ? OR (last_seen_at = ? AND id < ?))`);
      params.push(input.cursorCreatedAt, input.cursorCreatedAt, input.cursorId);
    }
    params.push(limit + 1);
    const items = this.db
      .prepare(
        `SELECT * FROM operations_alerts
         WHERE ${clauses.join(" AND ")}
         ORDER BY last_seen_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    let nextCursor: { createdAt: string; id: number } | null = null;
    if (items.length > limit) {
      const last = items[limit - 1]!;
      nextCursor = { createdAt: String(last.last_seen_at), id: Number(last.id) };
      items.length = limit;
    }
    return {
      items: items.map((row) => enrichOperationsAlertRow(this.db, row)),
      nextCursor,
    };
  }

  alertDetail(alertId: number): Record<string, unknown> {
    const alert = enrichOperationsAlertRow(this.db, this.getAlert(alertId));
    const events = this.db
      .prepare(
        `SELECT * FROM operations_alert_events WHERE alert_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(alertId) as Array<Record<string, unknown>>;
    const assignments = this.db
      .prepare(
        `SELECT * FROM operations_alert_assignments WHERE alert_id = ? ORDER BY created_at DESC`,
      )
      .all(alertId) as Array<Record<string, unknown>>;
    const snoozes = this.db
      .prepare(`SELECT * FROM operations_alert_snoozes WHERE alert_id = ? ORDER BY created_at DESC`)
      .all(alertId) as Array<Record<string, unknown>>;
    const recommendations = this.db
      .prepare(
        `SELECT * FROM operations_recommendations WHERE alert_id = ? ORDER BY generated_at DESC`,
      )
      .all(alertId) as Array<Record<string, unknown>>;
    return { alert, events, assignments, snoozes, recommendations };
  }

  private writeEvent(
    alertId: number,
    eventType: string,
    fromStatus: string | null,
    toStatus: string | null,
    payload: Record<string, unknown>,
    actorId?: string | null,
    clientEventId?: string | null,
  ): void {
    if (clientEventId) {
      const dup = this.db
        .prepare(
          `SELECT id FROM operations_alert_events WHERE alert_id = ? AND client_event_id = ?`,
        )
        .get(alertId, clientEventId) as { id: number } | undefined;
      if (dup) return;
    }
    this.db
      .prepare(
        `INSERT INTO operations_alert_events (
           alert_id, run_id, event_type, from_status, to_status, payload_json, actor_id, client_event_id, created_at
         ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        alertId,
        eventType,
        fromStatus,
        toStatus,
        JSON.stringify(payload),
        actorId ?? null,
        clientEventId ?? null,
        nowIso(),
      );
  }

  acknowledge(input: {
    alertId: number;
    actorId?: string | null;
    note?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    const alert = this.getAlert(input.alertId);
    const from = String(alert.status);
    if (!["open", "reopened"].includes(from)) {
      throw new ValidationError("operations_invalid_status_transition");
    }
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE operations_alerts SET status = 'acknowledged', updated_at = ? WHERE id = ?`,
      )
      .run(ts, input.alertId);
    this.writeEvent(
      input.alertId,
      "acknowledged",
      from,
      "acknowledged",
      { note: input.note ?? null },
      input.actorId,
      input.clientEventId,
    );
    return this.getAlert(input.alertId);
  }

  assign(input: {
    alertId: number;
    assigneeId: string;
    dueAt?: string | null;
    priority?: number | null;
    note?: string | null;
    actorId?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    const alert = this.getAlert(input.alertId);
    const ts = nowIso();
    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE operations_alert_assignments SET active = 0 WHERE alert_id = ? AND active = 1`)
        .run(input.alertId);
      this.db
        .prepare(
          `INSERT INTO operations_alert_assignments (
             alert_id, assignee_id, assigned_by, due_at, priority, note, active, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          input.alertId,
          input.assigneeId,
          input.actorId ?? null,
          input.dueAt ?? null,
          input.priority ?? null,
          input.note ?? null,
          ts,
        );
      this.db
        .prepare(
          `UPDATE operations_alerts SET
             owner_id = ?, due_at = ?, priority = COALESCE(?, priority),
             status = CASE WHEN status IN ('open','reopened','acknowledged') THEN 'in_progress' ELSE status END,
             updated_at = ?
           WHERE id = ?`,
        )
        .run(input.assigneeId, input.dueAt ?? null, input.priority ?? null, ts, input.alertId);
      this.writeEvent(
        input.alertId,
        "assigned",
        String(alert.status),
        "in_progress",
        { assigneeId: input.assigneeId },
        input.actorId,
        input.clientEventId,
      );
    })();
    return this.getAlert(input.alertId);
  }

  snooze(input: {
    alertId: number;
    snoozeUntil: string;
    reason?: string | null;
    actorId?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    const alert = this.getAlert(input.alertId);
    if (!input.snoozeUntil || Date.parse(input.snoozeUntil) <= Date.now()) {
      throw new ValidationError("operations_snooze_until_required");
    }
    const maxHours = 168;
    if (Date.parse(input.snoozeUntil) - Date.now() > maxHours * 3600_000) {
      throw new ValidationError("operations_snooze_exceeds_max");
    }
    const ts = nowIso();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO operations_alert_snoozes (alert_id, snooze_until, reason, created_by, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(input.alertId, input.snoozeUntil, input.reason ?? null, input.actorId ?? null, ts);
      this.db
        .prepare(
          `UPDATE operations_alerts SET status = 'snoozed', snooze_until = ?, updated_at = ? WHERE id = ?`,
        )
        .run(input.snoozeUntil, ts, input.alertId);
      this.writeEvent(
        input.alertId,
        "snoozed",
        String(alert.status),
        "snoozed",
        { snoozeUntil: input.snoozeUntil, reason: input.reason ?? null },
        input.actorId,
        input.clientEventId,
      );
    })();
    return this.getAlert(input.alertId);
  }

  resolve(input: {
    alertId: number;
    reason: string;
    close?: boolean;
    actorId?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    const alert = this.getAlert(input.alertId);
    if (!input.reason || !String(input.reason).trim()) {
      throw new ValidationError("operations_close_reason_required");
    }
    if (String(alert.severity) === "critical" && !String(input.reason).trim()) {
      throw new ValidationError("operations_critical_close_reason_required");
    }
    const to = input.close ? "closed" : "resolved";
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE operations_alerts SET
           status = ?, close_reason = ?,
           resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE resolved_at END,
           closed_at = CASE WHEN ? = 'closed' THEN ? ELSE closed_at END,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(to, input.reason, to, ts, to, ts, ts, input.alertId);
    this.writeEvent(
      input.alertId,
      to === "closed" ? "closed" : "resolved",
      String(alert.status),
      to,
      { reason: input.reason },
      input.actorId,
      input.clientEventId,
    );
    return this.getAlert(input.alertId);
  }

  reopen(input: {
    alertId: number;
    reason?: string | null;
    actorId?: string | null;
    clientEventId?: string | null;
  }): Record<string, unknown> {
    const alert = this.getAlert(input.alertId);
    const from = String(alert.status);
    if (!["resolved", "closed", "obsolete", "snoozed"].includes(from)) {
      throw new ValidationError("operations_invalid_status_transition");
    }
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE operations_alerts SET
           status = 'reopened', resolved_at = NULL, closed_at = NULL, close_reason = NULL,
           snooze_until = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(ts, input.alertId);
    this.writeEvent(
      input.alertId,
      "reopened",
      from,
      "reopened",
      { reason: input.reason ?? null },
      input.actorId,
      input.clientEventId,
    );
    return this.getAlert(input.alertId);
  }
}
