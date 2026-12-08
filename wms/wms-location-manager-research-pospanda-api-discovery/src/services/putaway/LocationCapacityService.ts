import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import type {
  KnowledgeState,
  LocationCapacitySnapshot,
  LocationOccupancy,
  ProductPutawayAttrs,
  PutawayPolicy,
  UnknownDataStrategy,
} from "./putawayTypes.js";

function knowledge(values: Array<number | null | undefined>): KnowledgeState {
  const known = values.filter((v) => v != null && Number.isFinite(v) && (v as number) > 0);
  if (known.length === 0) return "unknown";
  if (known.length < values.length) return "partial";
  return "known";
}

export class LocationCapacityService {
  constructor(private readonly db: SqliteDatabase) {}

  private snapshotMemo: Map<number, LocationCapacitySnapshot> | null = null;
  private snapshotMemoDepth = 0;
  private hasReplReservations: boolean | null = null;

  beginSnapshotMemo(): void {
    this.snapshotMemoDepth += 1;
    if (this.snapshotMemoDepth === 1) this.snapshotMemo = new Map();
  }

  endSnapshotMemo(): void {
    this.snapshotMemoDepth = Math.max(0, this.snapshotMemoDepth - 1);
    if (this.snapshotMemoDepth === 0) this.snapshotMemo = null;
  }

  private hasReplenishmentReservationsTable(): boolean {
    if (this.hasReplReservations != null) return this.hasReplReservations;
    const hasRepl = this.db
      .prepare(
        `SELECT 1 AS ok FROM sqlite_master
         WHERE type = 'table' AND name = 'replenishment_capacity_reservations'`,
      )
      .get() as { ok: number } | undefined;
    this.hasReplReservations = Boolean(hasRepl);
    return this.hasReplReservations;
  }

