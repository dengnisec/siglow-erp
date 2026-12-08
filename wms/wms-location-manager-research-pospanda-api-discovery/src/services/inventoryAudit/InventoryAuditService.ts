import type { SqliteDatabase } from "../../db/connection.js";
import {
  normalizeBatchNo,
  ValidationError,
  validatePositiveInt,
} from "../../db/validation.js";
import type {
  InventoryAuditEventDetail,
  InventoryAuditEventRow,
  InventoryAuditExternalSourceInfo,
  InventoryAuditFilter,
  InventoryAuditFilterOptions,
  InventoryAuditIntegrity,
  InventoryAuditNavigation,
  InventoryAuditPaginationOptions,
  InventoryAuditRelationshipSummary,
  InventoryAuditSort,
  InventoryAuditTimelineResult,
  InventoryAuditTransactionDetail,
  InventoryAuditTransactionRow,
  IntegrationTraceabilityStatus,
  KeysetCursor,
  PageResult,
} from "./inventoryAuditTypes.js";

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;
const SORT_COLUMNS: Record<string, string> = {
  created_at: "t.created_at",
  transaction_no: "t.transaction_no",
  quantity_delta: "t.quantity_delta",
  product_reference: "p.reference",
  location_code: "l.location_code",
};

const SELECT_JOINED = `
  SELECT t.*, p.reference AS product_reference, p.name AS product_name,
         l.location_code, w.code AS warehouse_code
  FROM inventory_transactions t
  JOIN products p ON p.id = t.product_id
  JOIN locations l ON l.id = t.location_id
  LEFT JOIN warehouses w ON w.id = COALESCE(t.warehouse_id, l.warehouse_id)`;

function pageNumber(value: number | undefined): number {
  if (value === undefined) return 1;
  return validatePositiveInt("page", value);
}

function pageSizeNumber(value: number | undefined): number {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  const result = validatePositiveInt("pageSize", value);
  return Math.min(result, MAX_PAGE_SIZE);
}

