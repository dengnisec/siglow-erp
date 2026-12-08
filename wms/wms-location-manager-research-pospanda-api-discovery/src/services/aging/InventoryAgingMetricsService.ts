import type { SqliteDatabase } from "../../db/index.js";
import { InventoryAgingLayerService } from "./InventoryAgingLayerService.js";
import type {
  AgingAnalysisFilter,
  AgingBucketConfig,
  AgingDashboardMetrics,
  AgingRelationMetrics,
  ExpiryBucketCode,
  SlowMovingRule,
} from "./agingTypes.js";

function ageDays(receivedAt: string | null, asOf: Date): number | null {
  if (!receivedAt) return null;
  const t = Date.parse(receivedAt);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((asOf.getTime() - t) / 86_400_000));
}

function expiryBucket(expiryDate: string | null, asOf: Date): {
  bucket: ExpiryBucketCode;
  daysToExpiry: number | null;
} {
  if (!expiryDate) return { bucket: "NO_EXPIRY", daysToExpiry: null };
  const t = Date.parse(expiryDate.length === 10 ? `${expiryDate}T00:00:00.000Z` : expiryDate);
  if (Number.isNaN(t)) return { bucket: "NO_EXPIRY", daysToExpiry: null };
  const days = Math.floor((t - asOf.getTime()) / 86_400_000);
  if (days < 0) return { bucket: "EXPIRED", daysToExpiry: days };
  if (days <= 30) return { bucket: "0_30", daysToExpiry: days };
  if (days <= 60) return { bucket: "31_60", daysToExpiry: days };
  if (days <= 90) return { bucket: "61_90", daysToExpiry: days };
  return { bucket: "90_PLUS", daysToExpiry: days };
}

function mapBucket(row: Record<string, unknown>): AgingBucketConfig {
  return {
    id: Number(row.id),
    code: String(row.code),
    labelZh: String(row.label_zh),
    labelIt: String(row.label_it),
    minDays: Number(row.min_days),
    maxDays: row.max_days == null ? null : Number(row.max_days),
    sortOrder: Number(row.sort_order),
    active: Number(row.active) === 1,
  };
}

function mapRule(row: Record<string, unknown>): SlowMovingRule {
  return {
    id: Number(row.id),
    code: String(row.code),
    ruleKind: row.rule_kind as SlowMovingRule["ruleKind"],
    thresholdDays: row.threshold_days == null ? null : Number(row.threshold_days),
    thresholdQuantity:
      row.threshold_quantity == null ? null : Number(row.threshold_quantity),
    labelZh: String(row.label_zh),
    labelIt: String(row.label_it),
    active: Number(row.active) === 1,
    sortOrder: Number(row.sort_order),
  };
}

/**
 * Read-only aging metrics / dashboard / relation analysis.
 */
export class InventoryAgingMetricsService {
  private readonly layers: InventoryAgingLayerService;

  constructor(private readonly db: SqliteDatabase) {
    this.layers = new InventoryAgingLayerService(db);
  }

