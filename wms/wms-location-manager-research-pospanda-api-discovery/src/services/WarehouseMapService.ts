import type { SqliteDatabase } from "../db/connection.js";
import { WarehouseRepository } from "../db/repositories/WarehouseRepository.js";
import {
  normalizeAisle,
  NotFoundError,
  validatePositiveInt,
  ValidationError,
} from "../db/validation.js";
import { aisleToNumber } from "./aisleSequence.js";
import {
  OccupancyStatus,
  LocationOperationalStatus,
} from "../shared/occupancy.js";
import type { ActiveOccupancyStatus } from "../shared/occupancy.js";
import {
  EMPTY_BATCH_LABEL,
  type LocationStructureKind,
  type WarehouseMapLocationDetail,
  type WarehouseMapLocationDetailLine,
  type WarehouseMapPosition,
  type WarehouseMapStats,
  type WarehouseMapWarehouse,
  type WarehouseMapZoneView,
} from "./warehouseMapTypes.js";

interface AggregateRow {
  id: number;
  location_code: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  status: string;
  structure_kind: string | null;
  total_quantity: number | null;
  product_count: number | null;
}

/**
 * Computes occupancy for map cells.
 * low_stock is intentionally never returned (no safety stock field yet).
 */
export function resolveOccupancyStatus(input: {
  status: string;
  totalQuantity: number;
  productCount: number;
}): ActiveOccupancyStatus {
  if (
    input.status === LocationOperationalStatus.BLOCKED ||
    input.status === LocationOperationalStatus.INACTIVE
  ) {
    return OccupancyStatus.EXCEPTION;
  }
  if (
    !Number.isInteger(input.totalQuantity) ||
    input.totalQuantity < 0 ||
    !Number.isInteger(input.productCount) ||
    input.productCount < 0
  ) {
    return OccupancyStatus.EXCEPTION;
  }
  if (input.totalQuantity > 0) {
    return OccupancyStatus.OCCUPIED;
  }
  return OccupancyStatus.EMPTY;
}

function sortAislesExcelOrder(aisles: string[]): string[] {
  return [...aisles].sort((a, b) => aisleToNumber(a) - aisleToNumber(b));
}

function toStats(positions: WarehouseMapPosition[]): WarehouseMapStats {
  let emptyLocations = 0;
  let occupiedLocations = 0;
  let exceptionLocations = 0;
  for (const p of positions) {
    if (p.structureKind === "pillar" || p.structureKind === "passage") {
      continue;
    }
    if (p.occupancyStatus === OccupancyStatus.EMPTY) emptyLocations += 1;
    else if (p.occupancyStatus === OccupancyStatus.OCCUPIED)
      occupiedLocations += 1;
    else exceptionLocations += 1;
  }
  return {
    totalLocations: positions.length,
    emptyLocations,
    occupiedLocations,
    exceptionLocations,
  };
}

function parseStructureKind(
  value: string | null | undefined,
): LocationStructureKind {
  if (value === "pillar" || value === "passage") return value;
  return "none";
}

function mapAggregateRow(row: AggregateRow): WarehouseMapPosition {
  const totalQuantity = Number(row.total_quantity ?? 0);
  const productCount = Number(row.product_count ?? 0);
  return {
    locationId: row.id,
    locationCode: row.location_code,
    aisle: row.aisle,
    zone: row.zone,
    level: row.level,
    position: row.position,
    status: row.status,
    structureKind: parseStructureKind(row.structure_kind),
    totalQuantity,
    productCount,
    occupancyStatus: resolveOccupancyStatus({
      status: row.status,
      totalQuantity,
      productCount,
    }),
  };
}

/**
 * Warehouse map queries. Aggregation happens in SQL (no per-location N+1).
 * Structure is driven only by existing location rows — never invents coords.
 */
