import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import {
  buildAdjacency,
  buildPlannedStops,
  mergeStopsByLocation,
  planVisitOrder,
} from "./RoutingEngine.js";
import type {
  AllocationSnapshotItem,
  CommitRouteInput,
  CommitRouteResult,
  MappedPickStop,
  OrderRouteDetail,
  RoutePreviewResult,
  RouteStrategyCode,
} from "./routingTypes.js";
import { IMPLEMENTED_ROUTE_STRATEGIES } from "./routingTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function stableHash(parts: string[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

interface OrderRow {
  id: number;
  status: string;
  warehouse_id: number | null;
  routing_status: string;
}

/**
 * Stage 19.3 warehouse routing engine.
 * Never mutates Allocation / Reservation / on_hand / inventory revision / transactions / picked qty.
 */
export class RoutingService {
  constructor(private readonly db: SqliteDatabase) {}

  /** Re-align daily counters when sequence rows were cleared but entity rows remain (e.g. partial purge). */
  private syncSequenceFromExisting(
    seqTable: string,
    entityTable: string,
    noColumn: string,
    prefix: string,
    day: string,
  ): void {
    const likePrefix = `${prefix}-${day}-`;
    const row = this.db
      .prepare(
        `SELECT ${noColumn} AS no FROM ${entityTable} WHERE ${noColumn} LIKE ? ORDER BY ${noColumn} DESC LIMIT 1`,
      )
      .get(`${likePrefix}%`) as { no: string } | undefined;
    if (!row) return;
    const maxSeq = Number.parseInt(row.no.slice(likePrefix.length), 10);
    if (!Number.isFinite(maxSeq) || maxSeq < 1) return;
    this.db
      .prepare(
        `INSERT INTO ${seqTable} (day, last_seq) VALUES (?, ?)
         ON CONFLICT(day) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)`,
      )
      .run(day, maxSeq);
  }

  private nextSequence(
    table: string,
    prefix: string,
    digits: number,
    sync?: { entityTable: string; noColumn: string },
  ): string {
    const day = dayKey();
    if (sync) {
      this.syncSequenceFromExisting(table, sync.entityTable, sync.noColumn, prefix, day);
    }
    this.db
      .prepare(
        `INSERT INTO ${table} (day, last_seq) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (this.db.prepare(`SELECT last_seq AS s FROM ${table} WHERE day = ?`).get(day) as { s: number }).s;
    return `${prefix}-${day}-${String(seq).padStart(digits, "0")}`;
  }

  private allocateRunNo(): string {
    return this.nextSequence("outbound_route_run_sequences", "RTRUN", 6, {
      entityTable: "outbound_route_runs",
      noColumn: "run_no",
    });
  }

  private allocateRouteNo(): string {
    return this.nextSequence("outbound_route_sequences", "ROUTE", 6, {
      entityTable: "outbound_routes",
      noColumn: "route_no",
    });
  }

  private requireOrder(orderId: number): OrderRow {
    const row = this.db
      .prepare(
        `SELECT id, status, warehouse_id, COALESCE(routing_status, 'not_planned') AS routing_status
         FROM outbound_orders WHERE id = ?`,
      )
      .get(orderId) as OrderRow | undefined;
    if (!row) throw new NotFoundError("OUTBOUND_ORDER_NOT_FOUND");
    return row;
  }

  private assertStrategy(code: RouteStrategyCode): void {
    if (!IMPLEMENTED_ROUTE_STRATEGIES.has(code) && code !== "S_SHAPE" && code !== "RETURN") {
      throw new ValidationError("invalid strategyCode");
    }
  }

  private hasPickingTask(orderId: number): boolean {
    const table = this.db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'picking_tasks'`)
      .get() as { ok: number } | undefined;
    if (!table) return false;
    const row = this.db
      .prepare(
        `SELECT id FROM picking_tasks
         WHERE outbound_order_id = ? AND status IN ('created','assigned','in_progress','paused')
         LIMIT 1`,
      )
      .get(orderId) as { id: number } | undefined;
    return row != null;
  }

