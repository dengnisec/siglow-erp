import type { SqliteDatabase } from "../../db/connection.js";
import type { MobileMatchStatus } from "./mobileTypes.js";
import { scanValueCandidates } from "./scanValue.js";

const MAX_BARCODE_LEN = 128;

export interface BarcodeMatchCandidate {
  productId: number;
  reference: string;
  name: string;
  barcode: string | null;
  source: "primary" | "alias";
}

export interface BarcodeMatchResult {
  status: MobileMatchStatus;
  barcode: string;
  productId: number | null;
  candidates: BarcodeMatchCandidate[];
  reason?: string;
}

/**
 * Match barcodes as strings. Never coerce to number.
 * Primary: products.barcode; Alias: product_barcodes.barcode.
 */
export class MobileBarcodeMatcher {
  constructor(private readonly db: SqliteDatabase) {}

  match(raw: unknown): BarcodeMatchResult {
    if (raw === null || raw === undefined) {
      return {
        status: "invalid",
        barcode: "",
        productId: null,
        candidates: [],
        reason: "条码不能为空",
      };
    }
    if (typeof raw !== "string") {
      return {
        status: "invalid",
        barcode: String(raw),
        productId: null,
        candidates: [],
        reason: "条码必须是字符串",
      };
    }
    const barcode = raw.trim();
    if (!barcode) {
      return {
        status: "invalid",
        barcode: "",
        productId: null,
        candidates: [],
        reason: "条码不能为空",
      };
    }
    if (barcode.length > MAX_BARCODE_LEN) {
      return {
        status: "invalid",
        barcode,
        productId: null,
        candidates: [],
        reason: `条码长度不能超过 ${MAX_BARCODE_LEN}`,
      };
    }

    for (const key of scanValueCandidates(barcode)) {
      const hit = this.matchExact(key);
      if (hit.status !== "unmatched") {
        return { ...hit, barcode };
      }
    }
    return {
      status: "unmatched",
      barcode,
      productId: null,
      candidates: [],
    };
  }

  private matchExact(barcode: string): BarcodeMatchResult {
    const primary = this.db
      .prepare(
        `SELECT id AS productId, reference, name, barcode
         FROM products
         WHERE barcode IS NOT NULL AND barcode = ? COLLATE NOCASE`,
      )
      .all(barcode) as Array<{
      productId: number;
      reference: string;
      name: string;
      barcode: string | null;
    }>;

    const aliases = this.db
      .prepare(
        `SELECT pb.product_id AS productId, p.reference, p.name, pb.barcode
         FROM product_barcodes pb
         JOIN products p ON p.id = pb.product_id
         WHERE pb.barcode = ? COLLATE NOCASE`,
      )
      .all(barcode) as Array<{
      productId: number;
      reference: string;
      name: string;
      barcode: string;
    }>;

    const byId = new Map<number, BarcodeMatchCandidate>();
    for (const row of primary) {
      byId.set(row.productId, {
        productId: row.productId,
        reference: row.reference,
        name: row.name,
        barcode: row.barcode,
        source: "primary",
      });
    }
    for (const row of aliases) {
      if (!byId.has(row.productId)) {
        byId.set(row.productId, {
          productId: row.productId,
          reference: row.reference,
          name: row.name,
          barcode: row.barcode,
          source: "alias",
        });
      }
    }

    const candidates = [...byId.values()];
    if (candidates.length === 0) {
      return {
        status: "unmatched",
        barcode,
        productId: null,
        candidates: [],
      };
    }
    if (candidates.length > 1) {
      return {
        status: "ambiguous",
        barcode,
        productId: null,
        candidates,
      };
    }
    return {
      status: "matched",
      barcode,
      productId: candidates[0]!.productId,
      candidates,
    };
  }
}

export { MAX_BARCODE_LEN };
