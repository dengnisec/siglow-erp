import type {
  AllocationSnapshotItem,
  MappedPickStop,
  PlannedRouteStop,
  RouteConflictCode,
  RouteStrategyCode,
  RouteWarningCode,
} from "./routingTypes.js";

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function compareLocationSequence(a: MappedPickStop, b: MappedPickStop): number {
  const pri = b.pickingPriority - a.pickingPriority;
  if (pri !== 0) return pri;
  const aisle = naturalCompare(a.aisle, b.aisle);
  if (aisle !== 0) return aisle;
  if (a.zone !== b.zone) return a.zone - b.zone;
  if (a.level !== b.level) return a.level - b.level;
  if (a.position !== b.position) return a.position - b.position;
  const code = naturalCompare(a.locationCode, b.locationCode);
  if (code !== 0) return code;
  return a.locationId - b.locationId;
}

function aisleParity(aisle: string): number {
  const m = aisle.match(/(\d+)/);
  if (!m) return 0;
  return Number(m[1]) % 2;
}

export function compareZoneAisle(a: MappedPickStop, b: MappedPickStop): number {
  const pri = b.pickingPriority - a.pickingPriority;
  if (pri !== 0) return pri;
  if (a.zone !== b.zone) return a.zone - b.zone;
  const aisle = naturalCompare(a.aisle, b.aisle);
  if (aisle !== 0) return aisle;
  const reverse = aisleParity(a.aisle) === 1;
  if (a.zone === b.zone && a.aisle === b.aisle) {
    if (a.level !== b.level) return reverse ? b.level - a.level : a.level - b.level;
    if (a.position !== b.position) return reverse ? b.position - a.position : a.position - b.position;
  } else {
    if (a.level !== b.level) return a.level - b.level;
    if (a.position !== b.position) return a.position - b.position;
  }
  return a.locationId - b.locationId;
}

export function mergeStopsByLocation(items: AllocationSnapshotItem[]): MappedPickStop[] {
  const byLoc = new Map<number, MappedPickStop>();
  for (const item of items) {
    let stop = byLoc.get(item.locationId);
    if (!stop) {
      stop = {
        locationId: item.locationId,
        locationCode: item.locationCode,
        nodeId: null,
        mappingStatus: "unmapped",
        aisle: item.aisle,
        zone: item.zone,
        level: item.level,
        position: item.position,
        pickingPriority: item.pickingPriority,
        x: null,
        y: null,
        sequenceHint: 0,
        allocations: [],
        totalQuantity: 0,
      };
      byLoc.set(item.locationId, stop);
    }
    stop.allocations.push(item);
    stop.totalQuantity += item.quantity;
  }
  for (const stop of byLoc.values()) {
    stop.allocations.sort((a, b) => {
      if (a.productId !== b.productId) return a.productId - b.productId;
      const batch = (a.batchNo ?? "").localeCompare(b.batchNo ?? "");
      if (batch !== 0) return batch;
      return a.allocationId - b.allocationId;
    });
  }
  return [...byLoc.values()];
}

export interface GraphEdge {
  to: number;
  cost: number;
  blocked: boolean;
}

export function buildAdjacency(
  edges: Array<{ from: number; to: number; cost: number; direction: string; blocked: boolean }>,
): Map<number, GraphEdge[]> {
  const adj = new Map<number, GraphEdge[]>();
  const add = (from: number, to: number, cost: number, blocked: boolean) => {
    const list = adj.get(from) ?? [];
    list.push({ to, cost, blocked });
    adj.set(from, list);
  };
  for (const e of edges) {
    add(e.from, e.to, e.cost, e.blocked);
    if (e.direction === "bidirectional") add(e.to, e.from, e.cost, e.blocked);
  }
  return adj;
}

