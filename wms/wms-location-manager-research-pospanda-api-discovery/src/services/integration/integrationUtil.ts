import { createHash } from "node:crypto";
import type { FixtureOrderStatus, OrderConflictOutcome } from "./integrationTypes.js";

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** Stable JSON with sorted object keys, so payload hashing does not depend on field order. */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

/** sha256 of the canonical JSON representation — used for idempotent change detection. */
export function payloadHash(payload: unknown): string {
  return createHash("sha256").update(canonicalJsonStringify(payload)).digest("hex");
}

/** null/undefined/''/whitespace-only all normalize to '' — matches the DB partial unique indexes' ifnull(external_line_id, ''). */
export function normalizeExternalLineId(value: string | null | undefined): string {
  if (value == null) return "";
  return value.trim();
}

/**
 * Compares two external revision strings. If both parse as finite numbers, compares numerically
 * (revisions are often integers or decimals); otherwise falls back to a string comparison (which
 * also correctly orders ISO-8601 timestamps). Returns -1/0/1 like Array.prototype.sort comparators.
 * Missing (null/undefined/empty) revisions sort before any present revision.
 */
export function compareRevisions(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const an = a == null || a.trim() === "" ? null : a.trim();
  const bn = b == null || b.trim() === "" ? null : b.trim();
  if (an === null && bn === null) return 0;
  if (an === null) return -1;
  if (bn === null) return 1;
  const na = Number(an);
  const nb = Number(bn);
  if (Number.isFinite(na) && Number.isFinite(nb)) {
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  }
  if (an < bn) return -1;
  if (an > bn) return 1;
  return 0;
}

const UPDATE_ALLOWED: ReadonlySet<FixtureOrderStatus> = new Set(["draft", "imported", "ready"]);
const QTY_CHECK_REQUIRED: ReadonlySet<FixtureOrderStatus> = new Set(["reserved", "allocated"]);
const PICKING_CONFLICT: ReadonlySet<FixtureOrderStatus> = new Set(["picking", "partially_picked"]);
const TERMINAL: ReadonlySet<FixtureOrderStatus> = new Set(["shipped", "completed"]);

/**
 * Order conflict detection for an inbound ERP update against the WMS-side outbound order status.
 * draft/imported/ready: safe to apply.
 * reserved/allocated: applyable, but caller should re-check quantity against reserved stock.
 * picking/partially_picked: conflict — picking is already in progress, do not mutate.
 * shipped/completed: conflict — external tried to change an order after it left the building.
 * cancelled: conflict — order is closed.
 */
export function classifyOrderConflict(status: FixtureOrderStatus): OrderConflictOutcome {
  if (UPDATE_ALLOWED.has(status)) return { outcome: "allow" };
  if (QTY_CHECK_REQUIRED.has(status)) return { outcome: "allow_with_qty_check" };
  if (PICKING_CONFLICT.has(status)) {
    return { outcome: "conflict", reason: "order_in_picking" };
  }
  if (TERMINAL.has(status)) {
    return { outcome: "conflict", reason: "external_update_after_shipment" };
  }
  if (status === "cancelled") {
    return { outcome: "conflict", reason: "order_already_cancelled" };
  }
  return { outcome: "conflict", reason: "unknown_order_status" };
}