  /** One-pass occupancy + capacity snapshots for a warehouse (batch recommend). */
  preloadWarehouseSnapshots(warehouseId: number): void {
    if (!this.snapshotMemo) this.beginSnapshotMemo();
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, warehouse_id, location_code, status, location_role, level, aisle, zone, position,
                capacity_mode, max_weight_g, max_volume_cm3, max_units, max_cartons, max_pallets,
                max_length_mm, max_width_mm, max_height_mm
         FROM locations WHERE warehouse_id = ?`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
    const stockRows = this.db
      .prepare(
        `SELECT
           pl.location_id AS location_id,
           COALESCE(SUM(pl.quantity), 0) AS units,
           COALESCE(SUM(pl.quantity * COALESCE(p.weight_g, 0)), 0) AS weight_g,
           COALESCE(SUM(pl.quantity * COALESCE(
             p.volume_cm3,
             CASE
               WHEN p.length_mm IS NOT NULL AND p.width_mm IS NOT NULL AND p.height_mm IS NOT NULL
               THEN (p.length_mm * p.width_mm * p.height_mm) / 1000.0
               ELSE 0
             END
           )), 0) AS volume_cm3,
           COALESCE(SUM(
             CASE WHEN p.units_per_carton IS NOT NULL AND p.units_per_carton > 0
               THEN CAST(pl.quantity AS REAL) / p.units_per_carton ELSE 0 END
           ), 0) AS cartons
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ? AND pl.quantity > 0
         GROUP BY pl.location_id`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
    const stockByLoc = new Map<number, Record<string, unknown>>();
    for (const row of stockRows) stockByLoc.set(Number(row.location_id), row);

    const putawayRows = this.db
      .prepare(
        `SELECT r.location_id AS location_id,
                COALESCE(SUM(r.reserved_units), 0) AS units,
                COALESCE(SUM(r.reserved_weight_g), 0) AS weight_g,
                COALESCE(SUM(r.reserved_volume_cm3), 0) AS volume_cm3
         FROM putaway_capacity_reservations r
         JOIN locations l ON l.id = r.location_id
         WHERE l.warehouse_id = ?
           AND r.released_at IS NULL
           AND r.expires_at > ?
         GROUP BY r.location_id`,
      )
      .all(warehouseId, now) as Array<Record<string, unknown>>;
    const putawayByLoc = new Map<number, Record<string, unknown>>();
    for (const row of putawayRows) putawayByLoc.set(Number(row.location_id), row);

    const replByLoc = new Map<number, Record<string, unknown>>();
    if (this.hasReplenishmentReservationsTable()) {
      const replRows = this.db
        .prepare(
          `SELECT r.location_id AS location_id,
                  COALESCE(SUM(r.reserved_units), 0) AS units,
                  COALESCE(SUM(r.reserved_weight_g), 0) AS weight_g,
                  COALESCE(SUM(r.reserved_volume_cm3), 0) AS volume_cm3
           FROM replenishment_capacity_reservations r
           JOIN locations l ON l.id = r.location_id
           WHERE l.warehouse_id = ?
             AND r.released_at IS NULL
             AND r.expires_at > ?
           GROUP BY r.location_id`,
        )
        .all(warehouseId, now) as Array<Record<string, unknown>>;
      for (const row of replRows) replByLoc.set(Number(row.location_id), row);
    }

    for (const row of rows) {
      const id = Number(row.id);
      const stock = stockByLoc.get(id);
      const putaway = putawayByLoc.get(id);
      const repl = replByLoc.get(id);
      const occ: LocationOccupancy = {
        locationId: id,
        currentUnits: Number(stock?.units ?? 0),
        currentWeightG: Number(stock?.weight_g ?? 0),
        currentVolumeCm3: Number(stock?.volume_cm3 ?? 0),
        currentCartons: Number(stock?.cartons ?? 0),
        currentPallets: 0,
        reservedUnits: Number(putaway?.units ?? 0) + Number(repl?.units ?? 0),
        reservedWeightG: Number(putaway?.weight_g ?? 0) + Number(repl?.weight_g ?? 0),
        reservedVolumeCm3: Number(putaway?.volume_cm3 ?? 0) + Number(repl?.volume_cm3 ?? 0),
      };
      this.snapshotMemo!.set(id, this.buildSnapshot(row, occ));
    }
  }

  private buildSnapshot(
    row: Record<string, unknown>,
    occ: LocationOccupancy,
  ): LocationCapacitySnapshot {
    const maxUnits = row.max_units == null ? null : Number(row.max_units);
    const maxWeight = row.max_weight_g == null ? null : Number(row.max_weight_g);
    const maxVol = row.max_volume_cm3 == null ? null : Number(row.max_volume_cm3);
    const maxCartons = row.max_cartons == null ? null : Number(row.max_cartons);
    const maxPallets = row.max_pallets == null ? null : Number(row.max_pallets);
    const rem = (max: number | null, used: number) =>
      max == null ? null : Math.max(0, max - used);
    return {
      locationId: Number(row.id),
      locationCode: String(row.location_code),
      warehouseId: Number(row.warehouse_id),
      status: String(row.status),
      locationRole: String(row.location_role),
      level: Number(row.level),
      aisle: String(row.aisle),
      zone: Number(row.zone),
      position: Number(row.position),
      capacityMode: String(row.capacity_mode ?? "units"),
      maxWeightG: maxWeight,
      maxVolumeCm3: maxVol,
      maxUnits,
      maxCartons,
      maxPallets,
      maxLengthMm: row.max_length_mm == null ? null : Number(row.max_length_mm),
      maxWidthMm: row.max_width_mm == null ? null : Number(row.max_width_mm),
      maxHeightMm: row.max_height_mm == null ? null : Number(row.max_height_mm),
      occupancy: occ,
      remainingUnits: rem(maxUnits, occ.currentUnits + occ.reservedUnits),
      remainingWeightG: rem(maxWeight, occ.currentWeightG + occ.reservedWeightG),
      remainingVolumeCm3: rem(maxVol, occ.currentVolumeCm3 + occ.reservedVolumeCm3),
      remainingCartons: rem(maxCartons, occ.currentCartons),
      remainingPallets: rem(maxPallets, occ.currentPallets),
    };
  }

  getProductAttrs(productId: number): ProductPutawayAttrs {
    const row = this.db
      .prepare(
        `SELECT id, reference, name, barcode,
                weight_g, volume_cm3, length_mm, width_mm, height_mm,
                units_per_carton, is_fragile, is_heavy, is_hazardous, is_high_value
         FROM products WHERE id = ?`,
      )
      .get(productId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("putaway_product_mismatch");
    const weightG = row.weight_g == null ? null : Number(row.weight_g);
    const volumeCm3 = row.volume_cm3 == null ? null : Number(row.volume_cm3);
    const lengthMm = row.length_mm == null ? null : Number(row.length_mm);
    const widthMm = row.width_mm == null ? null : Number(row.width_mm);
    const heightMm = row.height_mm == null ? null : Number(row.height_mm);
    return {
      productId: Number(row.id),
      reference: String(row.reference),
      name: String(row.name),
      barcode: row.barcode == null ? null : String(row.barcode),
      weightG,
      volumeCm3,
      lengthMm,
      widthMm,
      heightMm,
      unitsPerCarton: row.units_per_carton == null ? null : Number(row.units_per_carton),
      isFragile: Number(row.is_fragile) === 1,
      isHeavy: Number(row.is_heavy) === 1,
      isHazardous: Number(row.is_hazardous) === 1,
      isHighValue: Number(row.is_high_value) === 1,
      weightKnowledge: knowledge([weightG]),
      dimensionKnowledge: knowledge([lengthMm, widthMm, heightMm, volumeCm3]),
    };
  }

  resolveEffectiveWeight(
    attrs: ProductPutawayAttrs,
    policy: PutawayPolicy,
  ): { value: number | null; estimated: boolean; source: string | null; risk: string | null } {
    return this.resolveUnknown(
      attrs.weightG,
      attrs.weightKnowledge,
      policy.unknownWeightStrategy,
      policy.fallbackWeightG,
      "weight",
    );
  }

  resolveEffectiveVolume(
    attrs: ProductPutawayAttrs,
    policy: PutawayPolicy,
  ): { value: number | null; estimated: boolean; source: string | null; risk: string | null } {
    if (attrs.volumeCm3 != null && attrs.volumeCm3 > 0) {
      return { value: attrs.volumeCm3, estimated: false, source: null, risk: null };
    }
    if (
      attrs.lengthMm != null &&
      attrs.widthMm != null &&
      attrs.heightMm != null &&
      attrs.lengthMm > 0 &&
      attrs.widthMm > 0 &&
      attrs.heightMm > 0
    ) {
      const v = (attrs.lengthMm * attrs.widthMm * attrs.heightMm) / 1000;
      return { value: v, estimated: true, source: "lwh_mm", risk: "derived_volume" };
    }
    return this.resolveUnknown(
      null,
      attrs.dimensionKnowledge,
      policy.unknownDimensionStrategy,
      policy.fallbackVolumeCm3,
      "volume",
    );
  }

  private resolveUnknown(
    known: number | null,
    _state: KnowledgeState,
    strategy: UnknownDataStrategy,
    fallback: number | null,
    kind: string,
  ): { value: number | null; estimated: boolean; source: string | null; risk: string | null } {
    if (known != null && known > 0) {
      return { value: known, estimated: false, source: null, risk: null };
    }
    if (strategy === "BLOCK_IF_UNKNOWN") {
      throw new ValidationError(`putaway_data_incomplete:${kind}`);
    }
    if (strategy === "USE_CONFIGURED_FALLBACK") {
      if (fallback == null || fallback <= 0) {
        throw new ValidationError(`putaway_data_incomplete:${kind}_fallback`);
      }
      return {
        value: fallback,
        estimated: true,
        source: "configured_fallback",
        risk: `unknown_${kind}_using_fallback`,
      };
    }
    // ALLOW_WITH_WARNING — do not treat as 0 capacity consumption
    return {
      value: null,
      estimated: true,
      source: "unknown_allowed",
      risk: `unknown_${kind}_not_zero`,
    };
  }

  occupancy(locationId: number, nowIso = new Date().toISOString()): LocationOccupancy {
    const stock = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(pl.quantity), 0) AS units,
           COALESCE(SUM(pl.quantity * COALESCE(p.weight_g, 0)), 0) AS weight_g,
           COALESCE(SUM(pl.quantity * COALESCE(
             p.volume_cm3,
             CASE
               WHEN p.length_mm IS NOT NULL AND p.width_mm IS NOT NULL AND p.height_mm IS NOT NULL
               THEN (p.length_mm * p.width_mm * p.height_mm) / 1000.0
               ELSE 0
             END
           )), 0) AS volume_cm3,
           COALESCE(SUM(
             CASE WHEN p.units_per_carton IS NOT NULL AND p.units_per_carton > 0
               THEN CAST(pl.quantity AS REAL) / p.units_per_carton ELSE 0 END
           ), 0) AS cartons
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         WHERE pl.location_id = ? AND pl.quantity > 0`,
      )
      .get(locationId) as Record<string, unknown>;