/** Dijkstra; returns cost or Infinity if unreachable. Non-negative weights only. */
export function shortestPathCost(
  adj: Map<number, GraphEdge[]>,
  from: number,
  to: number,
): number {
  if (from === to) return 0;
  const dist = new Map<number, number>();
  dist.set(from, 0);
  const pq: Array<{ id: number; d: number }> = [{ id: from, d: 0 }];
  while (pq.length > 0) {
    pq.sort((a, b) => a.d - b.d || a.id - b.id);
    const cur = pq.shift()!;
    if (cur.id === to) return cur.d;
    if ((dist.get(cur.id) ?? Infinity) < cur.d) continue;
    for (const edge of adj.get(cur.id) ?? []) {
      if (edge.blocked) continue;
      const nd = cur.d + edge.cost;
      if (nd < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, nd);
        pq.push({ id: edge.to, d: nd });
      }
    }
  }
  return Infinity;
}

function euclidean(a: MappedPickStop, b: MappedPickStop): number {
  if (a.x == null || a.y == null || b.x == null || b.y == null) {
    return Math.abs(a.sequenceHint - b.sequenceHint) || Math.abs(a.locationId - b.locationId);
  }
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function nearestNeighborOrder(
  picks: MappedPickStop[],
  start: MappedPickStop | null,
  costFn: (from: MappedPickStop, to: MappedPickStop) => number,
): { ordered: MappedPickStop[]; unreachable: MappedPickStop[] } {
  const remaining = [...picks];
  const ordered: MappedPickStop[] = [];
  const unreachable: MappedPickStop[] = [];
  let current = start;
  while (remaining.length > 0) {
    let bestIdx = -1;
    let bestCost = Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i]!;
      const cost = current ? costFn(current, cand) : cand.sequenceHint + cand.locationId * 1e-9;
      if (cost < bestCost || (cost === bestCost && cand.locationId < (remaining[bestIdx]?.locationId ?? Infinity))) {
        bestCost = cost;
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || !Number.isFinite(bestCost)) {
      unreachable.push(...remaining);
      break;
    }
    const next = remaining.splice(bestIdx, 1)[0]!;
    ordered.push(next);
    current = next;
  }
  return { ordered, unreachable };
}

export interface EnginePlanInput {
  strategyCode: RouteStrategyCode;
  picks: MappedPickStop[];
  startNodeId: number | null;
  endNodeId: number | null;
  hasGraph: boolean;
  adj: Map<number, GraphEdge[]>;
  nodeById: Map<number, { id: number; nodeType: string; x: number | null; y: number | null }>;
  manualLocationOrder?: number[] | null;
}

export interface EnginePlanResult {
  orderedPicks: MappedPickStop[];
  strategyUsed: RouteStrategyCode;
  degradedFrom: RouteStrategyCode | null;
  heuristic: boolean;
  usesRealMap: boolean;
  warnings: Array<{ code: RouteWarningCode; message: string }>;
  conflicts: Array<{ code: RouteConflictCode; message: string }>;
  explanation: Record<string, unknown>;
}