  loadAllocationSnapshot(orderId: number): AllocationSnapshotItem[] {
    return this.db
      .prepare(
        `SELECT
           a.id AS allocationId,
           a.reservation_id AS reservationId,
           a.order_line_id AS orderLineId,
           a.product_id AS productId,
           a.location_id AS locationId,
           l.location_code AS locationCode,
           a.batch_no AS batchNo,
           a.quantity AS quantity,
           a.inventory_relation_id AS inventoryRelationId,
           l.aisle AS aisle,
           l.zone AS zone,
           l.level AS level,
           l.position AS position,
           COALESCE(l.picking_priority, 0) AS pickingPriority,
           l.status AS locationStatus,
           l.warehouse_id AS warehouseId
         FROM outbound_allocations a
         JOIN locations l ON l.id = a.location_id
         WHERE a.order_id = ? AND a.status = 'active'
         ORDER BY a.id`,
      )
      .all(orderId) as AllocationSnapshotItem[];
  }

  computeAllocationSnapshotHash(items: AllocationSnapshotItem[]): string {
    const parts = items.map(
      (i) =>
        `${i.allocationId}:${i.reservationId ?? ""}:${i.productId}:${i.locationId}:${i.batchNo ?? ""}:${i.quantity}`,
    );
    return stableHash(parts);
  }

