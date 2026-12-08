import type {
  AllocationLineCandidateResult,
  AllocationStrategyCode,
  AvailabilityCandidate,
  CandidateExplanation,
} from "./allocationTypes.js";

/** FIFO/FEFO date fallback: received_at if present, else the relation's created_at. */
function fifoKey(c: AvailabilityCandidate): string {
  return c.receivedAt ?? c.createdAt;
}

function compareFifo(a: AvailabilityCandidate, b: AvailabilityCandidate): number {
  const ka = fifoKey(a);
  const kb = fifoKey(b);
  if (ka !== kb) return ka < kb ? -1 : 1;
  return a.locationId - b.locationId;
}

function compareFefo(hasAnyExpiry: boolean, a: AvailabilityCandidate, b: AvailabilityCandidate): number {
  if (hasAnyExpiry) {
    const ea = a.expiryDate;
    const eb = b.expiryDate;
    if (ea !== eb) {
      if (ea == null) return 1;
      if (eb == null) return -1;
      return ea < eb ? -1 : 1;
    }
  }
  return compareFifo(a, b);
}

function compareMinSplit(a: AvailabilityCandidate, b: AvailabilityCandidate): number {
  if (a.available !== b.available) return b.available - a.available;
  return compareFifo(a, b);
}

function compareLocationPriority(a: AvailabilityCandidate, b: AvailabilityCandidate): number {
  if (a.pickingPriority !== b.pickingPriority) return a.pickingPriority - b.pickingPriority;
  return compareFifo(a, b);
}

/** Default composed strategy: FEFO -> FIFO -> MIN_SPLIT -> LOCATION_PRIORITY, in that tie-break order. */
function compareComposite(hasAnyExpiry: boolean, a: AvailabilityCandidate, b: AvailabilityCandidate): number {
  if (hasAnyExpiry) {
    const ea = a.expiryDate;
    const eb = b.expiryDate;
    if (ea !== eb) {
      if (ea == null) return 1;
      if (eb == null) return -1;
      return ea < eb ? -1 : 1;
    }
  }
  const fifo = compareFifo(a, b);
  if (fifo !== 0) return fifo;
  if (a.available !== b.available) return b.available - a.available;
  if (a.pickingPriority !== b.pickingPriority) return a.pickingPriority - b.pickingPriority;
  return a.locationId - b.locationId;
}

function explanationFor(
  strategyCode: AllocationStrategyCode,
  candidate: AvailabilityCandidate,
  rank: number,
  hasAnyExpiry: boolean,
): CandidateExplanation {
  let reasonCode: CandidateExplanation["reasonCode"];
  switch (strategyCode) {
    case "FEFO":
      reasonCode = hasAnyExpiry ? "fefo_earliest_expiry" : "no_expiry_degraded_to_fifo";
      break;
    case "FIFO":
      reasonCode = "fifo_oldest_received";
      break;
    case "MIN_SPLIT":
      reasonCode = "min_split_largest_available";
      break;
    case "LOCATION_PRIORITY":
      reasonCode = "location_priority";
      break;
    case "MANUAL":
      reasonCode = "manual_override";
      break;
    case "COMPOSITE":
    default:
      reasonCode = hasAnyExpiry ? "fefo_earliest_expiry" : "no_expiry_degraded_to_fifo";
      break;
  }
  return {
    strategy: strategyCode,
    rank,
    reasonCode,
    locationCode: candidate.locationCode,
    batchNo: candidate.batchNo,
    expiryDate: candidate.expiryDate,
    receivedAt: candidate.receivedAt,
    pickingPriority: candidate.pickingPriority,
    availableAtSelection: candidate.available,
  };
}

/**
 * Pure ranking + greedy consumption. Never touches the database. `allCandidates` should
 * include both eligible and ineligible rows (from AvailabilityService.listCandidates) so the
 * result can explain every rejection, not just the winners.
 */
export function rankAndAllocate(
  allCandidates: AvailabilityCandidate[],
  strategyCode: Exclude<AllocationStrategyCode, "MANUAL">,
  requestedQuantity: number,
): AllocationLineCandidateResult[] {
  const eligible = allCandidates.filter((c) => c.eligible);
  const hasAnyExpiry = eligible.some((c) => c.expiryDate != null);

  const comparator = (a: AvailabilityCandidate, b: AvailabilityCandidate): number => {
    switch (strategyCode) {
      case "FIFO":
        return compareFifo(a, b);
      case "FEFO":
        return compareFefo(hasAnyExpiry, a, b);
      case "MIN_SPLIT":
        return compareMinSplit(a, b);
      case "LOCATION_PRIORITY":
        return compareLocationPriority(a, b);
      case "COMPOSITE":
      default:
        return compareComposite(hasAnyExpiry, a, b);
    }
  };

  const sorted = [...eligible].sort(comparator);

  let remaining = requestedQuantity;
  const results: AllocationLineCandidateResult[] = [];
  let rank = 0;
  for (const candidate of sorted) {
    rank += 1;
    if (remaining > 0) {
      const take = Math.min(remaining, candidate.available);
      remaining -= take;
      results.push({
        inventoryRelationId: candidate.inventoryRelationId,
        locationId: candidate.locationId,
        locationCode: candidate.locationCode,
        batchNo: candidate.batchNo,
        availableQuantity: candidate.available,
        candidateRank: rank,
        selected: take > 0,
        allocatedQuantity: take,
        rejectionReason: take > 0 ? null : "zero_available",
        explanation: take > 0 ? explanationFor(strategyCode, candidate, rank, hasAnyExpiry) : null,
      });
    } else {
      results.push({
        inventoryRelationId: candidate.inventoryRelationId,
        locationId: candidate.locationId,
        locationCode: candidate.locationCode,
        batchNo: candidate.batchNo,
        availableQuantity: candidate.available,
        candidateRank: rank,
        selected: false,
        allocatedQuantity: 0,
        rejectionReason: "not_needed",
        explanation: null,
      });
    }
  }

  // Ineligible candidates: keep their original rejection reason, unranked.
  const ineligible = allCandidates.filter((c) => !c.eligible);
  for (const candidate of ineligible) {
    results.push({
      inventoryRelationId: candidate.inventoryRelationId,
      locationId: candidate.locationId,
      locationCode: candidate.locationCode,
      batchNo: candidate.batchNo,
      availableQuantity: candidate.available,
      candidateRank: null,
      selected: false,
      allocatedQuantity: 0,
      rejectionReason: candidate.rejectionReason,
      explanation: null,
    });
  }

  return results;
}
