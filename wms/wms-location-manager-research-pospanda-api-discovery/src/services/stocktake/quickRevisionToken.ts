import { createHash } from "node:crypto";
import { normalizeBatchNo } from "../../db/validation.js";

export interface ProductStockRelationFingerprint {
  locationId: number;
  batchNo: string | null;
  quantity: number;
  revision: number;
}

/**
 * Stable product-level fingerprint over all stock relations in scope.
 * Detects ABA, location moves with same total, batch reshuffles, etc.
 */
export function buildProductRevisionToken(
  relations: ProductStockRelationFingerprint[],
): string {
  const lines = relations.map((r) => {
    const batch = normalizeBatchNo(r.batchNo) ?? "";
    return `${r.locationId}|${batch}|${r.quantity}|${r.revision}`;
  });
  lines.sort();
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
}

/** Token for a product with zero relations in scope. */
export function emptyProductRevisionToken(): string {
  return buildProductRevisionToken([]);
}