  computeMapVersion(warehouseId: number): string {
    const layout = this.db
      .prepare(
        `SELECT id, version, updated_at FROM warehouse_map_layouts
         WHERE warehouse_id = ? AND is_active = 1
         ORDER BY id DESC LIMIT 1`,
      )
      .get(warehouseId) as { id: number; version: number; updated_at: string } | undefined;
    const nodeAgg = this.db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m
         FROM warehouse_route_nodes WHERE warehouse_id = ?`,
      )
      .get(warehouseId) as { c: number; m: string };
    const edgeAgg = this.db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m
         FROM warehouse_route_edges WHERE warehouse_id = ?`,
      )
      .get(warehouseId) as { c: number; m: string };
    return stableHash([
      String(warehouseId),
      layout ? `L${layout.id}:v${layout.version}:${layout.updated_at}` : "L0",
      `N${nodeAgg.c}:${nodeAgg.m}`,
      `E${edgeAgg.c}:${edgeAgg.m}`,
    ]);
  }

  private mapLocations(warehouseId: number, picks: MappedPickStop[]): MappedPickStop[] {
    const nodes = this.db
      .prepare(
        `SELECT id, location_id, node_type, x, y, sequence_hint, is_active, is_pickable
         FROM warehouse_route_nodes
         WHERE warehouse_id = ? AND location_id IS NOT NULL`,
      )
      .all(warehouseId) as Array<{
      id: number;
      location_id: number;
      node_type: string;
      x: number | null;
      y: number | null;
      sequence_hint: number;
      is_active: number;
      is_pickable: number;
    }>;

    const byLocation = new Map<number, typeof nodes>();
    for (const n of nodes) {
      const list = byLocation.get(n.location_id) ?? [];
      list.push(n);
      byLocation.set(n.location_id, list);
    }

    // Optional map binding centers as coordinate fallback
    const bindings = this.db
      .prepare(
        `SELECT b.location_id AS location_id,
                (blk.x + blk.width / 2.0) AS cx,
                (blk.y + blk.height / 2.0) AS cy
         FROM warehouse_map_location_bindings b
         JOIN warehouse_map_blocks blk ON blk.id = b.block_id
         JOIN warehouse_map_layouts lay ON lay.id = b.layout_id
         WHERE lay.warehouse_id = ? AND lay.is_active = 1`,
      )
      .all(warehouseId) as Array<{ location_id: number; cx: number; cy: number }>;
    const bindingXY = new Map(bindings.map((b) => [b.location_id, { x: b.cx, y: b.cy }]));

    for (const pick of picks) {
      const list = byLocation.get(pick.locationId) ?? [];
      if (list.length > 1) {
        pick.mappingStatus = "ambiguous";
        pick.nodeId = null;
      } else if (list.length === 1) {
        const n = list[0]!;
        if (!n.is_active) {
          pick.mappingStatus = "inactive_node";
          pick.nodeId = n.id;
        } else {
          pick.mappingStatus = "mapped";
          pick.nodeId = n.id;
          pick.x = n.x;
          pick.y = n.y;
          pick.sequenceHint = n.sequence_hint;
        }
      } else {
        const xy = bindingXY.get(pick.locationId);
        if (xy) {
          pick.mappingStatus = "virtual_mapped";
          pick.x = xy.x;
          pick.y = xy.y;
          pick.nodeId = null;
        } else {
          pick.mappingStatus = "virtual_mapped";
          pick.sequenceHint = pick.pickingPriority * 1000 + pick.zone * 100 + pick.level * 10 + pick.position;
          pick.nodeId = null;
        }
      }
    }
    return picks;
  }

  private loadProfile(warehouseId: number, profileId: number | null | undefined) {
    if (profileId != null) {
      const row = this.db
        .prepare(
          `SELECT * FROM warehouse_route_profiles WHERE id = ? AND warehouse_id = ? AND is_active = 1`,
        )
        .get(profileId, warehouseId) as Record<string, unknown> | undefined;
      if (!row) throw new ValidationError("ROUTE_PROFILE_NOT_FOUND");
      return row;
    }
    return (
      (this.db
        .prepare(
          `SELECT * FROM warehouse_route_profiles
           WHERE warehouse_id = ? AND is_default = 1 AND is_active = 1
           ORDER BY id LIMIT 1`,
        )
        .get(warehouseId) as Record<string, unknown> | undefined) ?? null
    );
  }

  private loadGraph(warehouseId: number) {
    const nodeRows = this.db
      .prepare(
        `SELECT id, node_type, x, y FROM warehouse_route_nodes
         WHERE warehouse_id = ? AND is_active = 1`,
      )
      .all(warehouseId) as Array<{ id: number; node_type: string; x: number | null; y: number | null }>;
    const edgeRows = this.db
      .prepare(
        `SELECT from_node_id AS fromId, to_node_id AS toId, travel_cost AS cost, direction,
                CASE WHEN is_active = 0 OR restriction_code IN ('blocked', 'temporary_closed') THEN 1 ELSE 0 END AS blocked
         FROM warehouse_route_edges WHERE warehouse_id = ?`,
      )
      .all(warehouseId) as Array<{
      fromId: number;
      toId: number;
      cost: number;
      direction: string;
      blocked: number;
    }>;
    const adj = buildAdjacency(
      edgeRows.map((e) => ({
        from: e.fromId,
        to: e.toId,
        cost: e.cost,
        direction: e.direction,
        blocked: e.blocked === 1,
      })),
    );
    const nodeById = new Map(nodeRows.map((n) => [n.id, { id: n.id, nodeType: n.node_type, x: n.x, y: n.y }]));
    return { adj, nodeById, hasGraph: edgeRows.length > 0 && nodeRows.length > 0 };
  }

  private ensureEligible(order: OrderRow, forCommit: boolean): {
    incomplete: boolean;
    snapshot: AllocationSnapshotItem[];
  } {
    if (order.warehouse_id == null) throw new ValidationError("ORDER_MISSING_WAREHOUSE");
    if (this.hasPickingTask(order.id)) throw new ValidationError("PICKING_TASK_EXISTS");

    const snapshot = this.loadAllocationSnapshot(order.id);
    const activeRes = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
      )
      .get(order.id) as { c: number };

    if (order.status === "on_hold") {
      if (forCommit) throw new ValidationError("ORDER_ON_HOLD_ROUTE_FORBIDDEN");
      return { incomplete: true, snapshot };
    }

    if (order.status !== "allocated") {
      if (forCommit) throw new ValidationError("ORDER_NOT_ALLOCATED");
      if (!["ready", "planning", "allocated"].includes(order.status)) {
        throw new ValidationError("ORDER_NOT_READY_FOR_ROUTING");
      }
    }

    if (snapshot.length === 0 || activeRes.c === 0) {
      if (forCommit) throw new ValidationError("NO_ACTIVE_ALLOCATIONS");
      return { incomplete: true, snapshot };
    }

    for (const item of snapshot) {
      if (item.warehouseId !== order.warehouse_id) {
        throw new ValidationError("location_warehouse_mismatch");
      }
      if (item.locationStatus !== "active") {
        throw new ValidationError("location_inactive");
      }
    }

    return { incomplete: order.status !== "allocated", snapshot };
  }

  private buildPreviewToken(hash: string, mapVersion: string, strategy: string): string {
    return stableHash([hash, mapVersion, strategy, "preview"]);
  }

  preview(
    orderId: number,
    strategyCode: RouteStrategyCode,
    routeProfileId?: number | null,
    manualStopOrder?: number[] | null,
  ): RoutePreviewResult {
    const id = validatePositiveInt("orderId", orderId);
    this.assertStrategy(strategyCode);
    const order = this.requireOrder(id);
    const { incomplete, snapshot } = this.ensureEligible(order, false);
    if (order.warehouse_id == null) throw new ValidationError("ORDER_MISSING_WAREHOUSE");

    const warehouseId = order.warehouse_id;
    const profile = this.loadProfile(warehouseId, routeProfileId);
    const effectiveStrategy =
      strategyCode === "MANUAL"
        ? "MANUAL"
        : ((profile?.strategy_code as RouteStrategyCode | undefined) ?? strategyCode);

    const mapVersion = this.computeMapVersion(warehouseId);
    const allocationSnapshotHash = this.computeAllocationSnapshotHash(snapshot);
    let picks = mergeStopsByLocation(snapshot);
    picks = this.mapLocations(warehouseId, picks);

    const warnings: RoutePreviewResult["warnings"] = [];
    const conflicts: RoutePreviewResult["conflicts"] = [];

    for (const p of picks) {
      if (p.mappingStatus === "ambiguous") {
        conflicts.push({
          code: "location_node_ambiguous",
          message: `Location ${p.locationCode} maps to multiple route nodes`,
        });
      } else if (p.mappingStatus === "inactive_node") {
        warnings.push({
          code: "location_node_missing",
          message: `Location ${p.locationCode} node is inactive; using heuristic placement`,
        });
      } else if (p.mappingStatus === "unmapped") {
        warnings.push({
          code: "location_node_missing",
          message: `Location ${p.locationCode} has no route node; virtual mapping applied`,
        });
      }
    }

    const graph = this.loadGraph(warehouseId);
    const startNodeId = (profile?.start_node_id as number | null | undefined) ?? null;
    const endNodeId = (profile?.end_node_id as number | null | undefined) ?? null;

    const plan = planVisitOrder({
      strategyCode: effectiveStrategy,
      picks,
      startNodeId,
      endNodeId,
      hasGraph: graph.hasGraph,
      adj: graph.adj,
      nodeById: graph.nodeById,
      ...(manualStopOrder !== undefined ? { manualLocationOrder: manualStopOrder } : {}),
    });
    warnings.push(...plan.warnings);
    conflicts.push(...plan.conflicts);

    if (incomplete) {
      warnings.push({
        code: "incomplete_allocation",
        message: "Order is not fully allocated; preview only — cannot commit ready route",
      });
    }

    const stops = buildPlannedStops(plan, startNodeId, endNodeId);
    const pickStops = stops.filter((s) => s.stopType === "pick");
    const estimatedCost = pickStops.reduce((acc, s) => acc + (s.estimatedArrivalCost ?? 0), 0);

    return {
      orderId: id,
      warehouseId,
      strategyCode: plan.strategyUsed,
      routeProfileId: (profile?.id as number | undefined) ?? routeProfileId ?? null,
      mapVersion,
      allocationSnapshotHash,
      previewToken: this.buildPreviewToken(allocationSnapshotHash, mapVersion, plan.strategyUsed),
      heuristic: plan.heuristic,
      usesRealMap: plan.usesRealMap,
      estimatedCost,
      estimatedDistance: null,
      stopCount: stops.length,
      locationCount: pickStops.length,
      stops,
      warnings,
      conflicts,
      explanation: {
        ...plan.explanation,
        incomplete,
        mapVersion,
        allocationSnapshotHash,
        note: "Estimated cost is relative units, not meters, unless a calibrated graph exists",
      },
      incomplete,
    };
  }

  commit(input: CommitRouteInput): CommitRouteResult {
    const orderId = validatePositiveInt("orderId", input.orderId);
    this.assertStrategy(input.strategyCode);

    const run = this.db.transaction(() => {
      const order = this.requireOrder(orderId);
      const { incomplete, snapshot } = this.ensureEligible(order, true);
      if (incomplete) throw new ValidationError("ORDER_NOT_ALLOCATED");
      if (order.warehouse_id == null) throw new ValidationError("ORDER_MISSING_WAREHOUSE");

      const warehouseId = order.warehouse_id;
      const preview = this.preview(
        orderId,
        input.strategyCode,
        input.routeProfileId,
        input.manualStopOrder,
      );

      if (
        preview.conflicts.some((c) =>
          [
            "route_unreachable",
            "location_node_ambiguous",
            "missing_allocation_in_route",
            "route_order_invalid",
            "duplicate_route_stop",
          ].includes(c.code),
        )
      ) {
        throw new ValidationError("ROUTE_CONFLICT");
      }

      const currentHash = this.computeAllocationSnapshotHash(snapshot);
      const currentMap = this.computeMapVersion(warehouseId);
      if (currentHash !== preview.allocationSnapshotHash) {
        throw new ValidationError("allocation_snapshot_changed");
      }
      if (currentMap !== preview.mapVersion) {
        throw new ValidationError("warehouse_map_changed");
      }
      if (input.previewToken && input.previewToken !== preview.previewToken) {
        const alt = this.buildPreviewToken(currentHash, currentMap, input.strategyCode);
        if (input.previewToken !== alt) {
          throw new ValidationError("allocation_snapshot_changed");
        }
      }

      this.db
        .prepare(
          `UPDATE outbound_routes SET status = 'stale', updated_at = ?
           WHERE outbound_order_id = ? AND status = 'ready'`,
        )
        .run(nowIso(), orderId);

      const ts = nowIso();
      const runNo = this.allocateRunNo();
      const routeNo = this.allocateRouteNo();
      const allocationRunId = this.db
        .prepare(
          `SELECT id FROM outbound_allocation_runs WHERE order_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(orderId) as { id: number } | undefined;

      const runStatus = preview.warnings.length > 0 ? "completed_with_warnings" : "completed";

      const runInfo = this.db
        .prepare(
          `INSERT INTO outbound_route_runs (
             run_no, outbound_order_id, allocation_run_id, route_profile_id, strategy_code,
             status, map_version, allocation_snapshot_hash, started_at, completed_at,
             stop_count, location_count, estimated_cost, estimated_distance,
             warning_count, conflict_count, trigger_type, is_preview, explanation_json,
             created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          runNo,
          orderId,
          allocationRunId?.id ?? null,
          preview.routeProfileId,
          preview.strategyCode,
          runStatus,
          preview.mapVersion,
          preview.allocationSnapshotHash,
          ts,
          ts,
          preview.stopCount,
          preview.locationCount,
          preview.estimatedCost,
          preview.warnings.length,
          preview.conflicts.length,
          input.triggerType ?? "manual",
          JSON.stringify(preview.explanation),
          input.actor ?? null,
          ts,
        );
      const runId = Number(runInfo.lastInsertRowid);

      const startNodeId = preview.stops.find((s) => s.stopType === "start")?.nodeId ?? null;
      const endNodeId = preview.stops.find((s) => s.stopType === "end")?.nodeId ?? null;

      const routeInfo = this.db
        .prepare(
          `INSERT INTO outbound_routes (
             route_no, route_run_id, outbound_order_id, warehouse_id, status,
             start_node_id, end_node_id, estimated_cost, estimated_distance, stop_count,
             allocation_snapshot_hash, map_version, strategy_code, explanation_json,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          routeNo,
          runId,
          orderId,
          warehouseId,
          startNodeId,
          endNodeId,
          preview.estimatedCost,
          preview.stopCount,
          preview.allocationSnapshotHash,
          preview.mapVersion,
          preview.strategyCode,
          JSON.stringify(preview.explanation),
          ts,
          ts,
        );
      const routeId = Number(routeInfo.lastInsertRowid);

      const insertStop = this.db.prepare(
        `INSERT INTO outbound_route_stops (
           route_id, sequence_no, node_id, zone_id, location_id, location_code_snapshot,
           stop_type, allocation_count, total_quantity, estimated_arrival_cost,
           instruction, explanation_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertLink = this.db.prepare(
        `INSERT INTO outbound_route_stop_allocations (
           route_stop_id, allocation_id, reservation_id, outbound_order_line_id,
           product_id, batch_no, quantity, sequence_within_stop, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const stop of preview.stops) {
        const stopRes = insertStop.run(
          routeId,
          stop.sequenceNo,
          stop.nodeId,
          stop.zoneId,
          stop.locationId,
          stop.locationCode,
          stop.stopType,
          stop.allocationCount,
          stop.totalQuantity,
          stop.estimatedArrivalCost,
          stop.instruction,
          JSON.stringify(stop.explanation),
          ts,
          ts,
        );
        const stopId = Number(stopRes.lastInsertRowid);
        let within = 1;
        for (const a of stop.allocations) {
          insertLink.run(
            stopId,
            a.allocationId,
            a.reservationId,
            a.orderLineId,
            a.productId,
            a.batchNo,
            a.quantity,
            within++,
            ts,
          );
        }
      }

      this.db
        .prepare(`UPDATE outbound_orders SET routing_status = 'ready', updated_at = ? WHERE id = ?`)
        .run(ts, orderId);

      this.writeEvent(orderId, routeId, runId, "route_committed", input.actor ?? null, `Route ${routeNo} ready`, {
        routeNo,
        runNo,
        strategy: preview.strategyCode,
      });

      const statusCheck = this.db.prepare(`SELECT status FROM outbound_orders WHERE id = ?`).get(orderId) as {
        status: string;
      };
      if (statusCheck.status !== "allocated") {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }

      return {
        routeId,
        routeNo,
        runId,
        runNo,
        status: "ready",
        stopCount: preview.stopCount,
        allocationSnapshotHash: preview.allocationSnapshotHash,
        mapVersion: preview.mapVersion,
      };
    });

    return run.immediate();
  }

  recalculate(orderId: number, actor?: string | null, reason?: string | null): CommitRouteResult {
    const id = validatePositiveInt("orderId", orderId);
    const detail = this.getOrderRouteDetail(id);
    const active = detail.active_route;
    const strategy = (active?.strategy_code as RouteStrategyCode | undefined) ?? "LOCATION_SEQUENCE";
    const profileId = null;
    this.markRoutesStale(id, "recalculate", actor, reason);
    return this.commit({
      orderId: id,
      strategyCode: strategy,
      routeProfileId: profileId,
      actor: actor ?? null,
      triggerType: "recalculate",
    });
  }

  markRoutesStale(
    orderId: number,
    reason: string,
    actor?: string | null,
    message?: string | null,
  ): number {
    const ts = nowIso();
    const result = this.db
      .prepare(
        `UPDATE outbound_routes SET status = 'stale', updated_at = ?
         WHERE outbound_order_id = ? AND status IN ('ready', 'draft')`,
      )
      .run(ts, orderId);
    this.db
      .prepare(`UPDATE outbound_orders SET routing_status = 'stale', updated_at = ? WHERE id = ?`)
      .run(ts, orderId);
    if (result.changes > 0) {
      this.writeEvent(orderId, null, null, "route_stale", actor ?? null, message ?? reason, { reason });
    }
    return result.changes;
  }

  /** Call when allocations/reservations change for an order. */
  onAllocationChanged(orderId: number, actor?: string | null): void {
    this.markRoutesStale(orderId, "allocation_changed", actor, "Allocation or reservation changed");
  }

  getOrderRouteDetail(orderId: number): OrderRouteDetail {
    const id = validatePositiveInt("orderId", orderId);
    const order = this.requireOrder(id);
    const routes = this.db
      .prepare(`SELECT * FROM outbound_routes WHERE outbound_order_id = ? ORDER BY id DESC`)
      .all(id) as Array<Record<string, unknown>>;
    const runs = this.db
      .prepare(`SELECT * FROM outbound_route_runs WHERE outbound_order_id = ? ORDER BY id DESC`)
      .all(id) as Array<Record<string, unknown>>;
    const active = routes.find((r) => r.status === "ready") ?? null;
    let stops: Array<Record<string, unknown>> = [];
    let stopAllocations: Array<Record<string, unknown>> = [];
    if (active) {
      stops = this.db
        .prepare(`SELECT * FROM outbound_route_stops WHERE route_id = ? ORDER BY sequence_no`)
        .all(active.id) as Array<Record<string, unknown>>;
      stopAllocations = this.db
        .prepare(
          `SELECT sa.*, p.reference AS product_reference, p.barcode AS product_barcode
           FROM outbound_route_stop_allocations sa
           JOIN products p ON p.id = sa.product_id
           JOIN outbound_route_stops s ON s.id = sa.route_stop_id
           WHERE s.route_id = ?
           ORDER BY s.sequence_no, sa.sequence_within_stop`,
        )
        .all(active.id) as Array<Record<string, unknown>>;
    }
    return {
      order_id: id,
      routing_status: order.routing_status,
      routes,
      runs,
      active_route: active,
      stops,
      stop_allocations: stopAllocations,
    };
  }

  getRouteDetail(routeId: number): Record<string, unknown> {
    const id = validatePositiveInt("routeId", routeId);
    const route = this.db.prepare(`SELECT * FROM outbound_routes WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!route) throw new NotFoundError("ROUTE_NOT_FOUND");
    const stops = this.db
      .prepare(`SELECT * FROM outbound_route_stops WHERE route_id = ? ORDER BY sequence_no`)
      .all(id) as Array<Record<string, unknown>>;
    const stopAllocations = this.db
      .prepare(
        `SELECT sa.*, p.reference AS product_reference
         FROM outbound_route_stop_allocations sa
         JOIN products p ON p.id = sa.product_id
         JOIN outbound_route_stops s ON s.id = sa.route_stop_id
         WHERE s.route_id = ?
         ORDER BY s.sequence_no, sa.sequence_within_stop`,
      )
      .all(id) as Array<Record<string, unknown>>;
    return { route, stops, stop_allocations: stopAllocations };
  }

  listProfiles(warehouseId: number): Array<Record<string, unknown>> {
    const id = validatePositiveInt("warehouseId", warehouseId);
    return this.db
      .prepare(
        `SELECT * FROM warehouse_route_profiles WHERE warehouse_id = ? AND is_active = 1 ORDER BY is_default DESC, id`,
      )
      .all(id) as Array<Record<string, unknown>>;
  }

  ensureDefaultProfile(warehouseId: number): number {
    const existing = this.db
      .prepare(
        `SELECT id FROM warehouse_route_profiles WHERE warehouse_id = ? AND profile_code = 'DEFAULT'`,
      )
      .get(warehouseId) as { id: number } | undefined;
    if (existing) return existing.id;
    const ts = nowIso();
    const res = this.db
      .prepare(
        `INSERT INTO warehouse_route_profiles (
           warehouse_id, profile_code, profile_name, start_node_id, end_node_id,
           strategy_code, return_to_start, prefer_same_zone, avoid_floor_changes,
           is_default, is_active, config_json, created_at, updated_at
         ) VALUES (?, 'DEFAULT', 'Default heuristic', NULL, NULL, 'LOCATION_SEQUENCE', 0, 1, 1, 1, 1, NULL, ?, ?)`,
      )
      .run(warehouseId, ts, ts);
    return Number(res.lastInsertRowid);
  }

  private writeEvent(
    orderId: number,
    routeId: number | null,
    runId: number | null,
    eventType: string,
    actor: string | null,
    message: string,
    metadata: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO outbound_route_events (
           outbound_order_id, route_id, route_run_id, event_type, actor, message, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(orderId, routeId, runId, eventType, actor, message, JSON.stringify(metadata), nowIso());
  }
}
