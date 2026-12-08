import type { SqliteDatabase } from "../../db/connection.js";
import { PickingTaskService } from "../picking/PickingTaskService.js";
import { RoutingService } from "../routing/RoutingService.js";
import type { WaveCandidateOrder, WaveStrategyCode } from "./waveTypes.js";

/**
 * Hard constraints vs soft preferences for wave membership.
 * Missing domain fields (carrier, hazard, temperature) are never fabricated.
 */
export class WaveCompatibilityService {
  private readonly routing: RoutingService;
  private readonly picking: PickingTaskService;

  constructor(private readonly db: SqliteDatabase) {
    this.routing = new RoutingService(db);
    this.picking = new PickingTaskService(db);
  }

  listCandidates(
    warehouseId: number,
    strategyCode: WaveStrategyCode,
    seedOrderId?: number | null,
  ): WaveCandidateOrder[] {
    const rows = this.db
      .prepare(
        `SELECT o.id, o.order_no, o.warehouse_id, o.status, o.priority, o.required_ship_date,
                r.id AS route_id, r.route_no, r.allocation_snapshot_hash, r.map_version,
                r.status AS route_status
         FROM outbound_orders o
         JOIN outbound_routes r ON r.outbound_order_id = o.id AND r.status = 'ready'
         WHERE o.warehouse_id = ?
           AND o.status = 'allocated'
         ORDER BY o.id`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;

    const seed = seedOrderId
      ? this.buildCandidate(rows.find((r) => Number(r.id) === seedOrderId) ?? null)
      : null;

    const candidates: WaveCandidateOrder[] = [];
    for (const row of rows) {
      const c = this.buildCandidate(row);
      if (!c) continue;
      if (seed) {
        this.scoreAgainstSeed(c, seed, strategyCode);
      } else {
        c.score = this.baseScore(c, strategyCode);
      }
      candidates.push(c);
    }

    return candidates.sort((a, b) => b.score - a.score || a.orderId - b.orderId);
  }

  private buildCandidate(row: Record<string, unknown> | null): WaveCandidateOrder | null {
    if (!row) return null;
    const orderId = Number(row.id);
    const hardFailures: string[] = [];
    const softWarnings: string[] = [];

    if (String(row.status) !== "allocated") hardFailures.push("order_not_allocated");
    if (String(row.route_status) !== "ready") hardFailures.push("route_stale");

    if (this.picking.hasActiveTask(orderId)) hardFailures.push("order_already_in_active_task");

    const inWave = this.db
      .prepare(
        `SELECT id FROM picking_wave_orders
         WHERE outbound_order_id = ? AND status IN ('included','picking') LIMIT 1`,
      )
      .get(orderId) as { id: number } | undefined;
    if (inWave) hardFailures.push("order_already_in_active_wave");

    const activeRes = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM inventory_reservations WHERE order_id = ? AND status = 'active'`,
      )
      .get(orderId) as { c: number };
    if (activeRes.c === 0) hardFailures.push("reservation_released");

    const snapshot = this.routing.loadAllocationSnapshot(orderId);
    const hash = this.routing.computeAllocationSnapshotHash(snapshot);
    if (hash !== String(row.allocation_snapshot_hash)) hardFailures.push("allocation_changed");

    const pickStops = this.db
      .prepare(
        `SELECT location_id, location_code_snapshot FROM outbound_route_stops
         WHERE route_id = ? AND stop_type = 'pick' ORDER BY sequence_no`,
      )
      .all(Number(row.route_id)) as Array<{ location_id: number | null; location_code_snapshot: string | null }>;

    const locationIds = pickStops
      .map((s) => s.location_id)
      .filter((id): id is number => id != null);
    const productIds = [...new Set(snapshot.map((s) => s.productId))];
    const totalQuantity = snapshot.reduce((sum, s) => sum + s.quantity, 0);

    if (pickStops.length === 0) hardFailures.push("route_has_no_pick_stops");

    return {
      orderId,
      orderNo: String(row.order_no),
      warehouseId: Number(row.warehouse_id),
      status: String(row.status),
      priority: String(row.priority),
      requiredShipDate: row.required_ship_date != null ? String(row.required_ship_date) : null,
      routeId: Number(row.route_id),
      routeNo: String(row.route_no),
      stopCount: pickStops.length,
      lineCount: snapshot.length,
      totalQuantity,
      locationIds,
      productIds,
      eligible: hardFailures.length === 0,
      hardFailures,
      softWarnings,
      score: 0,
      scoreBreakdown: {},
    };
  }

  private baseScore(c: WaveCandidateOrder, strategy: WaveStrategyCode): number {
    if (!c.eligible) return -1000;
    const priorityMap: Record<string, number> = { urgent: 40, high: 25, normal: 10, low: 0 };
    const priorityScore = priorityMap[c.priority] ?? 0;
    let shipScore = 0;
    if (c.requiredShipDate) {
      const days = Math.max(0, (Date.parse(c.requiredShipDate) - Date.now()) / 86400000);
      shipScore = Math.max(0, 30 - days);
    }
    const breakdown = {
      priority_score: priorityScore,
      required_ship_date_similarity: shipScore,
      order_count_penalty: 0,
      line_count_penalty: -c.lineCount * 0.1,
    };
    c.scoreBreakdown = breakdown;
    let score = Object.values(breakdown).reduce((a, b) => a + b, 0);
    if (strategy === "PRIORITY") score += priorityScore;
    if (strategy === "EARLIEST_SHIP_DATE") score += shipScore * 2;
    c.score = score;
    return score;
  }

  private scoreAgainstSeed(c: WaveCandidateOrder, seed: WaveCandidateOrder, strategy: WaveStrategyCode): void {
    this.baseScore(c, strategy);
    if (!c.eligible) {
      c.score = -1000;
      return;
    }
    const locOverlap = intersectionSize(c.locationIds, seed.locationIds);
    const prodOverlap = intersectionSize(c.productIds, seed.productIds);
    const zoneProxy = locOverlap; // no formal zone table — location overlap is the proxy
    const breakdown = {
      ...c.scoreBreakdown,
      location_overlap: locOverlap * 10,
      product_overlap: prodOverlap * 8,
      zone_overlap: zoneProxy * 5,
      route_similarity: locOverlap / Math.max(1, seed.locationIds.length) * 20,
    };
    if (strategy === "SAME_ROUTE" || strategy === "SAME_ZONE") {
      breakdown.location_overlap *= 2;
    }
    if (strategy === "SAME_PRODUCT") {
      breakdown.product_overlap *= 2;
    }
    c.scoreBreakdown = breakdown;
    c.score = Object.values(breakdown).reduce((a, b) => a + b, 0);
  }
}

function intersectionSize(a: number[], b: number[]): number {
  const set = new Set(b);
  return a.filter((x) => set.has(x)).length;
}
