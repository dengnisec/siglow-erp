/**
 * Natural string compare for location codes (A2 < A10 < A100).
 * Splits into digit / non-digit runs; digits compared numerically.
 */
export function naturalCompare(a: string, b: string): number {
  const left = a.normalize("NFC");
  const right = b.normalize("NFC");
  const re = /(\d+)|(\D+)/g;
  const la = left.match(re) ?? [left];
  const lb = right.match(re) ?? [right];
  const n = Math.max(la.length, lb.length);
  for (let i = 0; i < n; i += 1) {
    const xa = la[i] ?? "";
    const xb = lb[i] ?? "";
    if (xa === xb) continue;
    const da = /^\d+$/.test(xa);
    const db = /^\d+$/.test(xb);
    if (da && db) {
      const na = BigInt(xa);
      const nb = BigInt(xb);
      if (na < nb) return -1;
      if (na > nb) return 1;
      // equal numeric value but different length (e.g. 01 vs 1) — shorter first
      if (xa.length !== xb.length) return xa.length - xb.length;
      continue;
    }
    if (da !== db) return da ? -1 : 1;
    const cmp = xa.localeCompare(xb, undefined, {
      sensitivity: "base",
      numeric: false,
    });
    if (cmp !== 0) return cmp;
  }
  return 0;
}

export type QueueSortField =
  | "added"
  | "product"
  | "productName"
  | "warehouse"
  | "location"
  | "batch";

export type QueueSortDirection = "asc" | "desc";

export interface SortableQueueItem {
  key: string;
  reference: string;
  productName: string;
  warehouseCode: string;
  warehouseName: string;
  locationCode: string;
  batchNo: string | null;
  /** Original queue index before sort (stable tie-break). */
  addedIndex: number;
}

function dirMul(direction: QueueSortDirection): number {
  return direction === "desc" ? -1 : 1;
}

function cmpStr(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

function batchKey(batchNo: string | null): string {
  return batchNo ?? "";
}

/**
 * Stable multi-key sort for print queue items (not expanded labels).
 */
export function sortQueueItems<T extends SortableQueueItem>(
  items: T[],
  field: QueueSortField,
  direction: QueueSortDirection,
): T[] {
  const mul = dirMul(direction);
  const decorated = items.map((item, index) => ({
    item,
    addedIndex: item.addedIndex ?? index,
  }));

  decorated.sort((xa, xb) => {
    const a = xa.item;
    const b = xb.item;
    let primary = 0;
    switch (field) {
      case "added":
        primary = xa.addedIndex - xb.addedIndex;
        break;
      case "product":
        primary =
          cmpStr(a.reference, b.reference) ||
          cmpStr(a.productName, b.productName) ||
          cmpStr(a.warehouseCode, b.warehouseCode) ||
          naturalCompare(a.locationCode, b.locationCode) ||
          cmpStr(batchKey(a.batchNo), batchKey(b.batchNo));
        break;
      case "productName":
        primary =
          cmpStr(a.productName, b.productName) ||
          cmpStr(a.reference, b.reference) ||
          cmpStr(a.warehouseCode, b.warehouseCode) ||
          naturalCompare(a.locationCode, b.locationCode) ||
          cmpStr(batchKey(a.batchNo), batchKey(b.batchNo));
        break;
      case "warehouse":
        primary =
          cmpStr(a.warehouseCode, b.warehouseCode) ||
          cmpStr(a.warehouseName, b.warehouseName) ||
          naturalCompare(a.locationCode, b.locationCode) ||
          cmpStr(a.reference, b.reference) ||
          cmpStr(batchKey(a.batchNo), batchKey(b.batchNo));
        break;
      case "location":
        primary =
          cmpStr(a.warehouseCode, b.warehouseCode) ||
          naturalCompare(a.locationCode, b.locationCode) ||
          cmpStr(a.reference, b.reference) ||
          cmpStr(batchKey(a.batchNo), batchKey(b.batchNo));
        break;
      case "batch":
        primary =
          cmpStr(batchKey(a.batchNo), batchKey(b.batchNo)) ||
          cmpStr(a.reference, b.reference) ||
          cmpStr(a.warehouseCode, b.warehouseCode) ||
          naturalCompare(a.locationCode, b.locationCode);
        break;
      default:
        primary = xa.addedIndex - xb.addedIndex;
    }
    if (primary !== 0) return primary * mul;
    // Final stable tie-break: original queue index (always ascending).
    return xa.addedIndex - xb.addedIndex;
  });

  return decorated.map((d) => d.item);
}

export function parseQueueSortField(raw: unknown): QueueSortField {
  const allowed: QueueSortField[] = [
    "added",
    "product",
    "productName",
    "warehouse",
    "location",
    "batch",
  ];
  if (typeof raw === "string" && (allowed as string[]).includes(raw)) {
    return raw as QueueSortField;
  }
  return "added";
}

export function parseQueueSortDirection(raw: unknown): QueueSortDirection {
  return raw === "desc" ? "desc" : "asc";
}
