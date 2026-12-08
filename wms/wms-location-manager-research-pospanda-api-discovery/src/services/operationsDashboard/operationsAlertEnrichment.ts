import type { SqliteDatabase } from "../../db/index.js";

/** Rules that use SKU / remaining / suggested-qty columns instead of title. */
export const REPLENISH_NEED_RULES = new Set([
  "REPLENISHMENT_REQUIRED",
  "REPLENISHMENT_CRITICAL",
]);

export function isReplenishNeedRule(rule: unknown): boolean {
  return REPLENISH_NEED_RULES.has(String(rule ?? ""));
}

function parseEvidence(row: Record<string, unknown>): Record<string, unknown> {
  const raw = row.evidence_json;
  if (raw == null || raw === "") return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  try {
    const parsed = JSON.parse(String(raw)) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  return {};
}

function parseProductId(
  row: Record<string, unknown>,
  evidence: Record<string, unknown>,
): number | null {
  const entityType = String(row.entity_type ?? "");
  const entityId = String(row.entity_id ?? "");
  if (entityType === "product") {
    const id = Number(entityId);
    return Number.isFinite(id) && id > 0 ? id : null;
  }
  if (entityType === "product_location") {
    const left = entityId.split(":")[0];
    const id = Number(left);
    if (Number.isFinite(id) && id > 0) return id;
  }
  const fromEvidence = Number(evidence.product_id ?? evidence.productId);
  return Number.isFinite(fromEvidence) && fromEvidence > 0 ? fromEvidence : null;
}

function parseLocationId(
  row: Record<string, unknown>,
  evidence: Record<string, unknown>,
): number | null {
  if (String(row.entity_type ?? "") === "product_location") {
    const parts = String(row.entity_id ?? "").split(":");
    const id = Number(parts[1]);
    if (Number.isFinite(id) && id > 0) return id;
  }
  const fromEvidence = Number(evidence.location_id ?? evidence.locationId);
  return Number.isFinite(fromEvidence) && fromEvidence > 0 ? fromEvidence : null;
}

/**
 * Adds display fields for replenishment-need alerts only:
 * product_reference, remaining_stock, suggested_replenish_qty.
 * Other rules keep these null so the UI can show the original title column.
 */
export function enrichOperationsAlertRow(
  db: SqliteDatabase,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const rule = String(row.rule_code ?? "");
  if (!isReplenishNeedRule(rule)) {
    return {
      ...row,
      product_reference: null,
      remaining_stock: null,
      suggested_replenish_qty: null,
    };
  }

  const evidence = parseEvidence(row);
  const productId = parseProductId(row, evidence);
  let productReference: string | null =
    evidence.product_reference != null && String(evidence.product_reference).trim()
      ? String(evidence.product_reference)
      : null;
  if (!productReference && productId != null) {
    const p = db
      .prepare(`SELECT reference FROM products WHERE id = ?`)
      .get(productId) as { reference: string } | undefined;
    productReference = p?.reference ?? null;
  }

  const remainingRaw = row.current_metric ?? evidence.face_qty ?? evidence.faceQty;
  const remaining =
    remainingRaw == null || remainingRaw === ""
      ? null
      : Number.isFinite(Number(remainingRaw))
        ? Number(remainingRaw)
        : null;

  let suggested: number | null = null;
  const suggestedFromEvidence = Number(
    evidence.suggested_replenish_qty ?? evidence.suggestedReplenishQty,
  );
  if (Number.isFinite(suggestedFromEvidence) && suggestedFromEvidence > 0) {
    suggested = suggestedFromEvidence;
  } else {
    const thrRaw = row.threshold_metric ?? evidence.minimum_quantity ?? evidence.minimumQuantity;
    const thr = Number(thrRaw);
    if (remaining != null && Number.isFinite(thr) && thr > remaining) {
      suggested = thr - remaining;
    } else if (productId != null) {
      const locationId = parseLocationId(row, evidence);
      const warehouseId = Number(row.warehouse_id);
      const profile = (
        locationId != null
          ? (db
              .prepare(
                `SELECT target_quantity, maximum_quantity, minimum_quantity, safety_stock_quantity
                 FROM replenishment_location_profiles
                 WHERE warehouse_id = ? AND product_id = ? AND location_id = ? AND active = 1
                 LIMIT 1`,
              )
              .get(warehouseId, productId, locationId) as
              | {
                  target_quantity: number | null;
                  maximum_quantity: number;
                  minimum_quantity: number;
                  safety_stock_quantity: number;
                }
              | undefined)
          : (db
              .prepare(
                `SELECT target_quantity, maximum_quantity, minimum_quantity, safety_stock_quantity
                 FROM replenishment_location_profiles
                 WHERE warehouse_id = ? AND product_id = ? AND active = 1
                 ORDER BY is_primary DESC, id ASC
                 LIMIT 1`,
              )
              .get(warehouseId, productId) as
              | {
                  target_quantity: number | null;
                  maximum_quantity: number;
                  minimum_quantity: number;
                  safety_stock_quantity: number;
                }
              | undefined)
      );
      if (profile) {
        const target = Number(
          profile.target_quantity ??
            profile.maximum_quantity ??
            profile.minimum_quantity ??
            profile.safety_stock_quantity,
        );
        const onHand = remaining ?? 0;
        if (Number.isFinite(target) && target > onHand) {
          suggested = target - onHand;
        }
      }
    }
  }

  return {
    ...row,
    product_reference: productReference,
    remaining_stock: remaining,
    suggested_replenish_qty: suggested,
  };
}