export function planVisitOrder(input: EnginePlanInput): EnginePlanResult {
  const warnings: EnginePlanResult["warnings"] = [];
  const conflicts: EnginePlanResult["conflicts"] = [];
  let strategyUsed = input.strategyCode;
  let degradedFrom: RouteStrategyCode | null = null;
  let heuristic = true;
  let usesRealMap = false;

  const hasAisleStructure = input.picks.some((p) => p.aisle.trim().length > 0);

  if (input.strategyCode === "S_SHAPE" || input.strategyCode === "RETURN") {
    conflicts.push({
      code: "strategy_not_implemented",
      message: `${input.strategyCode} is reserved and not enabled as a formal strategy in Stage 19.3`,
    });
    strategyUsed = "LOCATION_SEQUENCE";
    degradedFrom = input.strategyCode;
    warnings.push({
      code: "strategy_degraded",
      message: `${input.strategyCode} degraded to LOCATION_SEQUENCE`,
    });
  }

  if (strategyUsed === "ZONE_AISLE" && !hasAisleStructure) {
    degradedFrom = "ZONE_AISLE";
    strategyUsed = "LOCATION_SEQUENCE";
    warnings.push({
      code: "strategy_degraded",
      message: "ZONE_AISLE degraded to LOCATION_SEQUENCE because aisle structure is missing",
    });
  }

  if (strategyUsed === "SHORTEST_PATH" && !input.hasGraph) {
    degradedFrom = "SHORTEST_PATH";
    strategyUsed = "NEAREST_NEIGHBOR";
    warnings.push({
      code: "strategy_degraded",
      message: "SHORTEST_PATH degraded to NEAREST_NEIGHBOR because route graph is incomplete",
    });
    warnings.push({ code: "warehouse_map_missing", message: "No usable warehouse route edges" });
  }

  if (strategyUsed === "NEAREST_NEIGHBOR" || strategyUsed === "SHORTEST_PATH") {
    const coordsOk = input.picks.every((p) => (p.x != null && p.y != null) || p.nodeId != null);
    if (!coordsOk && !input.hasGraph) {
      degradedFrom = strategyUsed;
      strategyUsed = "LOCATION_SEQUENCE";
      warnings.push({
        code: "strategy_degraded",
        message: `${input.strategyCode} degraded to LOCATION_SEQUENCE (no coordinates/graph)`,
      });
    }
  }

  let ordered: MappedPickStop[] = [];

  if (input.strategyCode === "MANUAL" && input.manualLocationOrder) {
    const byId = new Map(input.picks.map((p) => [p.locationId, p]));
    const seen = new Set<number>();
    for (const locId of input.manualLocationOrder) {
      const stop = byId.get(locId);
      if (!stop) {
        conflicts.push({ code: "route_order_invalid", message: `Unknown location in manual order: ${locId}` });
        continue;
      }
      if (seen.has(locId)) {
        conflicts.push({ code: "duplicate_route_stop", message: `Duplicate location in manual order: ${locId}` });
        continue;
      }
      seen.add(locId);
      ordered.push(stop);
    }
    for (const p of input.picks) {
      if (!seen.has(p.locationId)) {
        conflicts.push({
          code: "missing_allocation_in_route",
          message: `Manual order missing location ${p.locationId}`,
        });
      }
    }
    strategyUsed = "MANUAL";
    heuristic = true;
  } else if (strategyUsed === "ZONE_AISLE") {
    ordered = [...input.picks].sort(compareZoneAisle);
    heuristic = true;
  } else if (strategyUsed === "NEAREST_NEIGHBOR" || strategyUsed === "SHORTEST_PATH") {
    const startPick =
      input.startNodeId != null
        ? ({
            locationId: -1,
            locationCode: "START",
            nodeId: input.startNodeId,
            mappingStatus: "mapped" as const,
            aisle: "",
            zone: 0,
            level: 0,
            position: 0,
            pickingPriority: 0,
            x: input.nodeById.get(input.startNodeId)?.x ?? null,
            y: input.nodeById.get(input.startNodeId)?.y ?? null,
            sequenceHint: 0,
            allocations: [],
            totalQuantity: 0,
          } satisfies MappedPickStop)
        : null;

    const costFn = (from: MappedPickStop, to: MappedPickStop): number => {
      if (strategyUsed === "SHORTEST_PATH" && input.hasGraph && from.nodeId != null && to.nodeId != null) {
        const c = shortestPathCost(input.adj, from.nodeId, to.nodeId);
        return c;
      }
      return euclidean(from, to);
    };

    const nn = nearestNeighborOrder(input.picks, startPick, costFn);
    ordered = nn.ordered;
    for (const u of nn.unreachable) {
      conflicts.push({
        code: "route_unreachable",
        message: `Location ${u.locationCode} unreachable from current route position`,
      });
    }
    usesRealMap = input.hasGraph && strategyUsed === "SHORTEST_PATH";
    heuristic = !usesRealMap;
    if (heuristic) {
      warnings.push({
        code: "estimated_cost_only",
        message: "Visit order uses estimated relative cost, not meter distance",
      });
    }
  } else {
    ordered = [...input.picks].sort(compareLocationSequence);
    strategyUsed = "LOCATION_SEQUENCE";
    heuristic = true;
  }

  if (heuristic) {
    warnings.push({
      code: "heuristic_route",
      message: "Route is heuristic (sequence / estimated cost), not claimed as globally optimal shortest path",
    });
  }

  if (input.startNodeId == null) {
    warnings.push({
      code: "missing_start_node",
      message: "No start node configured; using virtual warehouse start",
    });
    warnings.push({ code: "virtual_start_node", message: "Virtual start node applied" });
  }
  if (input.endNodeId == null) {
    warnings.push({
      code: "missing_end_node",
      message: "No end node configured; route ends after last pick",
    });
  }

  return {
    orderedPicks: ordered,
    strategyUsed,
    degradedFrom,
    heuristic,
    usesRealMap,
    warnings,
    conflicts,
    explanation: {
      requestedStrategy: input.strategyCode,
      strategyUsed,
      degradedFrom,
      heuristic,
      usesRealMap,
      pickStopCount: ordered.length,
      mergeNote: "Same location allocations merged into one pick stop with line-level detail retained",
      sortBasis:
        strategyUsed === "LOCATION_SEQUENCE"
          ? "picking_priority DESC, aisle natural, zone, level, position, location_code, location_id"
          : strategyUsed === "ZONE_AISLE"
            ? "picking_priority, zone, aisle, serpentine level/position, location_id"
            : strategyUsed === "MANUAL"
              ? "operator-provided location order"
              : "nearest-neighbor with deterministic location_id tie-breaker",
    },
  };
}

