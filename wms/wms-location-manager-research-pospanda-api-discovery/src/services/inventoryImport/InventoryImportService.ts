import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { buildLocationCode } from "../../db/locationCode.js";
import {
  normalizeAisle,
  normalizeBatchNo,
  normalizeProductReference,
  normalizeWarehouseCode,
  ValidationError,
} from "../../db/validation.js";
import { InventoryService } from "../inventory/InventoryService.js";
import {
  INVENTORY_IMPORT_PAGE_SIZE,
  INVENTORY_IMPORT_SAMPLE_ROWS,
} from "./inventoryImportConstants.js";
import {
  assertMappingNoDuplicateColumns,
  assertRequiredMapping,
} from "./inventoryImportMapping.js";
import { parseInventoryFilePath } from "./inventoryImportParser.js";
import {
  getInventoryImportSession,
  putInventoryImportSession,
  updateInventoryImportSession,
} from "./inventoryImportSession.js";
import type {
  InventoryFieldMapping,
  InventoryImportCommitResult,
  InventoryImportIssue,
  InventoryImportMode,
  InventoryImportParseResult,
  InventoryImportPreviewPage,
  InventoryImportPreviewResult,
  InventoryImportPreviewRow,
  InventoryImportRowFilter,
  InventoryImportRowStatus,
  InventoryImportSummary,
  ParsedInventoryFile,
} from "./inventoryImportTypes.js";
import {
  inventoryFileKey,
  inventoryStockKey,
  parseInventoryQuantity,
  safeAddQuantity,
} from "./inventoryImportValidation.js";

interface ProductRow {
  id: number;
  reference: string;
}

interface WarehouseRow {
  id: number;
  code: string;
}

interface LocationRow {
  id: number;
  warehouse_id: number;
  location_code: string;
  status: string;
}

interface StockRow {
  id: number;
  product_id: number;
  location_id: number;
  quantity: number;
  batch_no: string | null;
}

interface LookupMaps {
  productsByRef: Map<string, ProductRow>;
  warehousesByCode: Map<string, WarehouseRow>;
  locationsByWhCode: Map<string, LocationRow>;
  locationsByCode: Map<string, LocationRow[]>;
  stockByKey: Map<string, StockRow>;
  productLocationCount: number;
}

function loadLookupMaps(db: SqliteDatabase): LookupMaps {
  const productsByRef = new Map<string, ProductRow>();
  for (const row of db
    .prepare("SELECT id, reference FROM products")
    .all() as ProductRow[]) {
    productsByRef.set(row.reference, row);
  }

  const warehousesByCode = new Map<string, WarehouseRow>();
  for (const row of db
    .prepare("SELECT id, code FROM warehouses")
    .all() as WarehouseRow[]) {
    warehousesByCode.set(row.code, row);
  }

  const locationsByWhCode = new Map<string, LocationRow>();
  const locationsByCode = new Map<string, LocationRow[]>();
  for (const row of db
    .prepare(
      "SELECT id, warehouse_id, location_code, status FROM locations",
    )
    .all() as LocationRow[]) {
    locationsByWhCode.set(`${row.warehouse_id}\u0000${row.location_code}`, row);
    const list = locationsByCode.get(row.location_code) ?? [];
    list.push(row);
    locationsByCode.set(row.location_code, list);
  }

  const stockByKey = new Map<string, StockRow>();
  for (const row of db
    .prepare(
      `SELECT id, product_id, location_id, quantity, batch_no
       FROM product_locations`,
    )
    .all() as StockRow[]) {
    stockByKey.set(
      inventoryStockKey(row.product_id, row.location_id, row.batch_no),
      row,
    );
  }

  const countRow = db
    .prepare("SELECT COUNT(*) AS c FROM product_locations")
    .get() as { c: number };

  return {
    productsByRef,
    warehousesByCode,
    locationsByWhCode,
    locationsByCode,
    stockByKey,
    productLocationCount: Number(countRow.c),
  };
}

function cell(
  cells: Record<string, string>,
  column: string | null,
): string {
  if (!column) return "";
  return cells[column] ?? "";
}

