/**
 * Server-side QuickCount difference engine.
 * Never trusts PDA differenceSummary — recompute from expected + actual entries.
 * Quantities compared via minor+scale (no Math.round / binary double compare).
 */
import { createHash } from "node:crypto";
import {
  addQuantity,
  alignQuantity,
  normalizeQuantity,
  subtractQuantity,
  toCanonical,
  type QuantityValue,
} from "./quantityMath.js";

export type ComparisonMode = "EXPECTED_COMPARISON" | "ACTUAL_ONLY";

export type DifferenceKind =
  | "MATCHED"
  | "SHORTAGE"
  | "OVERAGE"
  | "MISSING"
  | "UNEXPECTED"
  | "UNKNOWN"
  | "COUNTED";

export interface ExpectedLineInput {
  barcode: string;
  /** Legacy integer expected when scale=0. Prefer expectedQuantityMinor. */
  expectedQuantity: number;
  expectedQuantityMinor?: number;
  decimalScale?: number;
  productId?: string | null;
  productCode?: string | null;
  productName?: string | null;
  locationCode?: string | null;
  unit?: string | null;
}

export interface ActualAggregateInput {
  barcode: string;
  /** Legacy integer actual when scale=0. Prefer actualQuantityMinor. */
  actualQuantity: number;
  actualQuantityMinor?: number;
  decimalScale?: number;
  isUnknown?: boolean;
  tempName?: string | null;
  productCode?: string | null;
  productName?: string | null;
  locationCode?: string | null;
  entryCount?: number;
}

export interface DifferenceLineResult {
  barcode: string;
  kind: DifferenceKind;
  expectedQuantity: number;
  actualQuantity: number;
  difference: number;
  expectedCanonical?: string;
  actualCanonical?: string;
  differenceCanonical?: string;
  productCode?: string | null | undefined;
  productName?: string | null | undefined;
  locationCode?: string | null | undefined;
  entryCount?: number | undefined;
}

export interface DifferenceSummaryResult {
  comparisonMode: ComparisonMode;
  lines: DifferenceLineResult[];
  expectedSkuCount: number;
  actualSkuCount: number;
  matchedCount: number;
  shortageCount: number;
  overageCount: number;
  missingCount: number;
  unexpectedCount: number;
  unknownCount: number;
  countedCount: number;
  totalDifferenceQty: number;
  checksum: string;
}

function qtyOfExpected(e: ExpectedLineInput): QuantityValue {
  if (typeof e.expectedQuantityMinor === "number") {
    return normalizeQuantity({
      minor: e.expectedQuantityMinor,
      scale: e.decimalScale ?? 0,
    });
  }
  return normalizeQuantity({ minor: e.expectedQuantity, scale: 0 });
}

function qtyOfActual(a: ActualAggregateInput): QuantityValue {
  if (typeof a.actualQuantityMinor === "number") {
    return normalizeQuantity({
      minor: a.actualQuantityMinor,
      scale: a.decimalScale ?? 0,
    });
  }
  return normalizeQuantity({ minor: a.actualQuantity, scale: 0 });
}

/** Legacy int field: only when scale=0; else 0 (canonical carries the value). */
function legacyInt(q: QuantityValue): number {
  return q.scale === 0 ? q.minor : 0;
}

function countKind(lines: DifferenceLineResult[], kind: DifferenceKind): number {
  return lines.filter((l) => l.kind === kind).length;
}

