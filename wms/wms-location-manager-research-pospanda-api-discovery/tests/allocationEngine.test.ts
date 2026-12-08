import { describe, expect, it } from "vitest";
import { rankAndAllocate } from "../src/services/allocation/AllocationEngine.js";
import type { AvailabilityCandidate } from "../src/services/allocation/allocationTypes.js";

function candidate(
  overrides: Partial<AvailabilityCandidate> & Pick<AvailabilityCandidate, "inventoryRelationId" | "locationId" | "available">,
): AvailabilityCandidate {
  return {
    inventoryRelationId: overrides.inventoryRelationId,
    productId: 1,
    locationId: overrides.locationId,
    locationCode: overrides.locationCode ?? `LOC-${overrides.locationId}`,
    warehouseId: 1,
    batchNo: overrides.batchNo ?? null,
    onHand: overrides.onHand ?? overrides.available,
    reserved: overrides.reserved ?? 0,
    available: overrides.available,
    receivedAt: overrides.receivedAt ?? "2026-01-01T00:00:00.000Z",
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    expiryDate: overrides.expiryDate ?? null,
    pickingPriority: overrides.pickingPriority ?? 0,
    locationRole: overrides.locationRole ?? "storage",
    locationStatus: overrides.locationStatus ?? "active",
    productIsActive: overrides.productIsActive ?? true,
    eligible: overrides.eligible ?? true,
    rejectionReason: overrides.rejectionReason ?? null,
  };
}

describe("rankAndAllocate (Stage 19.2)", () => {
  it("FIFO consumes oldest received first", () => {
    const all = [
      candidate({ inventoryRelationId: 1, locationId: 1, available: 5, receivedAt: "2026-02-01T00:00:00.000Z" }),
      candidate({ inventoryRelationId: 2, locationId: 2, available: 5, receivedAt: "2026-01-01T00:00:00.000Z" }),
    ];
    const result = rankAndAllocate(all, "FIFO", 6);
    const selected = result.filter((r) => r.selected);
    expect(selected).toHaveLength(2);
    expect(selected[0]!.inventoryRelationId).toBe(2);
    expect(selected[0]!.allocatedQuantity).toBe(5);
    expect(selected[1]!.inventoryRelationId).toBe(1);
    expect(selected[1]!.allocatedQuantity).toBe(1);
  });

  it("FEFO prefers earliest expiry when present", () => {
    const all = [
      candidate({ inventoryRelationId: 1, locationId: 1, available: 4, expiryDate: "2026-12-31" }),
      candidate({ inventoryRelationId: 2, locationId: 2, available: 4, expiryDate: "2026-06-30" }),
    ];
    const result = rankAndAllocate(all, "FEFO", 5);
    const selected = result.filter((r) => r.selected);
    expect(selected[0]!.inventoryRelationId).toBe(2);
    expect(selected[0]!.allocatedQuantity).toBe(4);
    expect(selected[1]!.inventoryRelationId).toBe(1);
    expect(selected[1]!.allocatedQuantity).toBe(1);
  });

  it("MIN_SPLIT prefers largest available bucket first", () => {
    const all = [
      candidate({ inventoryRelationId: 1, locationId: 1, available: 3 }),
      candidate({ inventoryRelationId: 2, locationId: 2, available: 8 }),
    ];
    const result = rankAndAllocate(all, "MIN_SPLIT", 5);
    const selected = result.filter((r) => r.selected);
    expect(selected[0]!.inventoryRelationId).toBe(2);
    expect(selected[0]!.allocatedQuantity).toBe(5);
  });

  it("includes ineligible rows with rejection reasons", () => {
    const all = [
      candidate({
        inventoryRelationId: 1,
        locationId: 1,
        available: 0,
        eligible: false,
        rejectionReason: "zero_available",
      }),
      candidate({ inventoryRelationId: 2, locationId: 2, available: 4 }),
    ];
    const result = rankAndAllocate(all, "FIFO", 2);
    const ineligible = result.find((r) => r.inventoryRelationId === 1)!;
    expect(ineligible.selected).toBe(false);
    expect(ineligible.rejectionReason).toBe("zero_available");
  });
});
