import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { RoutingService } from "../routing/RoutingService.js";
import { PickingTaskService } from "../picking/PickingTaskService.js";
import { WaveCompatibilityService } from "./WaveCompatibilityService.js";
import { assertNotLegacyBatchPickingBypass } from "./legacyBatchPickingGuard.js";
import type {
  CreateWaveInput,
  ShortAssignmentStrategy,
  WavePreviewResult,
  WavePreviewStop,
  WaveStrategyCode,
  WaveType,
} from "./waveTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

interface MergedItem {
  orderId: number;
  orderLineId: number;
  allocationId: number;
  reservationId: number | null;
  routeId: number;
  routeStopId: number | null;
  productId: number;
  productReference: string;
  barcode: string | null;
  batchNo: string | null;
  quantity: number;
  locationId: number | null;
  locationCode: string | null;
  zoneId: number | null;
}

/**
 * Stage 19.5 wave planning: candidates, preview (read-only), commit (transactional).
 */
export class WavePlanningService {
  private readonly compat: WaveCompatibilityService;
  private readonly routing: RoutingService;
  private readonly picking: PickingTaskService;

  constructor(private readonly db: SqliteDatabase) {
    this.compat = new WaveCompatibilityService(db);
    this.routing = new RoutingService(db);
    this.picking = new PickingTaskService(db);
  }

  candidates(input: {
    warehouseId: number;
    strategyCode?: WaveStrategyCode;
    seedOrderId?: number | null;
  }) {
    const warehouseId = validatePositiveInt("warehouseId", input.warehouseId);
    const strategy = input.strategyCode ?? "MANUAL";
    return this.compat.listCandidates(warehouseId, strategy, input.seedOrderId ?? null);
  }

  preview(input: {
    warehouseId: number;
    orderIds: number[];
    waveType: WaveType;
    strategyCode?: WaveStrategyCode;
    maxOrders?: number | null;
    maxLines?: number | null;
    maxQuantity?: number | null;
  }): WavePreviewResult {
    const warehouseId = validatePositiveInt("warehouseId", input.warehouseId);
    if (!["batch", "cluster", "manual", "zone"].includes(input.waveType)) {
      throw new ValidationError("INVALID_WAVE_TYPE");
    }
    if (input.waveType === "zone") throw new ValidationError("WAVE_TYPE_ZONE_NOT_ENABLED");
    const strategy = input.strategyCode ?? "MANUAL";
    const orderIds = [...new Set(input.orderIds.map((id) => validatePositiveInt("orderId", id)))];
    if (orderIds.length < 1) throw new ValidationError("WAVE_NEEDS_ORDERS");

    const allCandidates = this.compat.listCandidates(warehouseId, strategy, orderIds[0]);
    const byId = new Map(allCandidates.map((c) => [c.orderId, c]));
    const orders = orderIds.map((id) => {
      const c = byId.get(id);
      if (!c) throw new ValidationError("order_incompatible");
      return c;
    });

    const warnings: string[] = [];
    for (const o of orders) {
      if (!o.eligible) {
        throw new ValidationError(o.hardFailures[0] ?? "order_incompatible");
      }
      warnings.push(...o.softWarnings);
    }

    if (input.maxOrders != null && orders.length > input.maxOrders) {
      throw new ValidationError("order_count_exceeds_maximum");
    }
    const lineCount = orders.reduce((s, o) => s + o.lineCount, 0);
    const totalQuantity = orders.reduce((s, o) => s + o.totalQuantity, 0);
    if (input.maxLines != null && lineCount > input.maxLines) {
      throw new ValidationError("line_count_exceeds_maximum");
    }
    if (input.maxQuantity != null && totalQuantity > input.maxQuantity) {
      throw new ValidationError("quantity_exceeds_maximum");
    }

    const merged = this.mergeStops(orders.map((o) => o.orderId));
    const individualStops = orders.reduce((s, o) => s + o.stopCount, 0);
    const estimatedStopSavings = Math.max(0, individualStops - merged.length);

    return {
      warehouseId,
      waveType: input.waveType === "manual" ? "manual" : input.waveType,
      strategyCode: strategy,
      orders,
      stops: merged,
      totals: {
        orderCount: orders.length,
        lineCount,
        stopCount: merged.length,
        totalQuantity,
        estimatedStopSavings,
      },
      warnings,
      explanation: {
        strategy,
        hardConstraints: ["same_warehouse", "allocated", "ready_route", "active_reservation", "no_active_task", "no_active_wave"],
        softPreferences: ["priority", "required_ship_date", "location_overlap", "product_overlap"],
        stopMergeRule: "same_warehouse_same_location",
        waveType: input.waveType,
      },
    };
  }

