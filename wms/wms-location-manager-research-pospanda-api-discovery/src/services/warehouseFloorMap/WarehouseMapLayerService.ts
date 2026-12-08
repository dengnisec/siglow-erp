import type { SqliteDatabase } from "../../db/connection.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import { NotFoundError, validatePositiveInt } from "../../db/validation.js";
import type { FloorMapLayerStocktakeData, StocktakeLayerStatus } from "./types.js";

interface StocktakeItemRow {
  location_id: number;
  order_status: "counting" | "review" | "completed";
  stocktake_order_id: number;
  difference_quantity: number | null;
}

/** Highest priority first — wins when several stocktake orders touch the same location. */
const STATUS_PRIORITY: StocktakeLayerStatus[] = ["counting", "review", "diff", "completed", "not_started"];

function priorityRank(status: StocktakeLayerStatus): number {
  const index = STATUS_PRIORITY.indexOf(status);
  return index === -1 ? STATUS_PRIORITY.length : index;
}

function resolveItemStatus(row: StocktakeItemRow): StocktakeLayerStatus {
  if (row.order_status === "counting") return "counting";
  if (row.order_status === "review") return "review";
  // completed
  return row.difference_quantity !== null && row.difference_quantity !== 0 ? "diff" : "completed";
}

/**
 * Stage 17.3: read-only per-location stocktake progress overlay for the
 * floor map. Never mutates stocktake_items/stocktake_orders or inventory —
 * counting/review/completion still happen exclusively through the
 * stocktake module; this only reports current status for map coloring.
 */
export class WarehouseMapLayerService {
  private readonly warehouses: WarehouseRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.warehouses = new WarehouseRepository(db);
  }

  getStocktakeLayer(warehouseId: number): FloorMapLayerStocktakeData {
    const id = validatePositiveInt("warehouseId", warehouseId);
    if (!this.warehouses.findById(id)) {
      throw new NotFoundError(`Warehouse not found: ${id}`);
    }

    const locationRows = this.db
      .prepare(`SELECT id FROM locations WHERE warehouse_id = ?`)
      .all(id) as Array<{ id: number }>;

    const itemRows = this.db
      .prepare(
        `SELECT si.location_id AS location_id, so.status AS order_status,
                si.stocktake_order_id AS stocktake_order_id, si.difference_quantity AS difference_quantity
         FROM stocktake_items si
         INNER JOIN stocktake_orders so ON so.id = si.stocktake_order_id
         WHERE so.warehouse_id = ? AND so.status IN ('counting', 'review', 'completed')`,
      )
      .all(id) as StocktakeItemRow[];

    const bestByLocation = new Map<number, { status: StocktakeLayerStatus; orderId: number }>();
    for (const row of itemRows) {
      const status = resolveItemStatus(row);
      const existing = bestByLocation.get(row.location_id);
      if (!existing || priorityRank(status) < priorityRank(existing.status)) {
        bestByLocation.set(row.location_id, { status, orderId: row.stocktake_order_id });
      }
    }

    const cells = locationRows.map((loc) => {
      const best = bestByLocation.get(loc.id);
      return {
        locationId: loc.id,
        status: best?.status ?? ("not_started" as StocktakeLayerStatus),
        stocktakeOrderId: best?.orderId ?? null,
      };
    });

    return { warehouseId: id, cells };
  }
}