    const putawayReserved = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(reserved_units), 0) AS units,
           COALESCE(SUM(reserved_weight_g), 0) AS weight_g,
           COALESCE(SUM(reserved_volume_cm3), 0) AS volume_cm3
         FROM putaway_capacity_reservations
         WHERE location_id = ?
           AND released_at IS NULL
           AND expires_at > ?`,
      )
      .get(locationId, nowIso) as Record<string, unknown>;

    let replUnits = 0;
    let replWeight = 0;
    let replVol = 0;
    if (this.hasReplenishmentReservationsTable()) {
      const replReserved = this.db
        .prepare(
          `SELECT
             COALESCE(SUM(reserved_units), 0) AS units,
             COALESCE(SUM(reserved_weight_g), 0) AS weight_g,
             COALESCE(SUM(reserved_volume_cm3), 0) AS volume_cm3
           FROM replenishment_capacity_reservations
           WHERE location_id = ?
             AND released_at IS NULL
             AND expires_at > ?`,
        )
        .get(locationId, nowIso) as Record<string, unknown>;
      replUnits = Number(replReserved.units);
      replWeight = Number(replReserved.weight_g);
      replVol = Number(replReserved.volume_cm3);
    }

    return {
      locationId,
      currentUnits: Number(stock.units),
      currentWeightG: Number(stock.weight_g),
      currentVolumeCm3: Number(stock.volume_cm3),
      currentCartons: Number(stock.cartons),
      currentPallets: 0,
      reservedUnits: Number(putawayReserved.units) + replUnits,
      reservedWeightG: Number(putawayReserved.weight_g) + replWeight,
      reservedVolumeCm3: Number(putawayReserved.volume_cm3) + replVol,
    };
  }

  snapshot(locationId: number, nowIso = new Date().toISOString()): LocationCapacitySnapshot {
    const cached = this.snapshotMemo?.get(locationId);
    if (cached) {
      return {
        ...cached,
        occupancy: { ...cached.occupancy },
      };
    }
    const row = this.db
      .prepare(
        `SELECT id, warehouse_id, location_code, status, location_role, level, aisle, zone, position,
                capacity_mode, max_weight_g, max_volume_cm3, max_units, max_cartons, max_pallets,
                max_length_mm, max_width_mm, max_height_mm
         FROM locations WHERE id = ?`,
      )
      .get(locationId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("putaway_location_inactive");

    const occ = this.occupancy(locationId, nowIso);
    const snap = this.buildSnapshot(row, occ);
    this.snapshotMemo?.set(locationId, {
      ...snap,
      occupancy: { ...snap.occupancy },
    });
    return snap;
  }

  /**
   * Hard capacity check for qty units of a product. Throws ValidationError codes.
   * Unknown weight/volume never treated as zero consumption when strategy blocks.
   */
  assertFits(
    snap: LocationCapacitySnapshot,
    qty: number,
    unitWeight: number | null,
    unitVolume: number | null,
    attrs: ProductPutawayAttrs,
    marginPercent: number,
  ): void {
    if (snap.status !== "active") {
      throw new ValidationError("putaway_location_inactive");
    }
    const margin = 1 - marginPercent / 100;

    if (snap.maxUnits != null) {
      const cap = snap.maxUnits * margin;
      if (snap.occupancy.currentUnits + snap.occupancy.reservedUnits + qty > cap + 1e-9) {
        throw new ValidationError("putaway_capacity_insufficient");
      }
    }
    if (snap.maxWeightG != null) {
      if (unitWeight == null) {
        // cannot prove weight fit — caller should have blocked or warned already
      } else {
        const need = unitWeight * qty;
        const cap = snap.maxWeightG * margin;
        if (snap.occupancy.currentWeightG + snap.occupancy.reservedWeightG + need > cap + 1e-9) {
          throw new ValidationError("putaway_weight_exceeded");
        }
      }
    }
    if (snap.maxVolumeCm3 != null) {
      if (unitVolume != null) {
        const need = unitVolume * qty;
        const cap = snap.maxVolumeCm3 * margin;
        if (snap.occupancy.currentVolumeCm3 + snap.occupancy.reservedVolumeCm3 + need > cap + 1e-9) {
          throw new ValidationError("putaway_volume_exceeded");
        }
      }
    }
    if (attrs.lengthMm != null && snap.maxLengthMm != null && attrs.lengthMm > snap.maxLengthMm) {
      throw new ValidationError("putaway_dimension_exceeded");
    }
    if (attrs.widthMm != null && snap.maxWidthMm != null && attrs.widthMm > snap.maxWidthMm) {
      throw new ValidationError("putaway_dimension_exceeded");
    }
    if (attrs.heightMm != null && snap.maxHeightMm != null && attrs.heightMm > snap.maxHeightMm) {
      throw new ValidationError("putaway_dimension_exceeded");
    }
  }

  inventorySnapshotRevision(warehouseId: number): string {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(pl.revision), 0) AS rev_sum,
                COALESCE(SUM(pl.quantity), 0) AS qty_sum,
                COUNT(*) AS n
         FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ?`,
      )
      .get(warehouseId) as { rev_sum: number; qty_sum: number; n: number };
    return `${warehouseId}:${row.rev_sum}:${row.qty_sum}:${row.n}`;
  }

  locationSnapshotHash(warehouseId: number): string {
    const rows = this.db
      .prepare(
        `SELECT id, status, location_role, max_units, max_weight_g, max_volume_cm3,
                max_length_mm, max_width_mm, max_height_mm, capacity_mode
         FROM locations WHERE warehouse_id = ?
         ORDER BY id`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
    let h = 0;
    for (const r of rows) {
      const s = `${r.id}|${r.status}|${r.location_role}|${r.max_units}|${r.max_weight_g}|${r.max_volume_cm3}|${r.capacity_mode}`;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    }
    return `loc:${warehouseId}:${h}`;
  }
}
