import type { SqliteDatabase } from "../../db/connection.js";
import {
  normalizeBatchNo,
  validateNonNegativeInt,
  ValidationError,
} from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { escapeCsvField } from "../audit/auditCsv.js";
import type {
  StocktakeCompleteResult,
  StocktakeConflict,
  StocktakeItemFilter,
  StocktakeItemsPage,
  StocktakeItemView,
  StocktakeOrder,
  StocktakeOrderDetail,
  StocktakeOrderStatus,
  StocktakeScopeSummary,
  StocktakeScopeType,
  StocktakeSummary,
} from "./stocktakeTypes.js";
import { StocktakeConcurrencyError } from "./stocktakeTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

export const STOCKTAKE_PAGE_SIZE = 100;

/** SQLite default SQLITE_MAX_VARIABLE_NUMBER is 999; keep margin for other binds. */
const SQL_IN_CHUNK = 400;

function chunkIds(ids: number[], size = SQL_IN_CHUNK): number[][] {
  if (ids.length === 0) return [];
  const out: number[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    out.push(ids.slice(i, i + size));
  }
  return out;
}

const ITEM_SELECT = `
  SELECT
    i.*,
    p.reference AS product_reference,
    p.name AS product_name,
    p.barcode AS product_barcode,
    l.location_code AS location_code,
    l.status AS location_status,
    l.aisle AS aisle,
    w.code AS warehouse_code
  FROM stocktake_items i
  JOIN products p ON p.id = i.product_id
  JOIN locations l ON l.id = i.location_id
  JOIN warehouses w ON w.id = l.warehouse_id
`;