function parseCoordPart(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

function buildPreviewRows(
  parsed: ParsedInventoryFile,
  mapping: InventoryFieldMapping,
  mode: InventoryImportMode,
  maps: LookupMaps,
  selectedWarehouseCode: string,
): InventoryImportPreviewRow[] {
  assertRequiredMapping(mapping);
  assertMappingNoDuplicateColumns(mapping);

  let warehouseCode = "";
  try {
    warehouseCode = normalizeWarehouseCode(selectedWarehouseCode);
  } catch {
    warehouseCode = "";
  }

  const fileSeen = new Map<string, number>();
  const rows: InventoryImportPreviewRow[] = [];

  for (const raw of parsed.rows) {
    const errors: InventoryImportIssue[] = [];
    const warnings: InventoryImportIssue[] = [];

    let reference = "";
    let locationCode = "";
    let batchNo: string | null = null;
    let quantity = 0;

    if (warehouseCode === "") {
      errors.push({ code: "MISSING_WAREHOUSE" });
    }

    const refRaw = cell(raw.cells, mapping.reference);
    if (refRaw.trim() === "") {
      errors.push({ code: "MISSING_REFERENCE" });
    } else {
      try {
        reference = normalizeProductReference(refRaw);
      } catch {
        errors.push({ code: "MISSING_REFERENCE" });
      }
    }

    const aisleRaw = cell(raw.cells, mapping.aisle);
    const zoneRaw = cell(raw.cells, mapping.zone);
    const levelRaw = cell(raw.cells, mapping.level);
    const positionRaw = cell(raw.cells, mapping.position);
    const zone = parseCoordPart(zoneRaw);
    const level = parseCoordPart(levelRaw);
    const position = parseCoordPart(positionRaw);
    try {
      if (
        aisleRaw.trim() === "" ||
        zone === null ||
        level === null ||
        position === null
      ) {
        errors.push({ code: "MISSING_LOCATION" });
      } else {
        const aisle = normalizeAisle(aisleRaw);
        locationCode = buildLocationCode(aisle, zone, level, position);
      }
    } catch {
      errors.push({ code: "MISSING_LOCATION" });
    }

    batchNo = normalizeBatchNo(
      mapping.batchNo ? cell(raw.cells, mapping.batchNo) : null,
    );

    const qtyParsed = parseInventoryQuantity(
      cell(raw.cells, mapping.quantity),
    );
    if (!qtyParsed.ok) {
      errors.push({ code: "INVALID_QUANTITY" });
    } else {
      quantity = qtyParsed.value;
    }

    let productId: number | undefined;
    let locationId: number | undefined;
    let existingProductLocationId: number | undefined;
    let expectedCurrentQuantity: number | undefined;
    let status: InventoryImportRowStatus = "create";

    if (errors.length === 0) {
      const product = maps.productsByRef.get(reference);
      if (!product) {
        errors.push({ code: "UNKNOWN_PRODUCT" });
      } else {
        productId = product.id;
      }

      const warehouse = maps.warehousesByCode.get(warehouseCode);
      if (!warehouse) {
        errors.push({ code: "UNKNOWN_WAREHOUSE" });
      } else if (productId !== undefined) {
        const loc = maps.locationsByWhCode.get(
          `${warehouse.id}\u0000${locationCode}`,
        );
        if (!loc) {
          const others = maps.locationsByCode.get(locationCode) ?? [];
          if (others.some((l) => l.warehouse_id !== warehouse.id)) {
            errors.push({
              code: "LOCATION_WAREHOUSE_MISMATCH",
              detail: locationCode,
            });
          } else {
            errors.push({ code: "UNKNOWN_LOCATION" });
          }
        } else if (loc.status !== "active") {
          errors.push({
            code: "LOCATION_NOT_ACTIVE",
            detail: `${loc.status}|${locationCode}`,
          });
        } else {
          locationId = loc.id;
        }
      }
    }

    if (errors.length === 0 && productId !== undefined && locationId !== undefined) {
      const key = inventoryFileKey(
        reference,
        warehouseCode,
        locationCode,
        batchNo,
      );
      const prevRow = fileSeen.get(key);
      if (prevRow !== undefined) {
        errors.push({
          code: "DUPLICATE_FILE_ROW",
          detail: String(prevRow),
        });
      } else {
        fileSeen.set(key, raw.rowNumber);
      }
    }

    if (errors.length === 0 && productId !== undefined && locationId !== undefined) {
      const stock = maps.stockByKey.get(
        inventoryStockKey(productId, locationId, batchNo),
      );

      if (mode === "first_init") {
        if (maps.productLocationCount > 0) {
          errors.push({ code: "FIRST_INIT_NOT_EMPTY" });
        } else if (stock) {
          errors.push({ code: "EXISTING_INVENTORY_NOT_ALLOWED" });
        } else {
          status = "create";
          expectedCurrentQuantity = 0;
        }
      } else if (!stock) {
        status = "create";
        expectedCurrentQuantity = 0;
      } else if (mode === "increment") {
        const next = safeAddQuantity(stock.quantity, quantity);
        if (next === null) {
          errors.push({ code: "QUANTITY_OVERFLOW" });
        } else {
          status = "increment";
          existingProductLocationId = stock.id;
          expectedCurrentQuantity = stock.quantity;
        }
      } else {
        existingProductLocationId = stock.id;
        expectedCurrentQuantity = stock.quantity;
        if (stock.quantity === quantity) {
          status = "unchanged";
        } else {
          status = "replace";
        }
      }
    }

    if (errors.length > 0) {
      status = "error";
    }

    rows.push({
      rowNumber: raw.rowNumber,
      reference,
      warehouseCode,
      locationCode,
      batchNo,
      quantity,
      status,
      errors,
      warnings,
      ...(productId !== undefined ? { productId } : {}),
      ...(locationId !== undefined ? { locationId } : {}),
      ...(existingProductLocationId !== undefined
        ? { existingProductLocationId }
        : {}),
      ...(expectedCurrentQuantity !== undefined
        ? { expectedCurrentQuantity }
        : {}),
    });
  }

  return rows;
}

function summarize(
  rows: InventoryImportPreviewRow[],
): InventoryImportSummary {
  const productIds = new Set<number>();
  const locationIds = new Set<number>();
  let create = 0;
  let increment = 0;
  let replace = 0;
  let unchanged = 0;
  let error = 0;
  let warning = 0;
  let quantityDelta = 0;

  for (const row of rows) {
    if (row.warnings.length > 0) warning += 1;
    switch (row.status) {
      case "create":
        create += 1;
        quantityDelta += row.quantity;
        if (row.productId !== undefined) productIds.add(row.productId);
        if (row.locationId !== undefined) locationIds.add(row.locationId);
        break;
      case "increment":
        increment += 1;
        quantityDelta += row.quantity;
        if (row.productId !== undefined) productIds.add(row.productId);
        if (row.locationId !== undefined) locationIds.add(row.locationId);
        break;
      case "replace": {
        replace += 1;
        const current = row.expectedCurrentQuantity ?? 0;
        quantityDelta += row.quantity - current;
        if (row.productId !== undefined) productIds.add(row.productId);
        if (row.locationId !== undefined) locationIds.add(row.locationId);
        break;
      }
      case "unchanged":
        unchanged += 1;
        if (row.productId !== undefined) productIds.add(row.productId);
        if (row.locationId !== undefined) locationIds.add(row.locationId);
        break;
      case "error":
        error += 1;
        break;
      case "warning":
        warning += 1;
        break;
      default:
        break;
    }
  }

  return {
    total: rows.length,
    create,
    increment,
    replace,
    unchanged,
    error,
    warning,
    affectedProducts: productIds.size,
    affectedLocations: locationIds.size,
    quantityDelta,
  };
}

function mappingEquals(
  a: InventoryFieldMapping,
  b: InventoryFieldMapping,
): boolean {
  return (
    a.reference === b.reference &&
    a.aisle === b.aisle &&
    a.zone === b.zone &&
    a.level === b.level &&
    a.position === b.position &&
    a.batchNo === b.batchNo &&
    a.quantity === b.quantity
  );
}

function filterPreviewRows(
  rows: InventoryImportPreviewRow[],
  statusFilter: InventoryImportRowFilter,
): InventoryImportPreviewRow[] {
  if (statusFilter === "all") return rows;
  if (statusFilter === "warning") {
    return rows.filter(
      (r) => r.status === "warning" || r.warnings.length > 0,
    );
  }
  return rows.filter((r) => r.status === statusFilter);
}

function paginatePreview(
  full: InventoryImportPreviewResult,
  page: number,
  pageSize: number,
  statusFilter: InventoryImportRowFilter,
): InventoryImportPreviewPage {
  const safePageSize = Math.min(Math.max(1, pageSize), 500);
  const filtered = filterPreviewRows(full.rows, statusFilter);
  const filteredTotal = filtered.length;
  const pageCount = Math.max(1, Math.ceil(filteredTotal / safePageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const start = (safePage - 1) * safePageSize;
  return {
    importId: full.importId,
    mode: full.mode,
    mapping: full.mapping,
    warehouseCode: full.warehouseCode,
    fileName: full.fileName,
    summary: full.summary,
    canCommit: full.canCommit,
    page: safePage,
    pageSize: safePageSize,
    totalRows: full.rows.length,
    filteredTotal,
    pageCount,
    statusFilter,
    rows: filtered.slice(start, start + safePageSize),
    firstInitBlocked: full.rows.some((r) =>
      r.errors.some((e) => e.code === "FIRST_INIT_NOT_EMPTY"),
    ),
  };
}

export class InventoryImportService {
  constructor(private readonly db: SqliteDatabase) {}

  async parseFilePath(filePath: string): Promise<InventoryImportParseResult> {
    const parsed = await parseInventoryFilePath(filePath);
    const importId = randomUUID();
    putInventoryImportSession(importId, parsed);
    return {
      importId,
      fileName: parsed.fileName,
      format: parsed.format,
      headers: parsed.headers,
      rowCount: parsed.rows.length,
      suggestedMapping: parsed.suggestedMapping,
      sampleRows: parsed.rows.slice(0, INVENTORY_IMPORT_SAMPLE_ROWS),
    };
  }

  preview(
    importId: string,
    mapping: InventoryFieldMapping,
    mode: InventoryImportMode,
    warehouseCodeRaw: string,
    page = 1,
    pageSize = INVENTORY_IMPORT_PAGE_SIZE,
    statusFilter: InventoryImportRowFilter = "all",
  ): InventoryImportPreviewPage {
    const session = getInventoryImportSession(importId);
    if (!session) throw new ValidationError("NO_SESSION");
    if (session.status === "committed") {
      throw new ValidationError("SESSION_ALREADY_COMMITTED");
    }
    if (session.status === "cancelled") {
      throw new ValidationError("SESSION_CANCELLED");
    }

    assertRequiredMapping(mapping);
    assertMappingNoDuplicateColumns(mapping);

    let warehouseCode = "";
    try {
      warehouseCode = normalizeWarehouseCode(warehouseCodeRaw);
    } catch {
      throw new ValidationError("MISSING_WAREHOUSE");
    }

    const canReuse =
      session.preview !== null &&
      session.mapping !== null &&
      session.mode === mode &&
      session.warehouseCode === warehouseCode &&
      mappingEquals(session.mapping, mapping) &&
      session.status === "previewed";

    let full: InventoryImportPreviewResult;
    if (canReuse && session.preview) {
      full = session.preview;
    } else {
      const maps = loadLookupMaps(this.db);
      const rows = buildPreviewRows(
        session.parsed,
        mapping,
        mode,
        maps,
        warehouseCode,
      );
      const summary = summarize(rows);
      const canCommit =
        summary.error === 0 &&
        (summary.create > 0 ||
          summary.increment > 0 ||
          summary.replace > 0 ||
          summary.unchanged > 0) &&
        !(
          mode === "first_init" &&
          rows.some((r) =>
            r.errors.some((e) => e.code === "FIRST_INIT_NOT_EMPTY"),
          )
        );

      const actionable =
        summary.create + summary.increment + summary.replace > 0;
      const finalCanCommit = canCommit && actionable && summary.error === 0;

      full = {
        importId,
        mode,
        mapping,
        warehouseCode,
        fileName: session.parsed.fileName,
        summary,
        rows,
        canCommit: finalCanCommit,
      };

      updateInventoryImportSession(importId, {
        mapping,
        mode,
        warehouseCode,
        preview: full,
        status: "previewed",
      });
    }

    return paginatePreview(full, page, pageSize, statusFilter);
  }

  /**
   * Single transaction commit. Uses Main-session preview (never trusts renderer).
   * Replace uses optimistic concurrency on preview expectedCurrentQuantity.
   * Increment atom-adds against latest quantity. Any failure rolls back entirely.
   */
  commit(importId: string): InventoryImportCommitResult {
    const started = Date.now();
    const session = getInventoryImportSession(importId);
    if (!session) throw new ValidationError("NO_SESSION");
    if (session.status === "committed") {
      throw new ValidationError("SESSION_ALREADY_COMMITTED");
    }
    if (session.status === "cancelled") {
      throw new ValidationError("SESSION_CANCELLED");
    }
    if (!session.preview || !session.mapping || !session.mode) {
      throw new ValidationError("NO_SESSION");
    }

    const preview = session.preview;
    if (preview.summary.error > 0 || !preview.canCommit) {
      throw new ValidationError("NOTHING_TO_IMPORT");
    }

    const actionable = preview.rows.filter(
      (r) =>
        r.status === "create" ||
        r.status === "increment" ||
        r.status === "replace",
    );
    if (actionable.length === 0) {
      throw new ValidationError("NOTHING_TO_IMPORT");
    }

    if (session.mode === "first_init") {
      const countRow = this.db
        .prepare("SELECT COUNT(*) AS c FROM product_locations")
        .get() as { c: number };
      if (Number(countRow.c) > 0) {
        throw new ValidationError("FIRST_INIT_NOT_EMPTY");
      }
    }

    const inventory = new InventoryService(this.db);
    const findStockStmt = this.db.prepare(
      `SELECT id, quantity FROM product_locations
       WHERE product_id = ?
         AND location_id = ?
         AND ifnull(batch_no, '') = ifnull(?, '')`,
    );
    const findProductStmt = this.db.prepare(
      "SELECT id FROM products WHERE id = ?",
    );
    const findLocationStmt = this.db.prepare(
      `SELECT id, warehouse_id, location_code, status FROM locations WHERE id = ?`,
    );
    const findWarehouseByCodeStmt = this.db.prepare(
      "SELECT id, code FROM warehouses WHERE code = ?",
    );

    let created = 0;
    let incremented = 0;
    let replaced = 0;
    let quantityDelta = 0;

    const mode = session.mode;
    const correlationId = InventoryService.newCorrelationId();
    const importRef = `IMPORT-${importId.slice(0, 8)}`;

    const run = this.db.transaction(() => {
      let lineNo = 0;
      for (const row of actionable) {
        lineNo += 1;
        if (
          row.productId === undefined ||
          row.locationId === undefined ||
          row.expectedCurrentQuantity === undefined
        ) {
          throw new ValidationError("NOTHING_TO_IMPORT");
        }

        const product = findProductStmt.get(row.productId) as
          | { id: number }
          | undefined;
        if (!product) throw new ValidationError("UNKNOWN_PRODUCT");

        const location = findLocationStmt.get(row.locationId) as
          | LocationRow
          | undefined;
        if (!location) throw new ValidationError("UNKNOWN_LOCATION");
        if (location.status !== "active") {
          throw new ValidationError("LOCATION_NOT_ACTIVE");
        }
        if (location.location_code !== row.locationCode) {
          throw new ValidationError("UNKNOWN_LOCATION");
        }

        const warehouse = findWarehouseByCodeStmt.get(row.warehouseCode) as
          | { id: number; code: string }
          | undefined;
        if (!warehouse) throw new ValidationError("UNKNOWN_WAREHOUSE");
        if (warehouse.id !== location.warehouse_id) {
          throw new ValidationError("LOCATION_WAREHOUSE_MISMATCH");
        }

        const auditBase = {
          transactionType: "initial_import" as const,
          sourceType: "initial_inventory_import" as const,
          sourceRef: importRef,
          sourceId: null as number | null,
          sourceLineId: lineNo,
          correlationId,
          operatorId: null as string | null,
          operatorNameSnapshot: null as string | null,
          deviceRef: "Import",
          reason: `mode=${mode}`,
          remark: `importId=${importId};mode=${mode};status=${row.status}`,
        };

        if (row.status === "create") {
          const existing = findStockStmt.get(
            row.productId,
            row.locationId,
            row.batchNo,
          ) as { id: number; quantity: number } | undefined;
          if (existing) {
            if (mode === "first_init") {
              throw new ValidationError("EXISTING_INVENTORY_NOT_ALLOWED");
            }
            throw new ValidationError("CONCURRENT_QUANTITY_CHANGED");
          }
          if (row.quantity <= 0) {
            throw new ValidationError("INVALID_QUANTITY");
          }
          inventory.increaseInventory({
            productId: row.productId,
            locationId: row.locationId,
            batchNo: row.batchNo,
            quantity: row.quantity,
            audit: auditBase,
          });
          created += 1;
          quantityDelta += row.quantity;
          continue;
        }

        if (row.status === "increment") {
          const current = findStockStmt.get(
            row.productId,
            row.locationId,
            row.batchNo,
          ) as { id: number; quantity: number } | undefined;
          if (!current) {
            throw new ValidationError("CONCURRENT_QUANTITY_CHANGED");
          }
          const next = safeAddQuantity(current.quantity, row.quantity);
          if (next === null) {
            throw new ValidationError("QUANTITY_OVERFLOW");
          }
          if (row.quantity <= 0) {
            throw new ValidationError("INVALID_QUANTITY");
          }
          inventory.increaseInventory({
            productId: row.productId,
            locationId: row.locationId,
            batchNo: row.batchNo,
            quantity: row.quantity,
            audit: auditBase,
          });
          incremented += 1;
          quantityDelta += row.quantity;
          continue;
        }

        if (row.status === "replace") {
          const expected = row.expectedCurrentQuantity;
          if (row.quantity === expected) {
            continue;
          }
          try {
            inventory.adjustInventoryToQuantity({
              productId: row.productId,
              locationId: row.locationId,
              batchNo: row.batchNo,
              expectedCurrentQuantity: expected,
              targetQuantity: row.quantity,
              audit: auditBase,
            });
          } catch (error) {
            if (
              error instanceof ValidationError &&
              error.message === "STOCK_CHANGED"
            ) {
              throw new ValidationError("CONCURRENT_QUANTITY_CHANGED");
            }
            throw error;
          }
          replaced += 1;
          quantityDelta += row.quantity - expected;
        }
      }
    });

    run();

    updateInventoryImportSession(importId, { status: "committed" });

    const durationMs = Date.now() - started;
    console.info(
      `[wms:inventory-import] importId=${importId} format=${session.parsed.format} rows=${preview.summary.total} mode=${mode} created=${created} updated=${incremented + replaced} status=ok durationMs=${durationMs}`,
    );

    return {
      created,
      incremented,
      replaced,
      unchanged: preview.summary.unchanged,
      failed: 0,
      durationMs,
      quantityDelta,
      errorRows: [],
    };
  }

  cancel(importId: string): void {
    const session = getInventoryImportSession(importId);
    if (!session) return;
    updateInventoryImportSession(importId, { status: "cancelled" });
  }
}

export function assertInventoryMode(value: unknown): InventoryImportMode {
  if (value === "first_init" || value === "increment" || value === "replace") {
    return value;
  }
  throw new ValidationError("import mode is invalid");
}

export function assertInventoryMapping(
  value: unknown,
): InventoryFieldMapping {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("mapping must be an object");
  }
  const obj = value as Record<string, unknown>;
  return {
    reference: typeof obj.reference === "string" ? obj.reference : null,
    aisle: typeof obj.aisle === "string" ? obj.aisle : null,
    zone: typeof obj.zone === "string" ? obj.zone : null,
    level: typeof obj.level === "string" ? obj.level : null,
    position: typeof obj.position === "string" ? obj.position : null,
    batchNo: typeof obj.batchNo === "string" ? obj.batchNo : null,
    quantity: typeof obj.quantity === "string" ? obj.quantity : null,
  };
}