function dateThirtyDaysAgo(): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - 30);
  return date.toISOString();
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function mapTransaction(row: Record<string, unknown>): InventoryAuditTransactionRow {
  return {
    id: Number(row.id),
    transaction_no: (row.transaction_no as string | null) ?? null,
    transaction_type: (row.transaction_type as string | null) ?? null,
    product_id: Number(row.product_id),
    product_reference: String(row.product_reference),
    product_name: String(row.product_name),
    warehouse_id: row.warehouse_id == null ? null : Number(row.warehouse_id),
    warehouse_code: (row.warehouse_code as string | null) ?? null,
    location_id: Number(row.location_id),
    location_code: String(row.location_code),
    batch_no: (row.batch_no as string | null) ?? null,
    quantity_before:
      row.quantity_before == null ? null : Number(row.quantity_before),
    quantity_delta: Number(row.quantity_delta),
    quantity_after: Number(row.quantity_after),
    revision_before:
      row.revision_before == null ? null : Number(row.revision_before),
    revision_after:
      row.revision_after == null ? null : Number(row.revision_after),
    source_type: String(row.source_type),
    source_id: row.source_id == null ? null : Number(row.source_id),
    source_ref: String(row.source_ref),
    source_line_id:
      row.source_line_id == null ? null : Number(row.source_line_id),
    correlation_id: (row.correlation_id as string | null) ?? null,
    operator_id: (row.operator_id as string | null) ?? null,
    operator_name_snapshot:
      (row.operator_name_snapshot as string | null) ?? null,
    device_ref: (row.device_ref as string | null) ?? null,
    reason: (row.reason as string | null) ?? null,
    remark: (row.remark as string | null) ?? null,
    created_at: String(row.created_at),
  };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let output = String(value);
  if (/^[=+\-@]/.test(output)) output = `'${output}`;
  if (/[",\r\n]/.test(output)) output = `"${output.replace(/"/g, '""')}"`;
  return output;
}

export function inventoryAuditCsvLine(values: unknown[]): string {
  return `${values.map(csvCell).join(",")}\r\n`;
}

export function sourceNavigation(
  sourceType: string,
  sourceId: number | null,
  sourceRef: string,
): InventoryAuditNavigation {
  const kindByType: Record<string, InventoryAuditNavigation["kind"]> = {
    inbound_order: "inbound",
    inbound: "inbound",
    outbound_order: "outbound",
    outbound: "outbound",
    transfer_order: "transfer",
    transfer: "transfer",
    stocktake_order: "stocktake",
    stocktake: "stocktake",
    quick_stocktake: "quick_stocktake",
    initial_inventory_import: "inventory_import",
    import: "inventory_import",
  };
  const kind = kindByType[sourceType] ?? "none";
  return {
    kind,
    ...(sourceId == null ? {} : { id: sourceId }),
    ...(sourceRef ? { ref: sourceRef } : {}),
  };
}

/**
 * Source types that may be synced from an external system (ERP etc).
 * Maps a ledger source_type to the wms_entity_type recorded on external_entity_links.
 * Transfers, stocktakes, corrections, and layout clears are WMS-internal only.
 */
const INTEGRATABLE_SOURCE_ENTITY: Record<string, string> = {
  outbound_order: "outbound_order",
  outbound: "outbound_order",
  inbound_order: "inbound_order",
  inbound: "inbound_order",
};

export class InventoryAuditService {
  constructor(private readonly db: SqliteDatabase) {}

  filterOptions(): InventoryAuditFilterOptions {
    const rows = <T>(sql: string) => this.db.prepare(sql).all() as T[];
    return {
      warehouses: rows(
        "SELECT id, code, name FROM warehouses ORDER BY code",
      ),
      products: rows(
        "SELECT id, reference, name FROM products ORDER BY reference",
      ),
      locations: rows(
        "SELECT id, location_code, warehouse_id FROM locations ORDER BY location_code",
      ),
      transactionTypes: rows<{ value: string }>(
        `SELECT DISTINCT transaction_type AS value FROM inventory_transactions
         WHERE transaction_type IS NOT NULL ORDER BY value`,
      ).map((row) => row.value),
      sourceTypes: rows<{ value: string }>(
        "SELECT DISTINCT source_type AS value FROM inventory_transactions ORDER BY value",
      ).map((row) => row.value),
      operators: rows<{ id: string | null; name: string | null }>(
        `SELECT operator_id AS id, MAX(operator_name_snapshot) AS name
         FROM inventory_transactions GROUP BY operator_id
         ORDER BY operator_id IS NULL DESC, name`,
      ),
    };
  }

  /**
   * Offset mode (default, back-compat): page/pageSize with COUNT(*) — fine for small/medium
   * result sets or UIs that need a page number / total count.
   * Keyset mode (pass pagination.paginationMode "keyset" — recommended for new callers on large
   * tables): cursor-based, no COUNT(*), stable sort created_at DESC, id DESC. Only supported
   * with the default { field: "created_at", direction: "desc" } sort, since the cursor tuple
   * (createdAt, id) is only a valid tie-breaker for that ordering.
   */
  listTransactionsPage(
    filter: InventoryAuditFilter = {},
    page?: number,
    pageSize?: number,
    sort: InventoryAuditSort = { field: "created_at", direction: "desc" },
    pagination?: InventoryAuditPaginationOptions,
  ): PageResult<InventoryAuditTransactionRow> {
    if ((pagination?.paginationMode ?? "offset") === "keyset") {
      return this.listTransactionsKeyset(filter, pageSize, sort, pagination);
    }
    const p = pageNumber(page);
    const size = pageSizeNumber(pageSize);
    const column = SORT_COLUMNS[sort.field];
    if (!column || (sort.direction !== "asc" && sort.direction !== "desc")) {
      throw new ValidationError("invalid inventory audit sort");
    }
    const built = this.buildFilter(filter);
    const totalRows = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM inventory_transactions t
             JOIN products p ON p.id=t.product_id
             JOIN locations l ON l.id=t.location_id ${built.sql}`,
          )
          .get(...built.params) as { count: number }
      ).count,
    );
    const rows = this.db
      .prepare(
        `${SELECT_JOINED} ${built.sql}
         ORDER BY ${column} ${sort.direction.toUpperCase()}, t.id ${sort.direction.toUpperCase()}
         LIMIT ? OFFSET ?`,
      )
      .all(...built.params, size, (p - 1) * size) as Record<string, unknown>[];
    return {
      rows: rows.map(mapTransaction),
      page: p,
      pageSize: size,
      totalRows,
      pageCount: Math.max(1, Math.ceil(totalRows / size)),
    };
  }

  /**
   * Keyset next: (created_at < :c) OR (created_at = :c AND id < :id) — matches the stable
   * created_at DESC, id DESC sort. "prev" walks the same tuple in the opposite direction and
   * reverses the fetched rows back into created_at DESC, id DESC order before returning.
   */
  private listTransactionsKeyset(
    filter: InventoryAuditFilter,
    pageSize: number | undefined,
    sort: InventoryAuditSort,
    pagination: InventoryAuditPaginationOptions | undefined,
  ): PageResult<InventoryAuditTransactionRow> {
    if (sort.field !== "created_at" || sort.direction !== "desc") {
      throw new ValidationError(
        "keyset pagination requires the created_at desc sort (its id tie-breaker is the only one guaranteed stable)",
      );
    }
    const size = pageSizeNumber(pageSize);
    const navDirection = pagination?.direction ?? "next";
    const cursor = pagination?.cursor ?? null;
    const built = this.buildFilter(filter);

    let whereSql = built.sql;
    const params = [...built.params];
    let orderBy: string;
    if (!cursor) {
      orderBy = "t.created_at DESC, t.id DESC";
    } else if (navDirection === "next") {
      const clause = "(t.created_at < ? OR (t.created_at = ? AND t.id < ?))";
      whereSql = whereSql ? `${whereSql} AND ${clause}` : `WHERE ${clause}`;
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
      orderBy = "t.created_at DESC, t.id DESC";
    } else {
      const clause = "(t.created_at > ? OR (t.created_at = ? AND t.id > ?))";
      whereSql = whereSql ? `${whereSql} AND ${clause}` : `WHERE ${clause}`;
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
      orderBy = "t.created_at ASC, t.id ASC";
    }

    const rawRows = this.db
      .prepare(`${SELECT_JOINED} ${whereSql} ORDER BY ${orderBy} LIMIT ?`)
      .all(...params, size + 1) as Record<string, unknown>[];
    const hasExtra = rawRows.length > size;
    const pageRows = rawRows.slice(0, size);
    const orderedRows = navDirection === "prev" ? pageRows.slice().reverse() : pageRows;
    const mapped = orderedRows.map(mapTransaction);

    const nextCursor: KeysetCursor | null =
      mapped.length > 0
        ? { createdAt: mapped[mapped.length - 1]!.created_at, id: mapped[mapped.length - 1]!.id }
        : null;
    const prevCursor: KeysetCursor | null =
      mapped.length > 0 ? { createdAt: mapped[0]!.created_at, id: mapped[0]!.id } : null;

    const hasMoreNext = navDirection === "next" ? hasExtra : cursor != null;
    const hasMorePrev = navDirection === "prev" ? hasExtra : cursor != null;

    return {
      rows: mapped,
      page: 1,
      pageSize: size,
      totalRows: mapped.length,
      pageCount: 1,
      nextCursor: hasMoreNext ? nextCursor : null,
      prevCursor: hasMorePrev ? prevCursor : null,
      hasMore: hasMoreNext,
    };
  }

  getTransactionDetail(id: number): InventoryAuditTransactionDetail | null {
    validatePositiveInt("id", id);
    const row = this.db
      .prepare(`${SELECT_JOINED} WHERE t.id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const mapped = mapTransaction(row);
    const inventoryTraceabilityStatus = this.relationshipSummary(
      mapped.product_id,
      mapped.location_id,
      mapped.batch_no,
    ).integrity;
    const { status: integrationTraceabilityStatus, externalSources } =
      this.integrationTraceability(mapped);
    return {
      ...mapped,
      navigation: sourceNavigation(
        mapped.source_type,
        mapped.source_id,
        mapped.source_ref,
      ),
      inventoryTraceabilityStatus,
      integrationTraceabilityStatus,
      externalSources,
    };
  }

  /**
   * External (ERP/integration) traceability for a transaction's source document, joined via
   * external_entity_links.wms_entity_type/wms_entity_id — never via a direct erp_* column on
   * inventory_transactions. Not applicable for WMS-internal source types (transfer, stocktake,
   * manual adjustment, correction, layout clear).
   */
  private integrationTraceability(row: InventoryAuditTransactionRow): {
    status: IntegrationTraceabilityStatus;
    externalSources: InventoryAuditExternalSourceInfo[];
  } {
    const entityType = INTEGRATABLE_SOURCE_ENTITY[row.source_type];
    if (!entityType || row.source_id == null) {
      return { status: "not_applicable", externalSources: [] };
    }
    const rows = this.db
      .prepare(
        `SELECT source_id AS integration_source_id, external_entity_type, external_entity_id,
                external_ref, external_line_id, wms_line_id, sync_status, last_synced_at
         FROM external_entity_links
         WHERE wms_entity_type = ? AND wms_entity_id = ?`,
      )
      .all(entityType, row.source_id) as Array<Record<string, unknown>>;
    if (rows.length === 0) {
      return { status: "not_applicable", externalSources: [] };
    }
    const externalSources: InventoryAuditExternalSourceInfo[] = rows.map((r) => ({
      integrationSourceId: Number(r.integration_source_id),
      externalEntityType: String(r.external_entity_type),
      externalEntityId: String(r.external_entity_id),
      externalRef: (r.external_ref as string | null) ?? null,
      externalLineId: (r.external_line_id as string | null) ?? null,
      syncStatus: String(r.sync_status),
      lastSyncedAt: String(r.last_synced_at),
    }));
    let status: IntegrationTraceabilityStatus;
    if (rows.some((r) => r.sync_status === "conflict")) {
      status = "conflict";
    } else if (rows.some((r) => r.sync_status === "failed")) {
      status = "failed";
    } else if (
      row.source_line_id != null &&
      !rows.some((r) => Number(r.wms_line_id) === row.source_line_id)
    ) {
      status = "partial";
    } else {
      status = "complete";
    }
    return { status, externalSources };
  }

  listEventsPage(
    filter: InventoryAuditFilter = {},
    page?: number,
    pageSize?: number,
  ): PageResult<InventoryAuditEventRow> {
    const p = pageNumber(page);
    const size = pageSizeNumber(pageSize);
    const built = this.buildFilter(filter);
    const eventKey = `CASE
      WHEN t.correlation_id IS NOT NULL AND t.correlation_id <> '' THEN 'c:' || t.correlation_id
      WHEN t.source_id IS NOT NULL THEN 's:' || t.source_type || ':' || t.source_id
      ELSE 't:' || t.id END`;
    const base = `FROM inventory_transactions t
      JOIN products p ON p.id=t.product_id
      JOIN locations l ON l.id=t.location_id ${built.sql}`;
    const totalRows = Number(
      (
        this.db
          .prepare(`SELECT COUNT(*) AS count FROM (SELECT ${eventKey} ${base} GROUP BY 1)`)
          .get(...built.params) as { count: number }
      ).count,
    );
    const rows = this.db
      .prepare(
        `SELECT ${eventKey} AS key,
          CASE WHEN t.correlation_id IS NOT NULL AND t.correlation_id <> '' THEN 'correlation'
               WHEN t.source_id IS NOT NULL THEN 'source' ELSE 'single' END AS grouping,
          MAX(t.correlation_id) AS correlation_id, MIN(t.source_type) AS source_type,
          MIN(t.source_id) AS source_id, MIN(t.source_ref) AS source_ref,
          COUNT(*) AS transaction_count, COUNT(DISTINCT t.product_id) AS product_count,
          SUM(t.quantity_delta) AS total_quantity_delta,
          MIN(t.created_at) AS first_created_at, MAX(t.created_at) AS last_created_at,
          MAX(t.operator_name_snapshot) AS operator_name_snapshot
         ${base} GROUP BY key ORDER BY last_created_at DESC, key DESC LIMIT ? OFFSET ?`,
      )
      .all(...built.params, size, (p - 1) * size) as InventoryAuditEventRow[];
    return {
      rows,
      page: p,
      pageSize: size,
      totalRows,
      pageCount: Math.max(1, Math.ceil(totalRows / size)),
    };
  }

  getEventDetail(key: string): InventoryAuditEventDetail | null {
    if (typeof key !== "string" || !/^[cst]:/.test(key)) {
      throw new ValidationError("invalid event key");
    }
    let where: string;
    let params: unknown[];
    if (key.startsWith("c:")) {
      where = "t.correlation_id = ?";
      params = [key.slice(2)];
    } else if (key.startsWith("s:")) {
      const match = /^s:(.*):(\d+)$/.exec(key);
      if (!match) throw new ValidationError("invalid event key");
      where = "t.source_type = ? AND t.source_id = ?";
      params = [match[1], Number(match[2])];
    } else {
      const id = Number(key.slice(2));
      validatePositiveInt("event transaction id", id);
      where = "t.id = ?";
      params = [id];
    }
    const rows = this.db
      .prepare(`${SELECT_JOINED} WHERE ${where} ORDER BY t.created_at, t.id`)
      .all(...params) as Record<string, unknown>[];
    if (!rows.length) return null;
    const transactions = rows.map(mapTransaction);
    const first = transactions[0]!;
    return {
      key,
      grouping: key[0] === "c" ? "correlation" : key[0] === "s" ? "source" : "single",
      correlation_id: first.correlation_id,
      source_type: first.source_type,
      source_id: first.source_id,
      source_ref: first.source_ref,
      transaction_count: transactions.length,
      product_count: new Set(transactions.map((row) => row.product_id)).size,
      total_quantity_delta: transactions.reduce((sum, row) => sum + row.quantity_delta, 0),
      first_created_at: transactions[0]!.created_at,
      last_created_at: transactions[transactions.length - 1]!.created_at,
      operator_name_snapshot:
        transactions.find((row) => row.operator_name_snapshot)?.operator_name_snapshot ?? null,
      transactions,
      navigation: sourceNavigation(first.source_type, first.source_id, first.source_ref),
    };
  }

  timeline(
    productId: number,
    locationId: number,
    batchNo: string | null | undefined,
    page?: number,
    pageSize?: number,
  ): InventoryAuditTimelineResult {
    validatePositiveInt("productId", productId);
    validatePositiveInt("locationId", locationId);
    const normalizedBatch = normalizeBatchNo(batchNo);
    const p = pageNumber(page);
    const size = pageSizeNumber(pageSize);
    const relationParams = [productId, locationId, normalizedBatch ?? ""];
    const totalRows = Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM inventory_transactions
             WHERE product_id=? AND location_id=? AND ifnull(batch_no, '')=?`,
          )
          .get(...relationParams) as { count: number }
      ).count,
    );
    const offset = (p - 1) * size;
    const queryOffset = Math.max(0, offset - 1);
    const queryLimit = size + (offset > 0 ? 1 : 0);
    const raw = this.db
      .prepare(
        `${SELECT_JOINED}
         WHERE t.product_id=? AND t.location_id=? AND ifnull(t.batch_no, '')=?
         ORDER BY t.created_at ASC, t.id ASC LIMIT ? OFFSET ?`,
      )
      .all(...relationParams, queryLimit, queryOffset) as Record<string, unknown>[];
    const mapped = raw.map(mapTransaction);
    const unknownOrigin =
      totalRows > 0 &&
      Number(
        (
          this.db
            .prepare(
              `SELECT quantity_before AS value FROM inventory_transactions
               WHERE product_id=? AND location_id=? AND ifnull(batch_no, '')=?
               ORDER BY created_at ASC, id ASC LIMIT 1`,
            )
            .get(...relationParams) as { value: number | null }
        ).value,
      ) !== 0;
    let gapCount = 0;
    const withContinuity = mapped.map((row, index) => {
      const previous = mapped[index - 1];
      const arithmeticBroken =
        row.quantity_before != null &&
        row.quantity_before + row.quantity_delta !== row.quantity_after;
      const gap =
        arithmeticBroken ||
        (previous != null &&
          row.quantity_before != null &&
          previous.quantity_after !== row.quantity_before);
      if (gap) gapCount += 1;
      return {
        ...row,
        continuity:
          gap ? ("gap" as const) : index === 0 && offset === 0 && unknownOrigin
            ? ("unknown_origin" as const)
            : ("ok" as const),
      };
    });
    const rows = offset > 0 ? withContinuity.slice(1) : withContinuity;
    const partial = rows.some(
      (row) => row.quantity_before == null || row.revision_after == null,
    );
    const integrity: InventoryAuditIntegrity =
      gapCount > 0 ? "broken" : unknownOrigin ? "unknown_origin" : partial ? "partial" : "complete";
    return {
      rows,
      page: p,
      pageSize: size,
      totalRows,
      pageCount: Math.max(1, Math.ceil(totalRows / size)),
      integrity,
      gapCount,
      unknownOrigin,
    };
  }

  relationshipSummary(
    productId: number,
    locationId: number,
    batchNo?: string | null,
  ): InventoryAuditRelationshipSummary {
    const timeline = this.timeline(productId, locationId, batchNo, 1, MAX_PAGE_SIZE);
    let allRows = timeline.rows;
    for (let page = 2; page <= timeline.pageCount; page += 1) {
      allRows = allRows.concat(
        this.timeline(productId, locationId, batchNo, page, MAX_PAGE_SIZE).rows,
      );
    }
    const gapCount = allRows.filter((row) => row.continuity === "gap").length;
    const partial = allRows.some(
      (row) => row.quantity_before == null || row.revision_after == null,
    );
    const integrity: InventoryAuditIntegrity =
      gapCount > 0
        ? "broken"
        : timeline.unknownOrigin
          ? "unknown_origin"
          : partial
            ? "partial"
            : "complete";
    return {
      integrity,
      transactionCount: timeline.totalRows,
      firstQuantity: allRows[0]?.quantity_before ?? null,
      currentQuantity: allRows[allRows.length - 1]?.quantity_after ?? null,
      gapCount,
      unknownOrigin: timeline.unknownOrigin,
    };
  }

  *exportTransactionsCsv(filter: InventoryAuditFilter = {}): Iterable<string> {
    yield "\uFEFF";
    yield inventoryAuditCsvLine([
      "Transaction No", "Created At", "Type", "Product", "Product Name",
      "Warehouse", "Location", "Batch", "Before", "Delta", "After", "Source Type",
      "Source Ref", "Operator", "Device", "Reason", "Remark",
    ]);
    const built = this.buildFilter(filter);
    const statement = this.db.prepare(
      `${SELECT_JOINED} ${built.sql} ORDER BY t.created_at ASC, t.id ASC`,
    );
    for (const raw of statement.iterate(...built.params) as Iterable<Record<string, unknown>>) {
      const row = mapTransaction(raw);
      yield inventoryAuditCsvLine([
        row.transaction_no, row.created_at, row.transaction_type,
        row.product_reference, row.product_name, row.warehouse_code,
        row.location_code, row.batch_no, row.quantity_before, row.quantity_delta,
        row.quantity_after, row.source_type, row.source_ref,
        row.operator_name_snapshot, row.device_ref, row.reason, row.remark,
      ]);
    }
  }

  private buildFilter(filter: InventoryAuditFilter): {
    sql: string;
    params: unknown[];
  } {
    if (!filter || typeof filter !== "object" || Array.isArray(filter)) {
      throw new ValidationError("inventory audit filter must be an object");
    }
    const clauses: string[] = [];
    const params: unknown[] = [];
    const dateFrom = text(filter.dateFrom);
    const dateTo = text(filter.dateTo);
    if (!filter.allTime) {
      clauses.push("t.created_at >= ?");
      params.push(
        dateFrom ?? (dateTo ? "0000-01-01T00:00:00.000Z" : dateThirtyDaysAgo()),
      );
    } else if (dateFrom) {
      clauses.push("t.created_at >= ?");
      params.push(dateFrom);
    }
    if (dateTo) {
      clauses.push("t.created_at <= ?");
      params.push(/^\d{4}-\d{2}-\d{2}$/.test(dateTo) ? `${dateTo}T23:59:59.999Z` : dateTo);
    }
    const idFilters: Array<[keyof InventoryAuditFilter, string]> = [
      ["warehouseId", "COALESCE(t.warehouse_id, l.warehouse_id)"],
      ["productId", "t.product_id"],
      ["locationId", "t.location_id"],
    ];
    for (const [key, column] of idFilters) {
      const value = filter[key];
      if (value != null) {
        params.push(validatePositiveInt(String(key), value as number));
        clauses.push(`${column} = ?`);
      }
    }
    if (Object.prototype.hasOwnProperty.call(filter, "batchNo")) {
      clauses.push("ifnull(t.batch_no, '') = ?");
      params.push(normalizeBatchNo(filter.batchNo) ?? "");
    }
    const exactFilters: Array<[keyof InventoryAuditFilter, string]> = [
      ["transactionType", "t.transaction_type"],
      ["sourceType", "t.source_type"],
      ["operatorId", "t.operator_id"],
      ["deviceRef", "t.device_ref"],
      ["correlationId", "t.correlation_id"],
      ["transactionNo", "t.transaction_no"],
    ];
    for (const [key, column] of exactFilters) {
      const value = text(filter[key] as string | null | undefined);
      if (value) {
        clauses.push(`${column} = ?`);
        params.push(value);
      }
    }
    const productReference = text(filter.productReference);
    if (productReference) {
      const product = this.db
        .prepare(
          `SELECT id FROM products WHERE reference = ? COLLATE NOCASE LIMIT 1`,
        )
        .get(productReference) as { id: number } | undefined;
      if (!product) {
        clauses.push("1 = 0");
      } else {
        clauses.push("t.product_id = ?");
        params.push(product.id);
      }
    }
    const barcode = text(filter.barcode);
    if (barcode) {
      const product = this.db
        .prepare(`SELECT id FROM products WHERE barcode = ? LIMIT 1`)
        .get(barcode) as { id: number } | undefined;
      if (!product) {
        clauses.push("1 = 0");
      } else {
        clauses.push("t.product_id = ?");
        params.push(product.id);
      }
    }
    const productName = text(filter.productName);
    if (productName) {
      clauses.push("p.name LIKE ? ESCAPE '\\'");
      params.push(`%${productName.replace(/[\\%_]/g, "\\$&")}%`);
    }
    if (filter.deltaSign === "increase") {
      clauses.push("t.quantity_delta > 0");
    } else if (filter.deltaSign === "decrease") {
      clauses.push("t.quantity_delta < 0");
    }
    const sourceRef = text(filter.sourceRef);
    if (sourceRef) {
      clauses.push("t.source_ref LIKE ? ESCAPE '\\'");
      params.push(`%${sourceRef.replace(/[\\%_]/g, "\\$&")}%`);
    }
    const query = text(filter.query);
    if (query) {
      const like = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
      clauses.push(`(t.transaction_no LIKE ? ESCAPE '\\' OR t.source_ref LIKE ? ESCAPE '\\'
        OR p.reference LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\'
        OR ifnull(p.barcode,'') LIKE ? ESCAPE '\\'
        OR l.location_code LIKE ? ESCAPE '\\'
        OR ifnull(t.correlation_id,'') LIKE ? ESCAPE '\\')`);
      params.push(like, like, like, like, like, like, like);
    }
    if (clauses.length === 0) {
      return { sql: "", params };
    }
    return { sql: `WHERE ${clauses.join(" AND ")}`, params };
  }
}