  listBuckets(activeOnly = true): AgingBucketConfig[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM inventory_aging_bucket_config
         ${activeOnly ? "WHERE active = 1" : ""}
         ORDER BY sort_order, id`,
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapBucket);
  }

  listSlowMovingRules(activeOnly = true): SlowMovingRule[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM inventory_aging_slow_moving_rules
         ${activeOnly ? "WHERE active = 1" : ""}
         ORDER BY sort_order, id`,
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapRule);
  }

  dashboard(filter: AgingAnalysisFilter = {}): AgingDashboardMetrics {
    const asOf = filter.asOf ? new Date(filter.asOf) : new Date();
    const rows = this.listRelationMetrics({ ...filter, page: 1, pageSize: 100_000 });
    const buckets = this.listBuckets();
    const byBucket = new Map<string, number>();
    for (const b of buckets) byBucket.set(b.code, 0);

    let totalQuantity = 0;
    let qtyOver90 = 0;
    let qtyOver180 = 0;
    let qtyOver365 = 0;
    let unknownSourceQuantity = 0;
    const slowSkus = new Set<number>();
    const expiringSkus = new Set<number>();
    const expiredSkus = new Set<number>();

    for (const r of rows.items) {
      totalQuantity += r.currentQuantity;
      unknownSourceQuantity += r.unknownSourceQuantity;
      for (const [code, qty] of Object.entries(r.quantityByAgeBucket)) {
        byBucket.set(code, (byBucket.get(code) ?? 0) + qty);
      }
      for (const [code, qty] of Object.entries(r.quantityByAgeBucket)) {
        const cfg = buckets.find((b) => b.code === code);
        if (!cfg || qty <= 0) continue;
        if (cfg.minDays >= 366 || (cfg.minDays >= 91 && (cfg.maxDays == null || cfg.maxDays >= 91))) {
          if (cfg.minDays >= 91) qtyOver90 += qty;
        }
        if (cfg.minDays >= 181) qtyOver180 += qty;
        if (cfg.minDays >= 366) qtyOver365 += qty;
      }
      // Age-based rolls from metrics
      if ((r.oldestStockAgeDays ?? 0) >= 90) {
        /* counted via buckets */
      }
      if (r.slowMovingFlags.length > 0) slowSkus.add(r.productId);
      if (r.expiryBucket === "EXPIRED") expiredSkus.add(r.productId);
      if (["0_30", "31_60", "61_90"].includes(r.expiryBucket)) expiringSkus.add(r.productId);
    }

    // Recompute over-X from layer ages for accuracy
    qtyOver90 = 0;
    qtyOver180 = 0;
    qtyOver365 = 0;
    for (const r of rows.items) {
      for (const layer of this.layers.listActiveLayers(r.inventoryRelationId)) {
        const age = ageDays(layer.receivedAt, asOf);
        if (age == null) continue;
        if (age >= 90) qtyOver90 += layer.remainingQuantity;
        if (age >= 180) qtyOver180 += layer.remainingQuantity;
        if (age >= 365) qtyOver365 += layer.remainingQuantity;
      }
    }

    const quantityByAgeBucket = buckets.map((b) => {
      const quantity = byBucket.get(b.code) ?? 0;
      return {
        code: b.code,
        quantity,
        percentage: totalQuantity > 0 ? (quantity / totalQuantity) * 100 : 0,
      };
    });

    return {
      totalQuantity,
      qtyOver90,
      qtyOver180,
      qtyOver365,
      slowMovingSkuCount: slowSkus.size,
      expiringSkuCount: expiringSkus.size,
      expiredSkuCount: expiredSkus.size,
      unknownSourceQuantity,
      quantityByAgeBucket,
    };
  }

  listRelationMetrics(filter: AgingAnalysisFilter = {}): {
    items: AgingRelationMetrics[];
    total: number;
    page: number;
    pageSize: number;
  } {
    const asOf = filter.asOf ? new Date(filter.asOf) : new Date();
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(500, Math.max(1, filter.pageSize ?? 50));
    const buckets = this.listBuckets();
    const rules = this.listSlowMovingRules();

    const where: string[] = ["pl.quantity > 0"];
    const params: unknown[] = [];
    if (filter.warehouseId != null) {
      where.push("l.warehouse_id = ?");
      params.push(filter.warehouseId);
    }
    if (filter.zone != null) {
      where.push("l.zone = ?");
      params.push(filter.zone);
    }
    if (filter.aisle) {
      where.push("l.aisle = ?");
      params.push(filter.aisle);
    }
    if (filter.locationId != null) {
      where.push("pl.location_id = ?");
      params.push(filter.locationId);
    }
    if (filter.productId != null) {
      where.push("pl.product_id = ?");
      params.push(filter.productId);
    }
    if (filter.batchNo != null && filter.batchNo !== "") {
      where.push("IFNULL(pl.batch_no,'') = IFNULL(?, '')");
      params.push(filter.batchNo);
    }

    const baseSql = `
      SELECT pl.id AS relation_id, pl.quantity, pl.batch_no, pl.product_id, pl.location_id,
             l.warehouse_id, l.location_code, l.zone, l.aisle,
             p.reference AS product_reference, p.name AS product_name
      FROM product_locations pl
      JOIN locations l ON l.id = pl.location_id
      JOIN products p ON p.id = pl.product_id
      WHERE ${where.join(" AND ")}
      ORDER BY pl.id
    `;

    const all = this.db.prepare(baseSql).all(...params) as Array<Record<string, unknown>>;
    const metrics: AgingRelationMetrics[] = [];

    for (const row of all) {
      const relationId = Number(row.relation_id);
      const m = this.computeRelationMetrics({
        relationId,
        onHand: Number(row.quantity),
        warehouseId: Number(row.warehouse_id),
        locationId: Number(row.location_id),
        locationCode: String(row.location_code),
        zone: row.zone == null ? null : Number(row.zone),
        aisle: (row.aisle as string | null) ?? null,
        productId: Number(row.product_id),
        productReference: String(row.product_reference),
        productName: String(row.product_name),
        batchNo: (row.batch_no as string | null) ?? null,
        asOf,
        buckets,
        rules,
      });

      if (filter.ageBucketCode) {
        if ((m.quantityByAgeBucket[filter.ageBucketCode] ?? 0) <= 0) continue;
      }
      if (filter.expiryBucketCode && m.expiryBucket !== filter.expiryBucketCode) continue;
      if (filter.unknownSourceOnly && m.unknownSourceQuantity <= 0) continue;
      if (filter.slowMovingRuleCode) {
        if (!m.slowMovingFlags.includes(filter.slowMovingRuleCode)) continue;
      }
      if (filter.sourceType) {
        const has = this.layers
          .listActiveLayers(relationId)
          .some((l) => l.sourceType === filter.sourceType && l.remainingQuantity > 0);
        if (!has) continue;
      }
      metrics.push(m);
    }

    const total = metrics.length;
    const start = (page - 1) * pageSize;
    return {
      items: metrics.slice(start, start + pageSize),
      total,
      page,
      pageSize,
    };
  }

  private computeRelationMetrics(input: {
    relationId: number;
    onHand: number;
    warehouseId: number;
    locationId: number;
    locationCode: string;
    zone: number | null;
    aisle: string | null;
    productId: number;
    productReference: string;
    productName: string;
    batchNo: string | null;
    asOf: Date;
    buckets: AgingBucketConfig[];
    rules: SlowMovingRule[];
  }): AgingRelationMetrics {
    const layers = this.layers.listActiveLayers(input.relationId);
    const quantityByAgeBucket: Record<string, number> = {};
    for (const b of input.buckets) quantityByAgeBucket[b.code] = 0;

    let oldest: number | null = null;
    let youngest: number | null = null;
    let weightedSum = 0;
    let weightedQty = 0;
    let unknownSourceQuantity = 0;
    let expiredQuantity = 0;
    let expiringQuantity = 0;
    let stockValue: number | null = null;
    let hasCost = false;
    let costSum = 0;
    let earliestReceived: string | null = null;
    let latestExpiry: string | null = null;
    let daysToExpiry: number | null = null;
    let expiryBucketCode: ExpiryBucketCode = "NO_EXPIRY";

    for (const layer of layers) {
      const age = ageDays(layer.receivedAt, input.asOf);
      if (layer.sourceType === "AGING_SOURCE_UNKNOWN" || layer.receivedAt == null) {
        unknownSourceQuantity += layer.remainingQuantity;
      }
      if (age != null) {
        oldest = oldest == null ? age : Math.max(oldest, age);
        youngest = youngest == null ? age : Math.min(youngest, age);
        weightedSum += age * layer.remainingQuantity;
        weightedQty += layer.remainingQuantity;
        for (const b of input.buckets) {
          const inBucket =
            age >= b.minDays && (b.maxDays == null || age <= b.maxDays);
          if (inBucket) {
            quantityByAgeBucket[b.code] =
              (quantityByAgeBucket[b.code] ?? 0) + layer.remainingQuantity;
            break;
          }
        }
      } else {
        // Unknown age: do not place into age buckets
      }
      if (layer.unitCost != null) {
        hasCost = true;
        costSum += layer.unitCost * layer.remainingQuantity;
      }
      if (layer.receivedAt && (!earliestReceived || layer.receivedAt < earliestReceived)) {
        earliestReceived = layer.receivedAt;
      }
      const exp = expiryBucket(layer.expiryDate, input.asOf);
      if (exp.bucket === "EXPIRED") expiredQuantity += layer.remainingQuantity;
      if (["0_30", "31_60", "61_90"].includes(exp.bucket)) {
        expiringQuantity += layer.remainingQuantity;
      }
      if (
        exp.daysToExpiry != null &&
        (daysToExpiry == null || exp.daysToExpiry < daysToExpiry)
      ) {
        daysToExpiry = exp.daysToExpiry;
        expiryBucketCode = exp.bucket;
        latestExpiry = layer.expiryDate;
      } else if (expiryBucketCode === "NO_EXPIRY" && layer.expiryDate) {
        expiryBucketCode = exp.bucket;
        latestExpiry = layer.expiryDate;
      }
      void latestExpiry;
    }

    if (hasCost) stockValue = costSum;

    const movement = this.db
      .prepare(
        `SELECT
           MAX(CASE WHEN quantity_delta > 0 THEN created_at END) AS last_in,
           MAX(CASE WHEN quantity_delta < 0 THEN created_at END) AS last_out,
           MAX(created_at) AS last_move
         FROM inventory_transactions
         WHERE product_id = ? AND location_id = ?
           AND IFNULL(batch_no,'') = IFNULL(?, '')`,
      )
      .get(input.productId, input.locationId, input.batchNo) as {
      last_in: string | null;
      last_out: string | null;
      last_move: string | null;
    };

    const lastInboundAt = movement.last_in;
    const lastOutboundAt = movement.last_out;
    const lastMovementAt = movement.last_move;
    const daysSinceLastMovement = lastMovementAt
      ? Math.max(0, Math.floor((input.asOf.getTime() - Date.parse(lastMovementAt)) / 86_400_000))
      : null;
    const daysSinceOutbound = lastOutboundAt
      ? Math.max(0, Math.floor((input.asOf.getTime() - Date.parse(lastOutboundAt)) / 86_400_000))
      : null;

    const slowMovingFlags: string[] = [];
    let isAgeOld = false;
    let isNoOutbound = false;
    let isNoMovement = false;
    let isHighQuantity = false;
    let slowMovingQuantity = 0;
    let deadStockQuantity = 0;

    for (const rule of input.rules) {
      let hit = false;
      if (rule.ruleKind === "NO_OUTBOUND_DAYS" && rule.thresholdDays != null) {
        if (daysSinceOutbound == null || daysSinceOutbound >= rule.thresholdDays) {
          hit = true;
          isNoOutbound = true;
        }
      } else if (rule.ruleKind === "NO_MOVEMENT_DAYS" && rule.thresholdDays != null) {
        if (daysSinceLastMovement == null || daysSinceLastMovement >= rule.thresholdDays) {
          hit = true;
          isNoMovement = true;
        }
      } else if (rule.ruleKind === "AGE_DAYS" && rule.thresholdDays != null) {
        if ((oldest ?? -1) >= rule.thresholdDays) {
          hit = true;
          isAgeOld = true;
        }
      } else if (rule.ruleKind === "HIGH_QUANTITY" && rule.thresholdQuantity != null) {
        if (input.onHand >= rule.thresholdQuantity) {
          hit = true;
          isHighQuantity = true;
        }
      }
      if (hit) {
        slowMovingFlags.push(rule.code);
        if (rule.code.includes("180") || rule.code.includes("365") || rule.ruleKind === "NO_MOVEMENT_DAYS") {
          deadStockQuantity = Math.max(deadStockQuantity, input.onHand);
        } else {
          slowMovingQuantity = Math.max(slowMovingQuantity, input.onHand);
        }
      }
    }

    // Age-old heuristic: oldest >= 180
    if ((oldest ?? -1) >= 180) isAgeOld = true;

    const percentageByAgeBucket: Record<string, number> = {};
    for (const [code, qty] of Object.entries(quantityByAgeBucket)) {
      percentageByAgeBucket[code] =
        input.onHand > 0 ? (qty / input.onHand) * 100 : 0;
    }

    let status = "OK";
    if (expiredQuantity > 0) status = "EXPIRED";
    else if (expiringQuantity > 0) status = "EXPIRING";
    else if (unknownSourceQuantity > 0) status = "UNKNOWN_SOURCE";
    else if (slowMovingFlags.length > 0) status = "SLOW_MOVING";
    else if (isAgeOld) status = "AGED";

    const agedStockValue =
      stockValue != null && (oldest ?? 0) >= 90 ? stockValue : stockValue != null && deadStockQuantity > 0 ? stockValue : null;
    const deadStockValue =
      stockValue != null && deadStockQuantity > 0 ? stockValue : null;

    return {
      inventoryRelationId: input.relationId,
      warehouseId: input.warehouseId,
      locationId: input.locationId,
      locationCode: input.locationCode,
      zone: input.zone,
      aisle: input.aisle,
      productId: input.productId,
      productReference: input.productReference,
      productName: input.productName,
      batchNo: input.batchNo,
      currentQuantity: input.onHand,
      oldestStockAgeDays: oldest,
      youngestStockAgeDays: youngest,
      weightedAverageAgeDays:
        weightedQty > 0 ? Math.round((weightedSum / weightedQty) * 100) / 100 : null,
      quantityByAgeBucket,
      percentageByAgeBucket,
      slowMovingFlags,
      isAgeOld,
      isNoOutbound,
      isNoMovement,
      isHighQuantity,
      slowMovingQuantity,
      deadStockQuantity,
      expiringQuantity,
      expiredQuantity,
      expiryBucket: expiryBucketCode,
      daysToExpiry,
      lastInboundAt,
      lastOutboundAt,
      lastMovementAt,
      daysSinceLastMovement,
      stockValue,
      agedStockValue,
      deadStockValue,
      unknownSourceQuantity,
      status,
      receivedAtDisplay: earliestReceived,
    };
  }
}