function mapOrder(row: Record<string, unknown>): StocktakeOrder {
  return {
    id: row.id as number,
    order_no: row.order_no as string,
    status: row.status as StocktakeOrderStatus,
    count_mode: ((row.count_mode as string | undefined) ?? "detailed") as
      | "detailed"
      | "quick",
    scope_type: row.scope_type as StocktakeScopeType,
    warehouse_id: row.warehouse_id as number,
    scope_payload: row.scope_payload as string,
    remark: (row.remark as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    source_type: (row.source_type as string | null) ?? null,
    source_ref: (row.source_ref as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    started_at: (row.started_at as string | null) ?? null,
    completed_at: (row.completed_at as string | null) ?? null,
  };
}

function mapItemView(row: Record<string, unknown>): StocktakeItemView {
  return {
    id: row.id as number,
    stocktake_order_id: row.stocktake_order_id as number,
    product_id: row.product_id as number,
    location_id: row.location_id as number,
    batch_no: (row.batch_no as string | null) ?? null,
    snapshot_quantity: row.snapshot_quantity as number,
    counted_quantity: (row.counted_quantity as number | null) ?? null,
    difference_quantity: (row.difference_quantity as number | null) ?? null,
    snapshot_revision: row.snapshot_revision as number,
    remark: (row.remark as string | null) ?? null,
    counted_at: (row.counted_at as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    product_reference: row.product_reference as string,
    product_name: row.product_name as string,
    product_barcode: (row.product_barcode as string | null) ?? null,
    location_code: row.location_code as string,
    warehouse_code: row.warehouse_code as string,
    location_status: row.location_status as string,
    aisle: row.aisle as string,
  };
}

export interface CreateStocktakeInput {
  warehouseId: number;
  scopeType: StocktakeScopeType;
  aisles?: string[];
  locationIds?: number[];
  remark?: string | null;
  createdBy?: string | null;
  countMode?: "detailed" | "quick";
  sourceType?: string | null;
  sourceRef?: string | null;
}

export class StocktakeService {
  private readonly inventory: InventoryService;

  constructor(private readonly db: SqliteDatabase) {
    this.inventory = new InventoryService(db);
  }

  allocateOrderNo(now = new Date()): string {
    const key = dayKey(now);
    const existing = this.db
      .prepare(
        "SELECT last_seq FROM stocktake_order_sequences WHERE day_key = ?",
      )
      .get(key) as { last_seq: number } | undefined;

    let next: number;
    if (!existing) {
      this.db
        .prepare(
          "INSERT INTO stocktake_order_sequences (day_key, last_seq) VALUES (?, 1)",
        )
        .run(key);
      next = 1;
    } else {
      next = existing.last_seq + 1;
      this.db
        .prepare(
          "UPDATE stocktake_order_sequences SET last_seq = ? WHERE day_key = ?",
        )
        .run(next, key);
    }
    return `ST${key}${String(next).padStart(4, "0")}`;
  }

  createOrder(input: CreateStocktakeInput): StocktakeOrder {
    const warehouseId = input.warehouseId;
    if (!Number.isInteger(warehouseId) || warehouseId < 1) {
      throw new ValidationError("WAREHOUSE_REQUIRED");
    }
    const wh = this.db
      .prepare("SELECT id FROM warehouses WHERE id = ?")
      .get(warehouseId) as { id: number } | undefined;
    if (!wh) throw new ValidationError("UNKNOWN_WAREHOUSE");

    const scopePayload = this.buildAndValidateScope(
      warehouseId,
      input.scopeType,
      input.aisles,
      input.locationIds,
    );

    const countMode = input.countMode === "quick" ? "quick" : "detailed";

    const run = this.db.transaction(() => {
      const ts = nowIso();
      const orderNo = this.allocateOrderNo();
      const result = this.db
        .prepare(
          `INSERT INTO stocktake_orders (
             order_no, status, count_mode, scope_type, warehouse_id, scope_payload,
             remark, created_by, source_type, source_ref,
             created_at, updated_at, started_at, completed_at
           ) VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          orderNo,
          countMode,
          input.scopeType,
          warehouseId,
          JSON.stringify(scopePayload),
          input.remark ?? null,
          input.createdBy ?? null,
          input.sourceType ?? null,
          input.sourceRef ?? null,
          ts,
          ts,
        );
      return Number(result.lastInsertRowid);
    });
    return this.getOrder(run())!;
  }

  getOrder(id: number): StocktakeOrder | null {
    const row = this.db
      .prepare("SELECT * FROM stocktake_orders WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapOrder(row) : null;
  }

  listOrders(status?: StocktakeOrderStatus | "all"): StocktakeOrder[] {
    let rows: Record<string, unknown>[];
    if (!status || status === "all") {
      rows = this.db
        .prepare(
          `SELECT * FROM stocktake_orders
           ORDER BY created_at DESC, id DESC`,
        )
        .all() as Record<string, unknown>[];
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM stocktake_orders
           WHERE status = ?
           ORDER BY created_at DESC, id DESC`,
        )
        .all(status) as Record<string, unknown>[];
    }
    return rows.map(mapOrder);
  }

  getDetail(id: number): StocktakeOrderDetail | null {
    const order = this.getOrder(id);
    if (!order) return null;
    const wh = this.db
      .prepare("SELECT code, name FROM warehouses WHERE id = ?")
      .get(order.warehouse_id) as { code: string; name: string };
    const parsed = this.parseScope(order);
    return {
      order,
      warehouse_code: wh.code,
      warehouse_name: wh.name,
      scopeSummary: this.computeScopeSummary(order),
      summary: this.computeSummary(id),
      parsedScope: parsed,
    };
  }

  updateOrder(
    id: number,
    input: { remark?: string | null },
  ): StocktakeOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    this.db
      .prepare(
        `UPDATE stocktake_orders SET remark = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.remark ?? order.remark, nowIso(), id);
    return this.getOrder(id)!;
  }

  deleteDraft(id: number): void {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    this.db.prepare("DELETE FROM stocktake_orders WHERE id = ?").run(id);
  }

  cancelOrder(id: number): StocktakeOrder {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft" && order.status !== "counting") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const result = this.db
      .prepare(
        `UPDATE stocktake_orders
         SET status = 'cancelled', updated_at = ?
         WHERE id = ? AND status IN ('draft', 'counting')`,
      )
      .run(nowIso(), id);
    if (result.changes === 0) {
      throw new ValidationError("ORDER_STATUS_CHANGED");
    }
    return this.getOrder(id)!;
  }

  /**
   * Start counting: freeze scope into stocktake_items snapshot.
   */
  start(id: number): StocktakeOrderDetail {
    const started = Date.now();
    const run = this.db.transaction(() => {
      const order = this.getOrder(id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      if (order.count_mode !== "detailed") {
        throw new ValidationError("QUICK_MODE_USE_QUICK_START");
      }
      if (order.status !== "draft") {
        throw new ValidationError("ORDER_STATUS_INVALID");
      }

      const locationIds = this.resolveScopeLocationIds(order);
      if (locationIds.length === 0) {
        throw new ValidationError("SCOPE_EMPTY");
      }

      type SnapshotRow = {
        product_id: number;
        location_id: number;
        batch_no: string | null;
        quantity: number;
        revision: number;
      };
      const rows: SnapshotRow[] = [];
      if (order.scope_type === "warehouse") {
        const warehouseRows = this.db
          .prepare(
            `SELECT pl.product_id, pl.location_id, pl.batch_no, pl.quantity, pl.revision
             FROM product_locations pl
             JOIN locations l ON l.id = pl.location_id
             WHERE l.warehouse_id = ?
               AND l.status = 'active'
             ORDER BY pl.id`,
          )
          .all(order.warehouse_id) as SnapshotRow[];
        rows.push(...warehouseRows);
      } else {
        for (const chunk of chunkIds(locationIds)) {
          const placeholders = chunk.map(() => "?").join(",");
          const chunkRows = this.db
            .prepare(
              `SELECT pl.product_id, pl.location_id, pl.batch_no, pl.quantity, pl.revision
               FROM product_locations pl
               JOIN locations l ON l.id = pl.location_id
               WHERE pl.location_id IN (${placeholders})
                 AND l.status = 'active'
               ORDER BY pl.id`,
            )
            .all(...chunk) as SnapshotRow[];
          rows.push(...chunkRows);
        }
      }

      const ts = nowIso();
      const insert = this.db.prepare(
        `INSERT INTO stocktake_items (
           stocktake_order_id, product_id, location_id, batch_no,
           snapshot_quantity, counted_quantity, difference_quantity,
           snapshot_revision, remark, counted_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, ?, ?)`,
      );

      for (const row of rows) {
        insert.run(
          id,
          row.product_id,
          row.location_id,
          normalizeBatchNo(row.batch_no),
          row.quantity,
          row.revision,
          ts,
          ts,
        );
      }

      const result = this.db
        .prepare(
          `UPDATE stocktake_orders
           SET status = 'counting', started_at = ?, updated_at = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(ts, ts, id);
      if (result.changes === 0) {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }
    });

    run();
    const detail = this.getDetail(id);
    if (!detail) throw new Error("Failed to read stocktake after start");
    console.info(
      `[wms:stocktake] start order=${detail.order.order_no} items=${detail.summary.totalItems} durationMs=${Date.now() - started}`,
    );
    return detail;
  }

  updateCount(
    orderId: number,
    itemId: number,
    countedQuantity: number,
    remark?: string | null,
  ): StocktakeItemView {
    const order = this.getOrder(orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.count_mode !== "detailed") {
      throw new ValidationError("QUICK_MODE_USE_QUICK_API");
    }
    if (order.status !== "counting") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
    const qty = validateNonNegativeInt("counted_quantity", countedQuantity);

    const item = this.db
      .prepare(
        `SELECT id, snapshot_quantity FROM stocktake_items
         WHERE id = ? AND stocktake_order_id = ?`,
      )
      .get(itemId, orderId) as
      | { id: number; snapshot_quantity: number }
      | undefined;
    if (!item) throw new ValidationError("ITEM_NOT_FOUND");

    const diff = qty - item.snapshot_quantity;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE stocktake_items
         SET counted_quantity = ?,
             difference_quantity = ?,
             remark = COALESCE(?, remark),
             counted_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(qty, diff, remark ?? null, ts, ts, itemId);

    this.db
      .prepare(`UPDATE stocktake_orders SET updated_at = ? WHERE id = ?`)
      .run(ts, orderId);

    const view = this.db
      .prepare(`${ITEM_SELECT} WHERE i.id = ?`)
      .get(itemId) as Record<string, unknown>;
    return mapItemView(view);
  }

  addSurplusItem(input: {
    orderId: number;
    productId: number;
    locationId: number;
    batchNo?: string | null;
    countedQuantity: number;
    remark?: string | null;
  }): StocktakeItemView {
    const order = this.getOrder(input.orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.count_mode !== "detailed") {
      throw new ValidationError("QUICK_MODE_USE_QUICK_API");
    }
    if (order.status !== "counting") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }

    const counted = validateNonNegativeInt(
      "counted_quantity",
      input.countedQuantity,
    );
    if (counted < 1) {
      throw new ValidationError("SURPLUS_COUNTED_REQUIRED");
    }

    const product = this.db
      .prepare("SELECT id FROM products WHERE id = ?")
      .get(input.productId) as { id: number } | undefined;
    if (!product) throw new ValidationError("UNKNOWN_PRODUCT");

    const locationIds = new Set(this.resolveScopeLocationIds(order));
    if (!locationIds.has(input.locationId)) {
      throw new ValidationError("LOCATION_OUT_OF_SCOPE");
    }

    const loc = this.db
      .prepare("SELECT id, status FROM locations WHERE id = ?")
      .get(input.locationId) as { id: number; status: string } | undefined;
    if (!loc) throw new ValidationError("UNKNOWN_LOCATION");
    if (loc.status !== "active") {
      throw new ValidationError("LOCATION_NOT_ACTIVE");
    }

    const batchNo = normalizeBatchNo(input.batchNo);
    const existing = this.db
      .prepare(
        `SELECT id FROM stocktake_items
         WHERE stocktake_order_id = ?
           AND product_id = ?
           AND location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(input.orderId, input.productId, input.locationId, batchNo) as
      | { id: number }
      | undefined;
    if (existing) throw new ValidationError("ITEM_DUPLICATE");

    const live = this.db
      .prepare(
        `SELECT id, quantity FROM product_locations
         WHERE product_id = ?
           AND location_id = ?
           AND ifnull(batch_no, '') = ifnull(?, '')`,
      )
      .get(input.productId, input.locationId, batchNo) as
      | { id: number; quantity: number }
      | undefined;
    if (live) {
      throw new ValidationError("ITEM_DUPLICATE");
    }

    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO stocktake_items (
           stocktake_order_id, product_id, location_id, batch_no,
           snapshot_quantity, counted_quantity, difference_quantity,
           snapshot_revision, remark, counted_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        input.orderId,
        input.productId,
        input.locationId,
        batchNo,
        counted,
        counted,
        input.remark ?? null,
        ts,
        ts,
        ts,
      );

    this.db
      .prepare(`UPDATE stocktake_orders SET updated_at = ? WHERE id = ?`)
      .run(ts, input.orderId);

    const view = this.db
      .prepare(`${ITEM_SELECT} WHERE i.id = ?`)
      .get(Number(result.lastInsertRowid)) as Record<string, unknown>;
    return mapItemView(view);
  }

  enterReview(id: number): StocktakeOrderDetail {
    const order = this.getOrder(id);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.count_mode !== "detailed") {
      throw new ValidationError("QUICK_MODE_USE_QUICK_API");
    }
    if (order.status !== "counting") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }

    const uncounted = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM stocktake_items
         WHERE stocktake_order_id = ? AND counted_quantity IS NULL`,
      )
      .get(id) as { c: number };
    if (uncounted.c > 0) {
      throw new ValidationError(`UNCOUNTED_ITEMS:${uncounted.c}`);
    }

    const total = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM stocktake_items WHERE stocktake_order_id = ?`,
      )
      .get(id) as { c: number };
    if (total.c === 0) {
      throw new ValidationError("ORDER_EMPTY");
    }

    // Recompute differences server-side (never trust client).
    this.db
      .prepare(
        `UPDATE stocktake_items
         SET difference_quantity = counted_quantity - snapshot_quantity,
             updated_at = ?
         WHERE stocktake_order_id = ?`,
      )
      .run(nowIso(), id);

    const result = this.db
      .prepare(
        `UPDATE stocktake_orders
         SET status = 'review', updated_at = ?
         WHERE id = ? AND status = 'counting'`,
      )
      .run(nowIso(), id);
    if (result.changes === 0) {
      throw new ValidationError("ORDER_STATUS_CHANGED");
    }
    return this.getDetail(id)!;
  }

  findConflicts(id: number): StocktakeConflict[] {
    const items = this.db
      .prepare(
        `SELECT i.id, i.product_id, i.location_id, i.batch_no,
                i.snapshot_quantity, i.snapshot_revision,
                p.reference AS product_reference, p.name AS product_name,
                l.location_code
         FROM stocktake_items i
         JOIN products p ON p.id = i.product_id
         JOIN locations l ON l.id = i.location_id
         WHERE i.stocktake_order_id = ?`,
      )
      .all(id) as Array<{
      id: number;
      product_id: number;
      location_id: number;
      batch_no: string | null;
      snapshot_quantity: number;
      snapshot_revision: number;
      product_reference: string;
      product_name: string;
      location_code: string;
    }>;

    const conflicts: StocktakeConflict[] = [];
    const liveStmt = this.db.prepare(
      `SELECT quantity, revision FROM product_locations
       WHERE product_id = ?
         AND location_id = ?
         AND ifnull(batch_no, '') = ifnull(?, '')`,
    );

    for (const item of items) {
      const live = liveStmt.get(
        item.product_id,
        item.location_id,
        item.batch_no,
      ) as { quantity: number; revision: number } | undefined;
      const currentQuantity = live?.quantity ?? 0;
      const currentRevision = live?.revision ?? 0;
      if (
        currentQuantity !== item.snapshot_quantity ||
        currentRevision !== item.snapshot_revision
      ) {
        conflicts.push({
          itemId: item.id,
          productId: item.product_id,
          productReference: item.product_reference,
          productName: item.product_name,
          locationId: item.location_id,
          locationCode: item.location_code,
          batchNo: item.batch_no,
          snapshotQuantity: item.snapshot_quantity,
          currentQuantity,
          snapshotRevision: item.snapshot_revision,
          currentRevision,
        });
      }
    }
    return conflicts;
  }

  complete(id: number): StocktakeCompleteResult {
    const started = Date.now();
    let adjustedLines = 0;

    const run = this.db.transaction(() => {
      const order = this.getOrder(id);
      if (!order) throw new ValidationError("ORDER_NOT_FOUND");
      // Stage 20.5: cycle-linked stocktakes must adjust via CycleCountApprovalService
      if (
        order.source_type === "cycle_count_task" ||
        order.source_type === "cycle_count_plan"
      ) {
        throw new ValidationError("cycle_count_legacy_bypass_attempt");
      }
      if (order.count_mode !== "detailed") {
        throw new ValidationError("QUICK_MODE_USE_QUICK_API");
      }
      if (order.status === "completed") {
        throw new ValidationError("ORDER_ALREADY_COMPLETED");
      }
      if (order.status !== "review") {
        throw new ValidationError("ORDER_STATUS_INVALID");
      }

      const items = this.db
        .prepare(`SELECT * FROM stocktake_items WHERE stocktake_order_id = ?`)
        .all(id) as Array<{
        id: number;
        product_id: number;
        location_id: number;
        batch_no: string | null;
        snapshot_quantity: number;
        counted_quantity: number | null;
      }>;
      if (items.length === 0) throw new ValidationError("ORDER_EMPTY");

      for (const item of items) {
        if (item.counted_quantity === null) {
          throw new ValidationError("UNCOUNTED_ITEMS");
        }
        validateNonNegativeInt("counted_quantity", item.counted_quantity);
      }

      const conflicts = this.findConflicts(id);
      if (conflicts.length > 0) {
        throw new StocktakeConcurrencyError(conflicts);
      }

      const correlationId = InventoryService.newCorrelationId();

      for (const item of items) {
        const counted = item.counted_quantity!;
        const delta = counted - item.snapshot_quantity;
        if (delta === 0) continue;

        this.inventory.adjustInventoryToQuantity({
          productId: item.product_id,
          locationId: item.location_id,
          batchNo: item.batch_no,
          expectedCurrentQuantity: item.snapshot_quantity,
          targetQuantity: counted,
          audit: {
            transactionType: "stocktake_adjustment",
            sourceType: "stocktake_order",
            sourceRef: order.order_no,
            sourceId: order.id,
            sourceLineId: item.id,
            correlationId,
            operatorId: order.created_by ?? null,
            operatorNameSnapshot: order.created_by ?? null,
            deviceRef: "Desktop",
            remark: `snapshot=${item.snapshot_quantity};counted=${counted};diff=${delta}`,
          },
        });
        adjustedLines += 1;
      }

      const ts = nowIso();
      const result = this.db
        .prepare(
          `UPDATE stocktake_orders
           SET status = 'completed', completed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'review'`,
        )
        .run(ts, ts, id);
      if (result.changes === 0) {
        throw new ValidationError("ORDER_STATUS_CHANGED");
      }
    });

    try {
      run();
    } catch (error) {
      if (error instanceof StocktakeConcurrencyError) {
        return {
          outcome: "conflict",
          detail: this.getDetail(id)!,
          conflicts: error.conflicts,
        };
      }
      throw error;
    }

    const detail = this.getDetail(id)!;
    console.info(
      `[wms:stocktake] complete order=${detail.order.order_no} adjusted=${adjustedLines} durationMs=${Date.now() - started}`,
    );
    return { outcome: "completed", detail, adjustedLines };
  }

  listItemsPage(input: {
    orderId: number;
    page?: number;
    pageSize?: number;
    filter?: StocktakeItemFilter;
  }): StocktakeItemsPage {
    const order = this.getOrder(input.orderId);
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");

    const pageSize = Math.min(
      500,
      Math.max(1, input.pageSize ?? STOCKTAKE_PAGE_SIZE),
    );
    const page = Math.max(1, input.page ?? 1);
    const filter = input.filter ?? "all";

    const where: string[] = ["i.stocktake_order_id = ?"];
    const params: unknown[] = [input.orderId];

    switch (filter) {
      case "uncounted":
        where.push("i.counted_quantity IS NULL");
        break;
      case "counted":
        where.push("i.counted_quantity IS NOT NULL");
        break;
      case "match":
        where.push(
          "i.counted_quantity IS NOT NULL AND i.difference_quantity = 0",
        );
        break;
      case "surplus":
        where.push(
          "i.counted_quantity IS NOT NULL AND i.difference_quantity > 0",
        );
        break;
      case "shortage":
        where.push(
          "i.counted_quantity IS NOT NULL AND i.difference_quantity < 0",
        );
        break;
      case "conflict": {
        where.push(`(
          ifnull((
            SELECT pl.quantity FROM product_locations pl
            WHERE pl.product_id = i.product_id
              AND pl.location_id = i.location_id
              AND ifnull(pl.batch_no, '') = ifnull(i.batch_no, '')
          ), 0) <> i.snapshot_quantity
          OR ifnull((
            SELECT pl.revision FROM product_locations pl
            WHERE pl.product_id = i.product_id
              AND pl.location_id = i.location_id
              AND ifnull(pl.batch_no, '') = ifnull(i.batch_no, '')
          ), 0) <> i.snapshot_revision
        )`);
        break;
      }
      default:
        break;
    }

    const whereSql = where.join(" AND ");
    const totalRows = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_items WHERE stocktake_order_id = ?`,
        )
        .get(input.orderId) as { c: number }
    ).c;

    const filteredTotal = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_items i WHERE ${whereSql}`,
        )
        .get(...params) as { c: number }
    ).c;

    const pageCount = Math.max(1, Math.ceil(filteredTotal / pageSize));
    const safePage = Math.min(page, pageCount);
    const offset = (safePage - 1) * pageSize;

    const rows = this.db
      .prepare(
        `${ITEM_SELECT}
         WHERE ${whereSql}
         ORDER BY i.id
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as Record<string, unknown>[];

    return {
      page: safePage,
      pageSize,
      totalRows,
      filteredTotal,
      pageCount,
      filter,
      rows: rows.map(mapItemView),
    };
  }

  listScopeOptions(warehouseId: number): {
    aisles: string[];
    locations: Array<{ id: number; location_code: string; aisle: string }>;
  } {
    if (!Number.isInteger(warehouseId) || warehouseId < 1) {
      throw new ValidationError("WAREHOUSE_REQUIRED");
    }
    const aisles = this.db
      .prepare(
        `SELECT DISTINCT aisle FROM locations
         WHERE warehouse_id = ? AND status = 'active'
         ORDER BY aisle COLLATE NOCASE`,
      )
      .all(warehouseId)
      .map((r) => (r as { aisle: string }).aisle);

    const locations = this.db
      .prepare(
        `SELECT id, location_code, aisle FROM locations
         WHERE warehouse_id = ? AND status = 'active'
         ORDER BY location_code COLLATE NOCASE`,
      )
      .all(warehouseId) as Array<{
      id: number;
      location_code: string;
      aisle: string;
    }>;

    return { aisles, locations };
  }

  previewScope(input: {
    warehouseId: number;
    scopeType: StocktakeScopeType;
    aisles?: string[];
    locationIds?: number[];
  }): StocktakeScopeSummary {
    const payload = this.buildAndValidateScope(
      input.warehouseId,
      input.scopeType,
      input.aisles,
      input.locationIds,
    );
    const fakeOrder: StocktakeOrder = {
      id: 0,
      order_no: "",
      status: "draft",
      count_mode: "detailed",
      scope_type: input.scopeType,
      warehouse_id: input.warehouseId,
      scope_payload: JSON.stringify(payload),
      remark: null,
      created_by: null,
      source_type: null,
      source_ref: null,
      created_at: "",
      updated_at: "",
      started_at: null,
      completed_at: null,
    };
    return this.computeScopeSummary(fakeOrder);
  }

  buildDifferencesCsv(
    orderId: number,
    options?: { allItems?: boolean },
  ): string {
    const detail = this.getDetail(orderId);
    if (!detail) throw new ValidationError("ORDER_NOT_FOUND");

    const allItems = options?.allItems === true;
    const rows = this.db
      .prepare(
        `${ITEM_SELECT}
         WHERE i.stocktake_order_id = ?
           ${allItems ? "" : "AND i.difference_quantity IS NOT NULL AND i.difference_quantity <> 0"}
         ORDER BY i.id`,
      )
      .all(orderId) as Record<string, unknown>[];

    const header = [
      "Stocktake No",
      "Reference",
      "Barcode",
      "Product Name",
      "Warehouse",
      "Location Code",
      "Batch No",
      "Snapshot Quantity",
      "Counted Quantity",
      "Difference",
      "Status",
      "Remark",
    ]
      .map((h) => escapeCsvField(h))
      .join(",");

    const lines = [header];
    for (const raw of rows) {
      const item = mapItemView(raw);
      let status = "uncounted";
      if (item.counted_quantity !== null) {
        if (item.difference_quantity === 0) status = "match";
        else if ((item.difference_quantity ?? 0) > 0) status = "surplus";
        else status = "shortage";
      }
      lines.push(
        [
          detail.order.order_no,
          item.product_reference,
          item.product_barcode,
          item.product_name,
          item.warehouse_code,
          item.location_code,
          item.batch_no,
          item.snapshot_quantity,
          item.counted_quantity,
          item.difference_quantity,
          status,
          item.remark,
        ]
          .map((v) => escapeCsvField(v))
          .join(","),
      );
    }
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  private buildAndValidateScope(
    warehouseId: number,
    scopeType: StocktakeScopeType,
    aisles?: string[],
    locationIds?: number[],
  ): Record<string, unknown> {
    if (scopeType === "warehouse") {
      const count = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM locations
             WHERE warehouse_id = ? AND status = 'active'`,
          )
          .get(warehouseId) as { c: number }
      ).c;
      if (count === 0) throw new ValidationError("SCOPE_EMPTY");
      return {};
    }

    if (scopeType === "aisle") {
      const list = (aisles ?? [])
        .map((a) => a.trim())
        .filter((a) => a.length > 0);
      if (list.length === 0) throw new ValidationError("SCOPE_EMPTY");
      const unique = [...new Set(list)];
      for (const aisle of unique) {
        const row = this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM locations
             WHERE warehouse_id = ? AND aisle = ? AND status = 'active'`,
          )
          .get(warehouseId, aisle) as { c: number };
        if (row.c === 0) {
          throw new ValidationError("UNKNOWN_AISLE");
        }
      }
      return { aisles: unique };
    }

    if (scopeType === "locations") {
      const ids = [...new Set((locationIds ?? []).filter((n) => Number.isInteger(n) && n > 0))];
      if (ids.length === 0) throw new ValidationError("SCOPE_EMPTY");
      for (const locId of ids) {
        const loc = this.db
          .prepare(
            `SELECT id, warehouse_id, status FROM locations WHERE id = ?`,
          )
          .get(locId) as
          | { id: number; warehouse_id: number; status: string }
          | undefined;
        if (!loc) throw new ValidationError("UNKNOWN_LOCATION");
        if (loc.warehouse_id !== warehouseId) {
          throw new ValidationError("LOCATION_WAREHOUSE_MISMATCH");
        }
        if (loc.status !== "active") {
          throw new ValidationError("LOCATION_NOT_ACTIVE");
        }
      }
      return { locationIds: ids };
    }

    throw new ValidationError("INVALID_SCOPE_TYPE");
  }

  private parseScope(order: StocktakeOrder): {
    scopeType: StocktakeScopeType;
    aisles: string[];
    locationIds: number[];
  } {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(order.scope_payload) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    const aisles = Array.isArray(payload.aisles)
      ? (payload.aisles as unknown[]).filter((a): a is string => typeof a === "string")
      : [];
    const locationIds = Array.isArray(payload.locationIds)
      ? (payload.locationIds as unknown[]).filter(
          (n): n is number => typeof n === "number",
        )
      : [];
    return {
      scopeType: order.scope_type,
      aisles,
      locationIds,
    };
  }

  /** Active location ids for an order's scope (shared with quick count). */
  resolveScopeLocationIds(order: StocktakeOrder): number[] {
    const parsed = this.parseScope(order);
    if (order.scope_type === "warehouse") {
      return (
        this.db
          .prepare(
            `SELECT id FROM locations
             WHERE warehouse_id = ? AND status = 'active'
             ORDER BY id`,
          )
          .all(order.warehouse_id) as Array<{ id: number }>
      ).map((r) => r.id);
    }
    if (order.scope_type === "aisle") {
      if (parsed.aisles.length === 0) return [];
      const ph = parsed.aisles.map(() => "?").join(",");
      return (
        this.db
          .prepare(
            `SELECT id FROM locations
             WHERE warehouse_id = ? AND status = 'active'
               AND aisle IN (${ph})
             ORDER BY id`,
          )
          .all(order.warehouse_id, ...parsed.aisles) as Array<{ id: number }>
      ).map((r) => r.id);
    }
    return parsed.locationIds;
  }

  private computeScopeSummary(order: StocktakeOrder): StocktakeScopeSummary {
    const locationIds = this.resolveScopeLocationIds(order);
    if (locationIds.length === 0) {
      return {
        locationCount: 0,
        relationCount: 0,
        batchCount: 0,
        totalQuantity: 0,
      };
    }

    // Warehouse-wide: avoid huge IN (...) lists (SQLite ~999 bind limit).
    if (order.scope_type === "warehouse") {
      const stats = this.db
        .prepare(
          `SELECT
             COUNT(*) AS relation_count,
             COUNT(DISTINCT ifnull(pl.batch_no, '')) AS batch_count,
             COALESCE(SUM(pl.quantity), 0) AS total_quantity
           FROM product_locations pl
           JOIN locations l ON l.id = pl.location_id
           WHERE l.warehouse_id = ?
             AND l.status = 'active'`,
        )
        .get(order.warehouse_id) as {
        relation_count: number;
        batch_count: number;
        total_quantity: number;
      };
      return {
        locationCount: locationIds.length,
        relationCount: stats.relation_count,
        batchCount: stats.batch_count,
        totalQuantity: stats.total_quantity,
      };
    }

    let relationCount = 0;
    let totalQuantity = 0;
    const batches = new Set<string>();
    for (const chunk of chunkIds(locationIds)) {
      const ph = chunk.map(() => "?").join(",");
      const stats = this.db
        .prepare(
          `SELECT
             COUNT(*) AS relation_count,
             COALESCE(SUM(quantity), 0) AS total_quantity
           FROM product_locations
           WHERE location_id IN (${ph})`,
        )
        .get(...chunk) as {
        relation_count: number;
        total_quantity: number;
      };
      relationCount += stats.relation_count;
      totalQuantity += stats.total_quantity;
      const batchRows = this.db
        .prepare(
          `SELECT DISTINCT ifnull(batch_no, '') AS batch_no
           FROM product_locations
           WHERE location_id IN (${ph})`,
        )
        .all(...chunk) as Array<{ batch_no: string }>;
      for (const row of batchRows) batches.add(row.batch_no);
    }
    return {
      locationCount: locationIds.length,
      relationCount,
      batchCount: batches.size,
      totalQuantity,
    };
  }

  private computeSummary(orderId: number): StocktakeSummary {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_items,
           SUM(CASE WHEN counted_quantity IS NOT NULL THEN 1 ELSE 0 END) AS counted_items,
           SUM(CASE WHEN counted_quantity IS NULL THEN 1 ELSE 0 END) AS uncounted_items,
           SUM(CASE WHEN counted_quantity IS NOT NULL AND difference_quantity = 0 THEN 1 ELSE 0 END) AS match_items,
           SUM(CASE WHEN counted_quantity IS NOT NULL AND difference_quantity > 0 THEN 1 ELSE 0 END) AS surplus_items,
           SUM(CASE WHEN counted_quantity IS NOT NULL AND difference_quantity < 0 THEN 1 ELSE 0 END) AS shortage_items,
           COALESCE(SUM(CASE WHEN difference_quantity > 0 THEN difference_quantity ELSE 0 END), 0) AS surplus_qty,
           COALESCE(SUM(CASE WHEN difference_quantity < 0 THEN ABS(difference_quantity) ELSE 0 END), 0) AS shortage_qty,
           COALESCE(SUM(CASE WHEN difference_quantity IS NOT NULL THEN difference_quantity ELSE 0 END), 0) AS net_diff
         FROM stocktake_items
         WHERE stocktake_order_id = ?`,
      )
      .get(orderId) as Record<string, number>;

    return {
      totalItems: row.total_items ?? 0,
      countedItems: row.counted_items ?? 0,
      uncountedItems: row.uncounted_items ?? 0,
      matchItems: row.match_items ?? 0,
      surplusItems: row.surplus_items ?? 0,
      shortageItems: row.shortage_items ?? 0,
      surplusQty: row.surplus_qty ?? 0,
      shortageQty: row.shortage_qty ?? 0,
      netDifference: row.net_diff ?? 0,
    };
  }
}