  create(input: CreateWaveInput): { waveId: number; waveNo: string } {
    assertNotLegacyBatchPickingBypass(input.source ?? "wave_create");
    const warehouseId = validatePositiveInt("warehouseId", input.warehouseId);
    const waveType = input.waveType;
    if (!["batch", "cluster", "manual"].includes(waveType)) {
      throw new ValidationError(waveType === "zone" ? "WAVE_TYPE_ZONE_NOT_ENABLED" : "INVALID_WAVE_TYPE");
    }
    const strategy = input.strategyCode ?? "MANUAL";
    const shortStrategy: ShortAssignmentStrategy = input.shortAssignmentStrategy ?? "MANUAL";
    const orderIds = [...new Set(input.orderIds.map((id) => validatePositiveInt("orderId", id)))];
    if (orderIds.length < 1) throw new ValidationError("WAVE_NEEDS_ORDERS");

    const run = this.db.transaction(() => {
      // Idempotent: same order set already in one active wave → return it
      if (orderIds.length > 0) {
        const existing = this.db
          .prepare(
            `SELECT wo.wave_id, w.wave_no, w.wave_type, w.warehouse_id, COUNT(*) AS c
             FROM picking_wave_orders wo
             JOIN picking_waves w ON w.id = wo.wave_id
             WHERE wo.outbound_order_id = ? AND wo.status IN ('included','picking')
               AND w.status IN ('draft','planned','released','in_progress','paused')
             GROUP BY wo.wave_id`,
          )
          .get(orderIds[0]) as
          | { wave_id: number; wave_no: string; wave_type: string; warehouse_id: number; c: number }
          | undefined;
        if (existing) {
          const members = this.db
            .prepare(
              `SELECT outbound_order_id FROM picking_wave_orders
               WHERE wave_id = ? AND status IN ('included','picking')`,
            )
            .all(existing.wave_id) as Array<{ outbound_order_id: number }>;
          const memberIds = members.map((m) => m.outbound_order_id).sort((a, b) => a - b);
          const want = [...orderIds].sort((a, b) => a - b);
          if (
            memberIds.length === want.length &&
            memberIds.every((id, i) => id === want[i]) &&
            existing.warehouse_id === warehouseId &&
            existing.wave_type === waveType
          ) {
            return { waveId: existing.wave_id, waveNo: existing.wave_no };
          }
        }
      }

      // Re-validate under lock; unique index prevents concurrent active membership.
      const preview = this.preview({
        warehouseId,
        orderIds,
        waveType,
        strategyCode: strategy,
      });

      for (const o of preview.orders) {
        if (this.picking.hasActiveTask(o.orderId)) {
          throw new ValidationError("order_already_in_active_task");
        }
        // Fresh eligibility
        const fresh = this.compat.listCandidates(warehouseId, strategy).find((c) => c.orderId === o.orderId);
        if (!fresh?.eligible) {
          throw new ValidationError(fresh?.hardFailures[0] ?? "order_incompatible");
        }
      }

      const ts = nowIso();
      const waveNo = this.nextWaveNo();
      const routeHashParts: string[] = [];
      const allocHashParts: string[] = [];

      for (const oid of orderIds) {
        const detail = this.routing.getOrderRouteDetail(oid);
        const route = detail.active_route;
        if (!route || route.status !== "ready") throw new ValidationError("route_stale");
        const snapshot = this.routing.loadAllocationSnapshot(oid);
        const hash = this.routing.computeAllocationSnapshotHash(snapshot);
        if (String(route.allocation_snapshot_hash) !== hash) {
          throw new ValidationError("allocation_changed");
        }
        routeHashParts.push(`${route.id}:${route.allocation_snapshot_hash}:${route.map_version ?? ""}`);
        allocHashParts.push(`${oid}:${hash}`);
      }

      const waveRes = this.db
        .prepare(
          `INSERT INTO picking_waves (
             wave_no, warehouse_id, wave_type, status, priority, strategy_code,
             short_assignment_strategy, order_count, line_count, stop_count, total_quantity,
             allocation_snapshot_hash, route_snapshot_hash, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, 'planned', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          waveNo,
          warehouseId,
          waveType,
          strategy,
          shortStrategy,
          preview.totals.orderCount,
          preview.totals.lineCount,
          preview.totals.stopCount,
          preview.totals.totalQuantity,
          allocHashParts.join("|"),
          routeHashParts.join("|"),
          input.actor ?? null,
          ts,
          ts,
        );
      const waveId = Number(waveRes.lastInsertRowid);

      const insertOrder = this.db.prepare(
        `INSERT INTO picking_wave_orders (
           wave_id, outbound_order_id, route_id, status,
           allocation_snapshot_hash, route_snapshot_hash, created_at, updated_at
         ) VALUES (?, ?, ?, 'included', ?, ?, ?, ?)`,
      );

      for (const oid of orderIds) {
        const detail = this.routing.getOrderRouteDetail(oid);
        const route = detail.active_route!;
        const snapshot = this.routing.loadAllocationSnapshot(oid);
        const hash = this.routing.computeAllocationSnapshotHash(snapshot);
        try {
          insertOrder.run(
            waveId,
            oid,
            Number(route.id),
            hash,
            `${route.id}:${route.allocation_snapshot_hash}:${route.map_version ?? ""}`,
            ts,
            ts,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("UNIQUE") || msg.includes("unique")) {
            throw new ValidationError("order_already_in_active_wave");
          }
          throw err;
        }
      }

      const stopIdBySeq = new Map<number, number>();
      const insertStop = this.db.prepare(
        `INSERT INTO picking_wave_stops (
           wave_id, sequence_no, location_id, location_code_snapshot, zone_id, status,
           order_count, item_count, total_quantity, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
      );
      for (const stop of preview.stops) {
        const res = insertStop.run(
          waveId,
          stop.sequenceNo,
          stop.locationId,
          stop.locationCode,
          stop.zoneId,
          stop.orderCount,
          stop.itemCount,
          stop.totalQuantity,
          ts,
          ts,
        );
        stopIdBySeq.set(stop.sequenceNo, Number(res.lastInsertRowid));
      }

      const insertItem = this.db.prepare(
        `INSERT INTO picking_wave_task_items (
           wave_id, wave_stop_id, outbound_order_id, outbound_order_line_id,
           allocation_id, reservation_id, route_id, route_stop_id, product_id,
           product_reference_snapshot, barcode_snapshot, batch_no,
           required_quantity, picked_quantity, short_quantity, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'pending', ?, ?)`,
      );

      for (const stop of preview.stops) {
        const waveStopId = stopIdBySeq.get(stop.sequenceNo)!;
        for (const it of stop.items) {
          insertItem.run(
            waveId,
            waveStopId,
            it.orderId,
            it.orderLineId,
            it.allocationId,
            it.reservationId,
            it.routeId,
            it.routeStopId,
            it.productId,
            it.productReference,
            it.barcode,
            it.batchNo,
            it.quantity,
            ts,
            ts,
          );
        }
      }

      if (waveType === "cluster") {
        const insertContainer = this.db.prepare(
          `INSERT INTO picking_wave_containers (
             container_code, container_type, wave_id, outbound_order_id, status,
             assigned_at, created_at, updated_at
           ) VALUES (?, 'tote', ?, ?, 'assigned', ?, ?, ?)`,
        );
        for (const oid of orderIds) {
          insertContainer.run(`TOTE-W${waveId}-O${oid}`, waveId, oid, ts, ts, ts);
        }
      }

      this.writeEvent(waveId, "wave_created", input.actor ?? null, "Wave planned", {
        waveType,
        orderIds,
        strategy,
      });
      this.writeEvent(waveId, "wave_planned", input.actor ?? null, "Wave planned", {
        stopCount: preview.totals.stopCount,
      });

      return { waveId, waveNo };
    });

    return run();
  }

  private nextWaveNo(): string {
    const day = dayKey();
    this.db
      .prepare(
        `INSERT INTO picking_wave_sequences (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (this.db.prepare(`SELECT last_seq AS s FROM picking_wave_sequences WHERE day = ?`).get(day) as {
      s: number;
    }).s;
    return `WAVE-${day}-${String(seq).padStart(6, "0")}`;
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

  private collectMergedItems(orderIds: number[]): MergedItem[] {
    const items: MergedItem[] = [];
    for (const orderId of orderIds) {
      const detail = this.routing.getOrderRouteDetail(orderId);
      const route = detail.active_route;
      if (!route) throw new ValidationError("route_stale");
      const routeId = Number(route.id);
      const stops = this.db
        .prepare(
          `SELECT * FROM outbound_route_stops WHERE route_id = ? AND stop_type = 'pick' ORDER BY sequence_no`,
        )
        .all(routeId) as Array<Record<string, unknown>>;
      for (const stop of stops) {
        const links = this.db
          .prepare(
            `SELECT sa.*, p.reference AS product_reference, p.barcode AS product_barcode
             FROM outbound_route_stop_allocations sa
             JOIN products p ON p.id = sa.product_id
             WHERE sa.route_stop_id = ?
             ORDER BY sa.sequence_within_stop, sa.id`,
          )
          .all(Number(stop.id)) as Array<Record<string, unknown>>;
        for (const link of links) {
          items.push({
            orderId,
            orderLineId: Number(link.outbound_order_line_id),
            allocationId: Number(link.allocation_id),
            reservationId: link.reservation_id != null ? Number(link.reservation_id) : null,
            routeId,
            routeStopId: Number(stop.id),
            productId: Number(link.product_id),
            productReference: String(link.product_reference),
            barcode: link.product_barcode != null ? String(link.product_barcode) : null,
            batchNo: link.batch_no != null ? String(link.batch_no) : null,
            quantity: Number(link.quantity),
            locationId: stop.location_id != null ? Number(stop.location_id) : null,
            locationCode: stop.location_code_snapshot != null ? String(stop.location_code_snapshot) : null,
            zoneId: null,
          });
        }
      }
    }
    return items;
  }

  private mergeStops(orderIds: number[]): WavePreviewStop[] {
    const items = this.collectMergedItems(orderIds);
    const byLoc = new Map<string, MergedItem[]>();
    for (const it of items) {
      const key = it.locationId != null ? `L:${it.locationId}` : `C:${it.locationCode ?? "unknown"}`;
      const list = byLoc.get(key) ?? [];
      list.push(it);
      byLoc.set(key, list);
    }

    // Preserve first-seen location order from earliest order route sequence.
    const order: string[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      const key = it.locationId != null ? `L:${it.locationId}` : `C:${it.locationCode ?? "unknown"}`;
      if (!seen.has(key)) {
        seen.add(key);
        order.push(key);
      }
    }

    return order.map((key, idx) => {
      const group = byLoc.get(key);
      if (!group || group.length === 0) {
        throw new ValidationError("STOP_MERGE_EMPTY");
      }
      const head = group[0]!;
      const orderCount = new Set(group.map((g) => g.orderId)).size;
      return {
        sequenceNo: idx + 1,
        locationId: head.locationId,
        locationCode: head.locationCode,
        zoneId: head.zoneId,
        orderCount,
        itemCount: group.length,
        totalQuantity: group.reduce((s, g) => s + g.quantity, 0),
        items: group.map((g) => ({
          orderId: g.orderId,
          orderLineId: g.orderLineId,
          allocationId: g.allocationId,
          reservationId: g.reservationId,
          routeId: g.routeId,
          routeStopId: g.routeStopId,
          productId: g.productId,
          productReference: g.productReference,
          barcode: g.barcode,
          batchNo: g.batchNo,
          quantity: g.quantity,
        })),
      };
    });
  }
}

/** Used by PickingTaskService to block single-order create when order is in active wave. */
export function orderHasActiveWave(db: SqliteDatabase, orderId: number): boolean {
  const row = db
    .prepare(
      `SELECT id FROM picking_wave_orders
       WHERE outbound_order_id = ? AND status IN ('included','picking') LIMIT 1`,
    )
    .get(orderId) as { id: number } | undefined;
  return row != null;
}

export function requireWaveExists(db: SqliteDatabase, waveId: number): Record<string, unknown> {
  const row = db.prepare(`SELECT * FROM picking_waves WHERE id = ?`).get(waveId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new NotFoundError("WAVE_NOT_FOUND");
  return row;
}