export class WarehouseMapService {
  private readonly warehouses: WarehouseRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.warehouses = new WarehouseRepository(db);
  }

  listWarehouses(): WarehouseMapWarehouse[] {
    return this.warehouses.listAll().map((w) => ({
      id: w.id,
      code: w.code,
      name: w.name,
    }));
  }

  listAisles(warehouseId: number): string[] {
    const id = this.requireWarehouse(warehouseId).id;
    const rows = this.db
      .prepare(
        `SELECT DISTINCT aisle FROM locations WHERE warehouse_id = ?`,
      )
      .all(id) as Array<{ aisle: string }>;
    return sortAislesExcelOrder(rows.map((r) => r.aisle));
  }

  listZones(warehouseId: number, aisle: string): number[] {
    const id = this.requireWarehouse(warehouseId).id;
    const normalizedAisle = normalizeAisle(aisle);
    const rows = this.db
      .prepare(
        `SELECT DISTINCT zone FROM locations
         WHERE warehouse_id = ? AND aisle = ?
         ORDER BY zone ASC`,
      )
      .all(id, normalizedAisle) as Array<{ zone: number }>;
    return rows.map((r) => r.zone);
  }

  /**
   * Zone map overview with one aggregated query for all locations in the zone.
   */
  getZoneView(
    warehouseId: number,
    aisle: string,
    zone: number,
  ): WarehouseMapZoneView {
    const warehouse = this.requireWarehouse(warehouseId);
    const normalizedAisle = normalizeAisle(aisle);
    const zoneNumber = validatePositiveInt("zone", zone);

    const rows = this.db
      .prepare(
        `SELECT
           l.id,
           l.location_code,
           l.aisle,
           l.zone,
           l.level,
           l.position,
           l.status,
           l.structure_kind,
           COALESCE(SUM(pl.quantity), 0) AS total_quantity,
           COUNT(DISTINCT pl.product_id) AS product_count
         FROM locations l
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.warehouse_id = ?
           AND l.aisle = ?
           AND l.zone = ?
         GROUP BY l.id, l.location_code, l.aisle, l.zone, l.level, l.position, l.status, l.structure_kind
         ORDER BY l.level DESC, l.position ASC`,
      )
      .all(warehouse.id, normalizedAisle, zoneNumber) as AggregateRow[];

    const positions = rows.map(mapAggregateRow);
    const levelMap = new Map<number, WarehouseMapPosition[]>();
    for (const pos of positions) {
      const list = levelMap.get(pos.level) ?? [];
      list.push(pos);
      levelMap.set(pos.level, list);
    }

    const levels = [...levelMap.keys()]
      .sort((a, b) => b - a)
      .map((level) => ({
        level,
        positions: (levelMap.get(level) ?? []).sort(
          (a, b) => a.position - b.position,
        ),
      }));

    const positionColumns = [
      ...new Set(positions.map((p) => p.position)),
    ].sort((a, b) => a - b);

    return {
      warehouse,
      aisle: normalizedAisle,
      zone: zoneNumber,
      levels,
      positionColumns,
      stats: toStats(positions),
    };
  }

  getLocationDetail(locationId: number): WarehouseMapLocationDetail {
    const id = validatePositiveInt("locationId", locationId);
    const loc = this.db
      .prepare(
        `SELECT
           l.id,
           l.location_code,
           l.aisle,
           l.zone,
           l.level,
           l.position,
           l.status,
           l.structure_kind,
           COALESCE(SUM(pl.quantity), 0) AS total_quantity,
           COUNT(DISTINCT pl.product_id) AS product_count
         FROM locations l
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.id = ?
         GROUP BY l.id, l.location_code, l.aisle, l.zone, l.level, l.position, l.status, l.structure_kind`,
      )
      .get(id) as AggregateRow | undefined;

    if (!loc) {
      throw new NotFoundError(`Location not found: ${id}`);
    }

    const header = mapAggregateRow(loc);

    const lineRows = this.db
      .prepare(
        `SELECT
           pl.id AS product_location_id,
           pl.product_id,
           pl.quantity,
           pl.batch_no,
           p.reference,
           p.barcode,
           p.name
         FROM product_locations pl
         INNER JOIN products p ON p.id = pl.product_id
         WHERE pl.location_id = ?
         ORDER BY p.reference COLLATE NOCASE, ifnull(pl.batch_no, '')`,
      )
      .all(id) as Array<{
      product_location_id: number;
      product_id: number;
      quantity: number;
      batch_no: string | null;
      reference: string;
      barcode: string | null;
      name: string;
    }>;

    const lines: WarehouseMapLocationDetailLine[] = lineRows.map((row) => ({
      productLocationId: row.product_location_id,
      productId: row.product_id,
      reference: row.reference,
      barcode: row.barcode,
      name: row.name,
      quantity: row.quantity,
      batchNo: row.batch_no,
      batchLabel:
        row.batch_no === null || row.batch_no === ""
          ? EMPTY_BATCH_LABEL
          : row.batch_no,
    }));

    return {
      locationId: header.locationId,
      locationCode: header.locationCode,
      aisle: header.aisle,
      zone: header.zone,
      level: header.level,
      position: header.position,
      status: header.status,
      structureKind: header.structureKind,
      occupancyStatus: header.occupancyStatus,
      totalQuantity: header.totalQuantity,
      productCount: header.productCount,
      lines,
    };
  }

  private requireWarehouse(warehouseId: number): WarehouseMapWarehouse {
    if (
      typeof warehouseId !== "number" ||
      Number.isNaN(warehouseId) ||
      !Number.isFinite(warehouseId) ||
      !Number.isInteger(warehouseId) ||
      warehouseId < 1
    ) {
      throw new ValidationError("warehouseId must be a positive integer");
    }
    const warehouse = this.warehouses.findById(warehouseId);
    if (!warehouse) {
      throw new NotFoundError(`Warehouse not found: ${warehouseId}`);
    }
    return {
      id: warehouse.id,
      code: warehouse.code,
      name: warehouse.name,
    };
  }
}