function stableChecksum(summary: Omit<DifferenceSummaryResult, "checksum">): string {
  const payload = {
    comparisonMode: summary.comparisonMode,
    matched: summary.matchedCount,
    shortage: summary.shortageCount,
    overage: summary.overageCount,
    missing: summary.missingCount,
    unexpected: summary.unexpectedCount,
    unknown: summary.unknownCount,
    counted: summary.countedCount,
    totalDifferenceQty: summary.totalDifferenceQty,
    lines: summary.lines.map((l) => ({
      barcode: l.barcode,
      kind: l.kind,
      expectedCanonical: l.expectedCanonical,
      actualCanonical: l.actualCanonical,
      differenceCanonical: l.differenceCanonical,
      expectedQuantity: l.expectedQuantity,
      actualQuantity: l.actualQuantity,
      difference: l.difference,
    })),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function computeDifferenceSummary(args: {
  comparisonMode: ComparisonMode;
  expected: ExpectedLineInput[];
  actual: ActualAggregateInput[];
}): DifferenceSummaryResult {
  if (args.comparisonMode === "ACTUAL_ONLY") {
    return computeActualOnly(args.actual);
  }
  return computeExpectedComparison(args.expected, args.actual);
}

function computeActualOnly(actual: ActualAggregateInput[]): DifferenceSummaryResult {
  const lines: DifferenceLineResult[] = [];
  for (const a of actual) {
    const q = qtyOfActual(a);
    if (q.minor <= 0) continue;
    const kind: DifferenceKind = a.isUnknown ? "UNKNOWN" : "COUNTED";
    lines.push({
      barcode: a.barcode.trim(),
      kind,
      expectedQuantity: 0,
      actualQuantity: legacyInt(q),
      difference: 0,
      expectedCanonical: "0",
      actualCanonical: toCanonical(q),
      differenceCanonical: "0",
      productCode: a.productCode,
      productName: a.tempName ?? a.productName,
      locationCode: a.locationCode,
      entryCount: a.entryCount ?? 1,
    });
  }
  lines.sort((x, y) => x.barcode.localeCompare(y.barcode));
  const base = {
    comparisonMode: "ACTUAL_ONLY" as const,
    lines,
    expectedSkuCount: 0,
    actualSkuCount: lines.length,
    matchedCount: 0,
    shortageCount: 0,
    overageCount: 0,
    missingCount: 0,
    unexpectedCount: 0,
    unknownCount: countKind(lines, "UNKNOWN"),
    countedCount: countKind(lines, "COUNTED"),
    totalDifferenceQty: 0,
  };
  return { ...base, checksum: stableChecksum(base) };
}

function computeExpectedComparison(
  expected: ExpectedLineInput[],
  actual: ActualAggregateInput[],
): DifferenceSummaryResult {
  const expMap = new Map<string, ExpectedLineInput>();
  for (const e of expected) {
    const bc = e.barcode.trim();
    if (bc) expMap.set(bc, e);
  }
  const actMap = new Map<string, ActualAggregateInput>();
  for (const a of actual) {
    const bc = a.barcode.trim();
    if (bc) actMap.set(bc, a);
  }
  const barcodes = new Set([...expMap.keys(), ...actMap.keys()]);
  const lines: DifferenceLineResult[] = [];
  let totalDiffAbsMinor = 0;

  for (const bc of barcodes) {
    const e = expMap.get(bc);
    const a = actMap.get(bc);
    const expectedQty = e ? qtyOfExpected(e) : { minor: 0, scale: 0 };
    const actualQty = a ? qtyOfActual(a) : { minor: 0, scale: 0 };
    const scale = Math.max(expectedQty.scale, actualQty.scale);
    const expA = alignQuantity(expectedQty, scale);
    const actA = alignQuantity(actualQty, scale);
    const diff = subtractQuantity(actA, expA);
    const isUnknown = a?.isUnknown === true;
    let kind: DifferenceKind;
    if (isUnknown) kind = "UNKNOWN";
    else if (!e && actA.minor > 0) kind = "UNEXPECTED";
    else if (expA.minor > 0 && actA.minor === 0) kind = "MISSING";
    else if (expA.minor > 0 && actA.minor > 0 && actA.minor < expA.minor)
      kind = "SHORTAGE";
    else if (e && actA.minor > expA.minor) kind = "OVERAGE";
    else if (e && actA.minor === expA.minor) kind = "MATCHED";
    else if (!e) kind = "UNEXPECTED";
    else kind = "MATCHED";

    totalDiffAbsMinor += Math.abs(diff.minor);

    lines.push({
      barcode: bc,
      kind,
      expectedQuantity: legacyInt(expA),
      actualQuantity: legacyInt(actA),
      difference: scale === 0 ? diff.minor : 0,
      expectedCanonical: toCanonical(expA),
      actualCanonical: toCanonical(actA),
      differenceCanonical: toCanonical(diff),
      productCode: a?.productCode ?? e?.productCode,
      productName: a?.tempName ?? a?.productName ?? e?.productName,
      locationCode: a?.locationCode ?? e?.locationCode,
      entryCount: a?.entryCount ?? 0,
    });
  }
  lines.sort((x, y) => x.barcode.localeCompare(y.barcode));
  const base = {
    comparisonMode: "EXPECTED_COMPARISON" as const,
    lines,
    expectedSkuCount: expMap.size,
    actualSkuCount: [...actMap.values()].filter((a) => qtyOfActual(a).minor > 0)
      .length,
    matchedCount: countKind(lines, "MATCHED"),
    shortageCount: countKind(lines, "SHORTAGE"),
    overageCount: countKind(lines, "OVERAGE"),
    missingCount: countKind(lines, "MISSING"),
    unexpectedCount: countKind(lines, "UNEXPECTED"),
    unknownCount: countKind(lines, "UNKNOWN"),
    countedCount: 0,
    // When any line uses scale>0, totalDifferenceQty is sum of abs(diff.minor)
    // at each line's aligned scale (same formula on PDA).
    totalDifferenceQty: totalDiffAbsMinor,
  };
  return { ...base, checksum: stableChecksum(base) };
}

/** Aggregate non-reversed scan/manual entries into actual quantities (minor+scale). */
export function aggregateActualFromEntries(
  entries: Array<{
    barcode: string;
    quantity?: number;
    quantityMinor?: number;
    decimalScale?: number;
    undone?: boolean;
    isReversed?: boolean;
    note?: string | null;
  }>,
): ActualAggregateInput[] {
  const map = new Map<
    string,
    ActualAggregateInput & { _q: QuantityValue }
  >();
  for (const e of entries) {
    if (e.undone || e.isReversed) continue;
    const bc = e.barcode.trim();
    if (!bc || bc.startsWith("__")) continue;
    let q: QuantityValue;
    if (typeof e.quantityMinor === "number" && Number.isInteger(e.quantityMinor)) {
      q = normalizeQuantity({
        minor: e.quantityMinor,
        scale:
          typeof e.decimalScale === "number" && e.decimalScale >= 0
            ? e.decimalScale
            : 0,
      });
    } else if (typeof e.quantity === "number" && Number.isInteger(e.quantity)) {
      q = { minor: e.quantity, scale: 0 };
    } else {
      continue;
    }
    if (q.minor === 0) continue;
    const isUnknown =
      typeof e.note === "string" && e.note.startsWith("UNKNOWN_PRODUCT:");
    const prev = map.get(bc);
    if (!prev) {
      map.set(bc, {
        barcode: bc,
        actualQuantity: legacyInt(q),
        actualQuantityMinor: q.minor,
        decimalScale: q.scale,
        isUnknown,
        tempName: isUnknown ? e.note!.slice("UNKNOWN_PRODUCT:".length) : null,
        entryCount: 1,
        _q: q,
      });
    } else {
      const summed = addQuantity(prev._q, q);
      prev._q = summed;
      prev.actualQuantity = legacyInt(summed);
      prev.actualQuantityMinor = summed.minor;
      prev.decimalScale = summed.scale;
      prev.entryCount = (prev.entryCount ?? 0) + 1;
      if (isUnknown) prev.isUnknown = true;
    }
  }
  return [...map.values()].map(({ _q: _, ...rest }) => rest);
}

export function summariesMatch(
  server: DifferenceSummaryResult,
  client: {
    matched?: number;
    shortage?: number;
    overage?: number;
    missing?: number;
    unexpected?: number;
    unknown?: number;
    totalDifferenceQty?: number;
    lines?: Array<{
      barcode: string;
      kind?: string;
      expectedQuantity?: number;
      actualQuantity?: number;
      difference?: number;
      expectedCanonical?: string;
      actualCanonical?: string;
      differenceCanonical?: string;
    }>;
    checksum?: string;
  } | null | undefined,
): { ok: boolean; details: string[] } {
  const details: string[] = [];
  if (!client) {
    return { ok: true, details: ["no client summary — server-only"] };
  }
  const checks: Array<[string, number | undefined, number]> = [
    ["matched", client.matched, server.matchedCount],
    ["shortage", client.shortage, server.shortageCount],
    ["overage", client.overage, server.overageCount],
    ["missing", client.missing, server.missingCount],
    ["unexpected", client.unexpected, server.unexpectedCount],
    ["unknown", client.unknown, server.unknownCount],
    ["totalDifferenceQty", client.totalDifferenceQty, server.totalDifferenceQty],
  ];
  for (const [name, c, s] of checks) {
    if (typeof c === "number" && c !== s) {
      details.push(`${name}: client=${c} server=${s}`);
    }
  }
  if (Array.isArray(client.lines)) {
    const serverByBc = new Map(server.lines.map((l) => [l.barcode, l]));
    for (const cl of client.lines) {
      const sl = serverByBc.get(cl.barcode);
      if (!sl) {
        details.push(`line ${cl.barcode}: missing on server`);
        continue;
      }
      if (
        typeof cl.expectedCanonical === "string" &&
        cl.expectedCanonical !== sl.expectedCanonical
      ) {
        details.push(
          `line ${cl.barcode} expectedCanonical: client=${cl.expectedCanonical} server=${sl.expectedCanonical}`,
        );
      } else if (
        typeof cl.expectedQuantity === "number" &&
        cl.expectedQuantity !== sl.expectedQuantity &&
        !cl.expectedCanonical
      ) {
        details.push(
          `line ${cl.barcode} expected: client=${cl.expectedQuantity} server=${sl.expectedQuantity}`,
        );
      }
      if (
        typeof cl.actualCanonical === "string" &&
        cl.actualCanonical !== sl.actualCanonical
      ) {
        details.push(
          `line ${cl.barcode} actualCanonical: client=${cl.actualCanonical} server=${sl.actualCanonical}`,
        );
      } else if (
        typeof cl.actualQuantity === "number" &&
        cl.actualQuantity !== sl.actualQuantity &&
        !cl.actualCanonical
      ) {
        details.push(
          `line ${cl.barcode} actual: client=${cl.actualQuantity} server=${sl.actualQuantity}`,
        );
      }
      if (
        typeof cl.differenceCanonical === "string" &&
        cl.differenceCanonical !== sl.differenceCanonical
      ) {
        details.push(
          `line ${cl.barcode} differenceCanonical: client=${cl.differenceCanonical} server=${sl.differenceCanonical}`,
        );
      } else if (
        typeof cl.difference === "number" &&
        cl.difference !== sl.difference &&
        !cl.differenceCanonical
      ) {
        details.push(
          `line ${cl.barcode} difference: client=${cl.difference} server=${sl.difference}`,
        );
      }
    }
  }
  return { ok: details.length === 0, details };
}
