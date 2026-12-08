import { describe, expect, it } from "vitest";
import {
  compareLocationSequence,
  mergeStopsByLocation,
  naturalCompare,
  planVisitOrder,
  shortestPathCost,
  buildAdjacency,
} from "../src/services/routing/RoutingEngine.js";
import type { AllocationSnapshotItem, MappedPickStop } from "../src/services/routing/routingTypes.js";
import { assertNotLegacyRoutingBypass } from "../src/services/routing/legacyRoutingGuard.js";
import { ValidationError } from "../src/db/validation.js";

function snap(overrides: Partial<AllocationSnapshotItem> & Pick<AllocationSnapshotItem, "allocationId" | "locationId">): AllocationSnapshotItem {
  return {
    allocationId: overrides.allocationId,
    reservationId: overrides.reservationId ?? overrides.allocationId,
    orderLineId: overrides.orderLineId ?? 1,
    productId: overrides.productId ?? 1,
    locationId: overrides.locationId,
    locationCode: overrides.locationCode ?? `A-${overrides.locationId}`,
    batchNo: overrides.batchNo ?? null,
    quantity: overrides.quantity ?? 1,
    inventoryRelationId: overrides.inventoryRelationId ?? overrides.allocationId,
    aisle: overrides.aisle ?? "A",
    zone: overrides.zone ?? 1,
    level: overrides.level ?? 1,
    position: overrides.position ?? overrides.locationId,
    pickingPriority: overrides.pickingPriority ?? 0,
    locationStatus: "active",
    warehouseId: 1,
  };
}

function pick(overrides: Partial<MappedPickStop> & Pick<MappedPickStop, "locationId">): MappedPickStop {
  return {
    locationId: overrides.locationId,
    locationCode: overrides.locationCode ?? `LOC-${overrides.locationId}`,
    nodeId: overrides.nodeId ?? null,
    mappingStatus: overrides.mappingStatus ?? "virtual_mapped",
    aisle: overrides.aisle ?? "A",
    zone: overrides.zone ?? 1,
    level: overrides.level ?? 1,
    position: overrides.position ?? overrides.locationId,
    pickingPriority: overrides.pickingPriority ?? 0,
    x: overrides.x ?? null,
    y: overrides.y ?? null,
    sequenceHint: overrides.sequenceHint ?? 0,
    allocations: overrides.allocations ?? [],
    totalQuantity: overrides.totalQuantity ?? 1,
  };
}

describe("RoutingEngine (Stage 19.3)", () => {
  it("naturalCompare puts A-2 before A-10", () => {
    expect(naturalCompare("A-2", "A-10")).toBeLessThan(0);
  });

  it("LOCATION_SEQUENCE is stable and natural", () => {
    const picks = [
      pick({ locationId: 10, locationCode: "A-10", aisle: "A", position: 10 }),
      pick({ locationId: 2, locationCode: "A-2", aisle: "A", position: 2 }),
      pick({ locationId: 3, locationCode: "B-1", aisle: "B", position: 1 }),
    ];
    const ordered = [...picks].sort(compareLocationSequence);
    expect(ordered.map((p) => p.locationId)).toEqual([2, 10, 3]);
  });

  it("merges same location allocations without losing product/batch detail", () => {
    const items = [
      snap({ allocationId: 1, locationId: 5, productId: 1, batchNo: "B1", quantity: 2 }),
      snap({ allocationId: 2, locationId: 5, productId: 2, batchNo: "B2", quantity: 3 }),
    ];
    const stops = mergeStopsByLocation(items);
    expect(stops).toHaveLength(1);
    expect(stops[0]!.totalQuantity).toBe(5);
    expect(stops[0]!.allocations).toHaveLength(2);
    expect(stops[0]!.allocations.map((a) => a.productId)).toEqual([1, 2]);
  });

  it("ZONE_AISLE orders by zone then aisle", () => {
    const plan = planVisitOrder({
      strategyCode: "ZONE_AISLE",
      picks: [
        pick({ locationId: 1, zone: 2, aisle: "A" }),
        pick({ locationId: 2, zone: 1, aisle: "B" }),
        pick({ locationId: 3, zone: 1, aisle: "A" }),
      ],
      startNodeId: null,
      endNodeId: null,
      hasGraph: false,
      adj: new Map(),
      nodeById: new Map(),
    });
    expect(plan.orderedPicks.map((p) => p.locationId)).toEqual([3, 2, 1]);
  });

  it("NEAREST_NEIGHBOR picks closest coordinate with tie-breaker", () => {
    const plan = planVisitOrder({
      strategyCode: "NEAREST_NEIGHBOR",
      picks: [
        pick({ locationId: 1, x: 10, y: 0 }),
        pick({ locationId: 2, x: 1, y: 0 }),
        pick({ locationId: 3, x: 5, y: 0 }),
      ],
      startNodeId: 99,
      endNodeId: null,
      hasGraph: false,
      adj: new Map(),
      nodeById: new Map([[99, { id: 99, nodeType: "entrance", x: 0, y: 0 }]]),
    });
    expect(plan.orderedPicks.map((p) => p.locationId)).toEqual([2, 3, 1]);
  });

  it("shortestPathCost respects one-way edges and blocked edges", () => {
    const adj = buildAdjacency([
      { from: 1, to: 2, cost: 1, direction: "one_way", blocked: false },
      { from: 2, to: 3, cost: 1, direction: "one_way", blocked: true },
      { from: 2, to: 4, cost: 5, direction: "bidirectional", blocked: false },
    ]);
    expect(shortestPathCost(adj, 1, 2)).toBe(1);
    expect(shortestPathCost(adj, 2, 1)).toBe(Infinity);
    expect(shortestPathCost(adj, 1, 3)).toBe(Infinity);
    expect(shortestPathCost(adj, 1, 4)).toBe(6);
  });

  it("S_SHAPE is reserved and degrades with explanation", () => {
    const plan = planVisitOrder({
      strategyCode: "S_SHAPE",
      picks: [pick({ locationId: 1 }), pick({ locationId: 2 })],
      startNodeId: null,
      endNodeId: null,
      hasGraph: false,
      adj: new Map(),
      nodeById: new Map(),
    });
    expect(plan.strategyUsed).toBe("LOCATION_SEQUENCE");
    expect(plan.conflicts.some((c) => c.code === "strategy_not_implemented")).toBe(true);
  });

  it("legacy routing bypass guard rejects forbidden sources", () => {
    expect(() => assertNotLegacyRoutingBypass("location_code_sort_as_route")).toThrow(ValidationError);
  });
});
