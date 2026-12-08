import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError, validatePositiveInt } from "../../db/validation.js";
import { RoutingService } from "../routing/RoutingService.js";
import { requireWaveExists } from "./WavePlanningService.js";
import type { WaveDetail } from "./waveTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

const ACTIVE_WAVE = new Set(["draft", "planned", "released", "in_progress", "paused"]);
const EXECUTABLE = new Set(["released", "in_progress", "paused"]);

/**
 * Stage 19.5 wave lifecycle: release, assign, start, pause, resume, cancel, complete.
 */
export class WaveTaskService {
  private readonly routing: RoutingService;

  constructor(private readonly db: SqliteDatabase) {
    this.routing = new RoutingService(db);
  }

  private writeEvent(
    waveId: number,
    eventType: string,
    actor: string | null,
    message: string | null,
    metadata?: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO picking_wave_events (wave_id, event_type, actor, message, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(waveId, eventType, actor, message, metadata ? JSON.stringify(metadata) : null, nowIso());
  }

  private insertException(
    waveId: number,
    code: string,
    opts?: { stopId?: number | null; itemId?: number | null; reason?: string | null; remark?: string | null },
  ): void {
    this.db
      .prepare(
        `INSERT INTO picking_wave_exceptions (
           wave_id, wave_stop_id, wave_item_id, exception_code, reason_code, remark, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        waveId,
        opts?.stopId ?? null,
        opts?.itemId ?? null,
        code,
        opts?.reason ?? null,
        opts?.remark ?? null,
        nowIso(),
      );
  }

  requireWave(waveId: number): Record<string, unknown> {
    return requireWaveExists(this.db, validatePositiveInt("waveId", waveId));
  }

  getDetail(waveId: number): WaveDetail {
    const wave = this.requireWave(waveId);
    const orders = this.db
      .prepare(
        `SELECT wo.*, o.order_no, o.status AS order_status, o.priority, o.required_ship_date
         FROM picking_wave_orders wo
         JOIN outbound_orders o ON o.id = wo.outbound_order_id
         WHERE wo.wave_id = ?
         ORDER BY wo.id`,
      )
      .all(waveId) as Array<Record<string, unknown>>;
    const stops = this.db
      .prepare(`SELECT * FROM picking_wave_stops WHERE wave_id = ? ORDER BY sequence_no`)
      .all(waveId) as Array<Record<string, unknown>>;
    const items = this.db
      .prepare(`SELECT * FROM picking_wave_task_items WHERE wave_id = ? ORDER BY id`)
      .all(waveId) as Array<Record<string, unknown>>;
    const containers = this.db
      .prepare(`SELECT * FROM picking_wave_containers WHERE wave_id = ? ORDER BY id`)
      .all(waveId) as Array<Record<string, unknown>>;
    const pools = this.db
      .prepare(`SELECT * FROM picking_wave_picked_pools WHERE wave_id = ? ORDER BY id`)
      .all(waveId) as Array<Record<string, unknown>>;
    const events = this.db
      .prepare(
        `SELECT * FROM picking_wave_events WHERE wave_id = ? ORDER BY id DESC LIMIT 200`,
      )
      .all(waveId) as Array<Record<string, unknown>>;
    const exceptions = this.db
      .prepare(`SELECT * FROM picking_wave_exceptions WHERE wave_id = ? ORDER BY id DESC`)
      .all(waveId) as Array<Record<string, unknown>>;
    const current_stop =
      (stops.find((s) => s.status === "active") as Record<string, unknown> | undefined) ??
      (stops.find((s) => s.status === "pending") as Record<string, unknown> | undefined) ??
      null;
    return { wave, orders, stops, items, containers, pools, events, exceptions, current_stop };
  }

  page(input: {
    warehouseId?: number | null;
    status?: string | null;
    limit?: number;
    cursor?: number | null;
  }): { rows: Array<Record<string, unknown>>; nextCursor: number | null } {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const params: unknown[] = [];
    let sql = `SELECT * FROM picking_waves WHERE 1=1`;
    if (input.warehouseId != null) {
      sql += ` AND warehouse_id = ?`;
      params.push(validatePositiveInt("warehouseId", input.warehouseId));
    }
    if (input.status) {
      sql += ` AND status = ?`;
      params.push(input.status);
    }
    if (input.cursor != null) {
      sql += ` AND id < ?`;
      params.push(validatePositiveInt("cursor", input.cursor));
    }
    sql += ` ORDER BY id DESC LIMIT ?`;
    params.push(limit + 1);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      rows: page,
      nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null,
    };
  }

  eventsPage(waveId: number, cursor?: number | null, limit = 50) {
    this.requireWave(waveId);
    const lim = Math.min(Math.max(limit, 1), 200);
    const params: unknown[] = [waveId];
    let sql = `SELECT * FROM picking_wave_events WHERE wave_id = ?`;
    if (cursor != null) {
      sql += ` AND id < ?`;
      params.push(validatePositiveInt("cursor", cursor));
    }
    sql += ` ORDER BY id DESC LIMIT ?`;
    params.push(lim + 1);
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > lim;
    const page = hasMore ? rows.slice(0, lim) : rows;
    return { rows: page, nextCursor: hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null };
  }

  release(waveId: number, actor?: string | null): void {
    const id = validatePositiveInt("waveId", waveId);
    const run = this.db.transaction(() => {
      const wave = this.requireWave(id);
      if (String(wave.status) !== "planned" && String(wave.status) !== "draft") {
        throw new ValidationError("WAVE_NOT_RELEASABLE");
      }
      this.assertSnapshotsFresh(id);
      const ts = nowIso();
      this.db
        .prepare(`UPDATE picking_waves SET status = 'released', released_at = ?, updated_at = ? WHERE id = ?`)
        .run(ts, ts, id);
      this.writeEvent(id, "wave_released", actor ?? null, "Wave released");
    });
    run();
  }

  assign(input: {
    waveId: number;
    operatorId: string;
    operatorName: string;
    deviceId: string;
    actor?: string | null;
  }): void {
    const id = validatePositiveInt("waveId", input.waveId);
    if (!input.operatorId?.trim() || !input.deviceId?.trim()) {
      throw new ValidationError("ASSIGN_REQUIRES_OPERATOR_DEVICE");
    }
    const run = this.db.transaction(() => {
      const wave = this.requireWave(id);
      if (!EXECUTABLE.has(String(wave.status)) && String(wave.status) !== "planned") {
        throw new ValidationError("WAVE_NOT_ASSIGNABLE");
      }
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_waves
           SET assigned_operator_id = ?, assigned_operator_name = ?, assigned_device_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.operatorId.trim(), input.operatorName.trim(), input.deviceId.trim(), ts, id);
      this.writeEvent(id, "wave_assigned", input.actor ?? null, "Wave assigned", {
        operatorId: input.operatorId,
        deviceId: input.deviceId,
      });
    });
    run();
  }

  start(waveId: number, actor?: string | null): void {
    const id = validatePositiveInt("waveId", waveId);
    const run = this.db.transaction(() => {
      const wave = this.requireWave(id);
      if (String(wave.status) !== "released") throw new ValidationError("WAVE_NOT_STARTABLE");
      if (!wave.assigned_device_id) throw new ValidationError("WAVE_NOT_ASSIGNED");
      this.assertSnapshotsFresh(id);
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_waves SET status = 'in_progress', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
        )
        .run(ts, ts, id);

      const firstStop = this.db
        .prepare(
          `SELECT id FROM picking_wave_stops WHERE wave_id = ? AND status = 'pending' ORDER BY sequence_no LIMIT 1`,
        )
        .get(id) as { id: number } | undefined;
      if (firstStop) {
        this.db
          .prepare(
            `UPDATE picking_wave_stops SET status = 'active', started_at = ?, updated_at = ? WHERE id = ?`,
          )
          .run(ts, ts, firstStop.id);
        this.writeEvent(id, "wave_stop_started", actor ?? null, "First stop started", {
          stopId: firstStop.id,
        });
      }

      const orderIds = this.db
        .prepare(`SELECT outbound_order_id FROM picking_wave_orders WHERE wave_id = ? AND status = 'included'`)
        .all(id) as Array<{ outbound_order_id: number }>;
      for (const o of orderIds) {
        this.db
          .prepare(`UPDATE picking_wave_orders SET status = 'picking', updated_at = ? WHERE wave_id = ? AND outbound_order_id = ?`)
          .run(ts, id, o.outbound_order_id);
        const order = this.db
          .prepare(`SELECT status FROM outbound_orders WHERE id = ?`)
          .get(o.outbound_order_id) as { status: string };
        if (order.status === "allocated") {
          this.db
            .prepare(`UPDATE outbound_orders SET status = 'picking', updated_at = ? WHERE id = ?`)
            .run(ts, o.outbound_order_id);
          this.db
            .prepare(
              `INSERT INTO outbound_order_events (outbound_order_id, event_type, actor, message, metadata_json, created_at)
               VALUES (?, 'status_changed', ?, ?, ?, ?)`,
            )
            .run(
              o.outbound_order_id,
              actor ?? null,
              "allocated → picking (wave)",
              JSON.stringify({ waveId: id, from: "allocated", to: "picking" }),
              ts,
            );
        }
      }
      this.writeEvent(id, "wave_started", actor ?? null, "Wave started");
    });
    run();
  }

  pause(waveId: number, actor?: string | null): void {
    const id = validatePositiveInt("waveId", waveId);
    const run = this.db.transaction(() => {
      const wave = this.requireWave(id);
      if (String(wave.status) !== "in_progress") throw new ValidationError("WAVE_NOT_IN_PROGRESS");
      const ts = nowIso();
      this.db
        .prepare(`UPDATE picking_waves SET status = 'paused', paused_at = ?, updated_at = ? WHERE id = ?`)
        .run(ts, ts, id);
      this.writeEvent(id, "wave_paused", actor ?? null, "Wave paused");
    });
    run();
  }

  resume(waveId: number, actor?: string | null): void {
    const id = validatePositiveInt("waveId", waveId);
    const run = this.db.transaction(() => {
      const wave = this.requireWave(id);
      if (String(wave.status) !== "paused") throw new ValidationError("WAVE_NOT_PAUSED");
      this.assertSnapshotsFresh(id);
      const ts = nowIso();
      this.db.prepare(`UPDATE picking_waves SET status = 'in_progress', updated_at = ? WHERE id = ?`).run(ts, id);
      this.writeEvent(id, "wave_resumed", actor ?? null, "Wave resumed");
    });
    run();
  }

  cancel(waveId: number, actor?: string | null, reason?: string | null): void {
    const id = validatePositiveInt("waveId", waveId);
    const run = this.db.transaction(() => {
      const wave = this.requireWave(id);
      const status = String(wave.status);
      const anyPick = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM picking_wave_task_items WHERE wave_id = ? AND (picked_quantity > 0 OR short_quantity > 0)`,
        )
        .get(id) as { c: number };
      const anyPool = this.db
        .prepare(`SELECT COUNT(*) AS c FROM picking_wave_picked_pools WHERE wave_id = ? AND picked_total > 0`)
        .get(id) as { c: number };

      if (status === "in_progress" || status === "paused" || anyPick.c > 0 || anyPool.c > 0) {
        // Cannot silently cancel — enter conflict
        const ts = nowIso();
        this.db.prepare(`UPDATE picking_waves SET status = 'conflict', updated_at = ? WHERE id = ?`).run(ts, id);
        this.insertException(id, "wave_conflict", { remark: reason ?? "cancel_after_progress" });
        this.writeEvent(id, "wave_conflict", actor ?? null, "Cancel after progress → conflict", {
          reason,
        });
        return;
      }

      if (!ACTIVE_WAVE.has(status) && status !== "released" && status !== "planned") {
        throw new ValidationError("WAVE_NOT_CANCELLABLE");
      }

      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE picking_waves SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(ts, ts, id);
      this.db
        .prepare(
          `UPDATE picking_wave_orders SET status = 'removed', updated_at = ? WHERE wave_id = ? AND status IN ('included','picking')`,
        )
        .run(ts, id);
      this.writeEvent(id, "wave_cancelled", actor ?? null, reason ?? "Wave cancelled");
    });
    run();
  }

  complete(waveId: number, actor?: string | null): { status: string } {
    const id = validatePositiveInt("waveId", waveId);
    const run = this.db.transaction(() => {
      const wave = this.requireWave(id);
      if (String(wave.status) !== "in_progress" && String(wave.status) !== "paused") {
        throw new ValidationError("WAVE_NOT_COMPLETABLE");
      }
      this.assertSnapshotsFresh(id);

      const pendingStops = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM picking_wave_stops
           WHERE wave_id = ? AND status NOT IN ('completed','partially_completed','skipped')`,
        )
        .get(id) as { c: number };
      if (pendingStops.c > 0) throw new ValidationError("STOPS_INCOMPLETE");

      const unfinishedItems = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM picking_wave_task_items
           WHERE wave_id = ? AND picked_quantity + short_quantity < required_quantity`,
        )
        .get(id) as { c: number };
      if (unfinishedItems.c > 0) throw new ValidationError("ITEMS_INCOMPLETE");

      if (String(wave.wave_type) === "batch") {
        const unsorted = this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_wave_picked_pools
             WHERE wave_id = ? AND sorted_total < picked_total`,
          )
          .get(id) as { c: number };
        if (unsorted.c > 0) throw new ValidationError("unsorted_quantity_remaining");
      }

      const anyShort = this.db
        .prepare(`SELECT COUNT(*) AS c FROM picking_wave_task_items WHERE wave_id = ? AND short_quantity > 0`)
        .get(id) as { c: number };

      const ts = nowIso();
      const finalStatus = anyShort.c > 0 ? "completed_with_shortage" : "completed";
      this.db
        .prepare(
          `UPDATE picking_waves SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(finalStatus, ts, ts, id);

      // Update per-order wave membership + outbound order status (picked / partially_picked only)
      const orders = this.db
        .prepare(`SELECT outbound_order_id FROM picking_wave_orders WHERE wave_id = ?`)
        .all(id) as Array<{ outbound_order_id: number }>;
      for (const o of orders) {
        const agg = this.db
          .prepare(
            `SELECT
               COALESCE(SUM(required_quantity),0) AS req,
               COALESCE(SUM(picked_quantity),0) AS picked,
               COALESCE(SUM(short_quantity),0) AS short
             FROM picking_wave_task_items WHERE wave_id = ? AND outbound_order_id = ?`,
          )
          .get(id, o.outbound_order_id) as { req: number; picked: number; short: number };
        const orderWaveStatus =
          agg.short > 0 || agg.picked < agg.req ? "partially_picked" : "picked";
        this.db
          .prepare(`UPDATE picking_wave_orders SET status = ?, updated_at = ? WHERE wave_id = ? AND outbound_order_id = ?`)
          .run(orderWaveStatus, ts, id, o.outbound_order_id);

        const outboundStatus = orderWaveStatus === "picked" ? "picked" : "partially_picked";
        this.db
          .prepare(
            `UPDATE outbound_orders SET status = ?, updated_at = ?
             WHERE id = ? AND status IN ('picking','allocated','partially_picked')`,
          )
          .run(outboundStatus, ts, o.outbound_order_id);
        this.db
          .prepare(
            `INSERT INTO outbound_order_events (outbound_order_id, event_type, actor, message, metadata_json, created_at)
             VALUES (?, 'status_changed', ?, ?, ?, ?)`,
          )
          .run(
            o.outbound_order_id,
            actor ?? null,
            `wave complete → ${outboundStatus}`,
            JSON.stringify({ waveId: id, to: outboundStatus }),
            ts,
          );
      }

      this.writeEvent(
        id,
        finalStatus === "completed" ? "wave_completed" : "wave_completed_with_shortage",
        actor ?? null,
        `Wave ${finalStatus}`,
      );
      return { status: finalStatus };
    });
    return run();
  }

  /** Mark waves containing order as stale/conflict when allocation/route changes. */
  markWavesStaleForOrder(orderId: number, reason: string, actor?: string | null): number {
    const memberships = this.db
      .prepare(
        `SELECT wo.wave_id, w.status, w.started_at
         FROM picking_wave_orders wo
         JOIN picking_waves w ON w.id = wo.wave_id
         WHERE wo.outbound_order_id = ?
           AND wo.status IN ('included','picking')
           AND w.status IN ('draft','planned','released','in_progress','paused')`,
      )
      .all(orderId) as Array<{ wave_id: number; status: string; started_at: string | null }>;

    const ts = nowIso();
    let count = 0;
    for (const m of memberships) {
      const anyProgress =
        (this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_wave_task_items
             WHERE wave_id = ? AND (picked_quantity > 0 OR short_quantity > 0)`,
          )
          .get(m.wave_id) as { c: number }).c > 0 ||
        (this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM picking_wave_picked_pools WHERE wave_id = ? AND picked_total > 0`,
          )
          .get(m.wave_id) as { c: number }).c > 0;

      const next = anyProgress || m.status === "in_progress" || m.status === "paused" ? "conflict" : "stale";
      this.db.prepare(`UPDATE picking_waves SET status = ?, updated_at = ? WHERE id = ?`).run(next, ts, m.wave_id);
      this.db
        .prepare(
          `UPDATE picking_wave_orders SET status = 'conflict', updated_at = ? WHERE wave_id = ? AND outbound_order_id = ?`,
        )
        .run(ts, m.wave_id, orderId);
      this.insertException(m.wave_id, next === "conflict" ? "wave_conflict" : "wave_stale", {
        reason,
        remark: reason,
      });
      this.writeEvent(m.wave_id, next === "conflict" ? "wave_conflict" : "wave_stale", actor ?? null, reason, {
        orderId,
        reason,
      });
      count++;
    }
    return count;
  }

  assertSnapshotsFresh(waveId: number): void {
    const wave = this.requireWave(waveId);
    if (["stale", "conflict", "cancelled", "completed", "completed_with_shortage"].includes(String(wave.status))) {
      throw new ValidationError(String(wave.status) === "conflict" ? "wave_conflict" : "wave_stale");
    }
    const orders = this.db
      .prepare(
        `SELECT * FROM picking_wave_orders WHERE wave_id = ? AND status IN ('included','picking')`,
      )
      .all(waveId) as Array<Record<string, unknown>>;
    for (const wo of orders) {
      const orderId = Number(wo.outbound_order_id);
      const order = this.db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId) as
        | { status: string }
        | undefined;
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      if (order.status === "cancelled" || order.status === "on_hold") {
        this.markWavesStaleForOrder(orderId, order.status === "on_hold" ? "order_hold" : "order_cancelled");
        throw new ValidationError(order.status === "on_hold" ? "ORDER_ON_HOLD" : "ORDER_CANCELLED");
      }
      const detail = this.routing.getOrderRouteDetail(orderId);
      const route = detail.active_route;
      if (!route || route.status !== "ready") {
        this.markWavesStaleForOrder(orderId, "route_stale");
        throw new ValidationError("route_stale");
      }
      const snapshot = this.routing.loadAllocationSnapshot(orderId);
      const hash = this.routing.computeAllocationSnapshotHash(snapshot);
      if (hash !== String(wo.allocation_snapshot_hash)) {
        this.markWavesStaleForOrder(orderId, "allocation_changed");
        throw new ValidationError("allocation_changed");
      }
      const activeRes = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
        )
        .get(orderId) as { c: number };
      if (activeRes.c === 0) {
        this.markWavesStaleForOrder(orderId, "reservation_released");
        throw new ValidationError("reservation_released");
      }
    }
  }
}