export function buildPlannedStops(
  plan: EnginePlanResult,
  startNodeId: number | null,
  endNodeId: number | null,
): PlannedRouteStop[] {
  const stops: PlannedRouteStop[] = [];
  let seq = 1;
  let cumulative = 0;

  stops.push({
    sequenceNo: seq++,
    stopType: "start",
    locationId: null,
    locationCode: null,
    nodeId: startNodeId,
    zoneId: null,
    allocationCount: 0,
    totalQuantity: 0,
    estimatedArrivalCost: 0,
    instruction: "Start route",
    explanation: { reason: startNodeId != null ? "configured_start_node" : "virtual_start" },
    allocations: [],
  });

  for (const pick of plan.orderedPicks) {
    const stepCost = 1;
    cumulative += stepCost;
    stops.push({
      sequenceNo: seq++,
      stopType: "pick",
      locationId: pick.locationId,
      locationCode: pick.locationCode,
      nodeId: pick.nodeId,
      zoneId: pick.zone,
      allocationCount: pick.allocations.length,
      totalQuantity: pick.totalQuantity,
      estimatedArrivalCost: cumulative,
      instruction: `Pick at ${pick.locationCode}`,
      explanation: {
        mappingStatus: pick.mappingStatus,
        aisle: pick.aisle,
        zone: pick.zone,
        level: pick.level,
        position: pick.position,
        why:
          plan.strategyUsed === "NEAREST_NEIGHBOR" || plan.strategyUsed === "SHORTEST_PATH"
            ? "Selected as lowest estimated cost from previous stop among remaining picks"
            : `Ordered by ${plan.strategyUsed}`,
        products: pick.allocations.map((a) => ({
          allocationId: a.allocationId,
          productId: a.productId,
          batchNo: a.batchNo,
          quantity: a.quantity,
          orderLineId: a.orderLineId,
        })),
      },
      allocations: pick.allocations,
    });
  }

  stops.push({
    sequenceNo: seq++,
    stopType: "end",
    locationId: null,
    locationCode: null,
    nodeId: endNodeId,
    zoneId: null,
    allocationCount: 0,
    totalQuantity: 0,
    estimatedArrivalCost: cumulative + 1,
    instruction: "End route",
    explanation: { reason: endNodeId != null ? "configured_end_node" : "after_last_pick" },
    allocations: [],
  });

  return stops;
}
