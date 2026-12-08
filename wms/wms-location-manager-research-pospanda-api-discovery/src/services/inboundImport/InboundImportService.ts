import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import { ProductRepository } from "../../db/repositories/ProductRepository.js";
import { parseProductCsv } from "../productImport/parseCsv.js";
import { InboundService } from "../inbound/InboundService.js";
import { STAGING_ROLES } from "../putaway/putawayTypes.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";

export const INBOUND_IMPORT_MAX_ROWS = 5000;

const HEADER_ALIASES: Record<string, string[]> = {
  reference: ["reference", "sku", "codice", "货号", "产品编码", "编码"],
  barcode: ["barcode", "ean", "条码"],
  location_code: ["location_code", "location", "locationcode", "库位", "货位"],
  qty: ["qty", "quantity", "received_qty", "数量"],
  batch_no: ["batch_no", "batch", "批次"],
  remark: ["remark", "note", "备注"],
};

export type InboundImportRowStatus = "ok" | "error";

export interface InboundImportPreviewRow {
  rowNumber: number;
  reference: string;
  barcode: string;
  locationCode: string;
  qty: number;
  batchNo: string | null;
  remark: string | null;
  productId: number | null;
  locationId: number | null;
  createProduct: boolean;
  status: InboundImportRowStatus;
  errors: string[];
  warnings: string[];
}

export interface InboundImportPreview {
  importId: string;
  fileName: string;
  orderId: number;
  warehouseId: number;
  totalRows: number;
  okCount: number;
  errorCount: number;
  canCommit: boolean;
  rows: InboundImportPreviewRow[];
}

export interface InboundImportCommitResult {
  importId: string;
  orderId: number;
  linesApplied: number;
  quantityApplied: number;
}

interface SessionRow {
  rowNumber: number;
  cells: Record<string, string>;
}

interface Session {
  importId: string;
  fileName: string;
  rows: SessionRow[];
  createdAt: number;
}

const sessions = new Map<string, Session>();

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function normalizeImportToken(raw: string): string {
  let value = raw.trim();
  if (/^\d+\.0+$/.test(value)) value = value.replace(/\.0+$/, "");
  return value;
}

function mapHeaders(headers: string[]): Record<string, number> {
  const index: Record<string, number> = {};
  const normalized = headers.map(normalizeHeader);
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const aliasNorm = aliases.map(normalizeHeader);
    const idx = normalized.findIndex((h) => aliasNorm.includes(h));
    if (idx >= 0) index[field] = idx;
  }
  return index;
}

export function buildInboundImportTemplateCsv(): string {
  return (
    "\uFEFFreference,barcode,location_code,qty,batch_no,remark\r\n" +
    "901094,,,10,,\r\n"
  );
}

export function deleteInboundImportSession(importId: string): void {
  sessions.delete(importId);
}

export function getInboundImportSession(importId: string): Session | undefined {
  return sessions.get(importId);
}

export class InboundImportService {
  constructor(private readonly db: SqliteDatabase) {}

  parseFile(filePath: string): { importId: string; fileName: string; rowCount: number } {
    const buffer = fs.readFileSync(filePath);
    const parsed = parseProductCsv(buffer.toString("utf8"));
    if (parsed.headers.length === 0) {
      throw new ValidationError("EMPTY_CSV");
    }
    const headerMap = mapHeaders(parsed.headers);
    if (headerMap.qty === undefined) {
      throw new ValidationError("MISSING_REQUIRED_COLUMNS");
    }
    if (headerMap.reference === undefined && headerMap.barcode === undefined) {
      throw new ValidationError("MISSING_PRODUCT_COLUMNS");
    }
    if (parsed.rows.length === 0) {
      throw new ValidationError("EMPTY_CSV");
    }
    if (parsed.rows.length > INBOUND_IMPORT_MAX_ROWS) {
      throw new ValidationError("TOO_MANY_ROWS");
    }

    const importId = randomUUID();
    const fileName = filePath.split(/[/\\]/).pop() ?? "import.csv";
    const fieldAt = (record: Record<string, string>, field: string): string => {
      const idx = headerMap[field];
      if (idx === undefined) return "";
      const headerName = parsed.headers[idx];
      if (!headerName) return "";
      return (record[headerName] ?? "").trim();
    };

    const rows: SessionRow[] = parsed.rows.map((r) => ({
      rowNumber: r.rowNumber,
      cells: {
        reference: fieldAt(r.cells, "reference"),
        barcode: fieldAt(r.cells, "barcode"),
        location_code: fieldAt(r.cells, "location_code"),
        qty: fieldAt(r.cells, "qty"),
        batch_no: fieldAt(r.cells, "batch_no"),
        remark: fieldAt(r.cells, "remark"),
      },
    }));
    sessions.set(importId, {
      importId,
      fileName,
      rows,
      createdAt: Date.now(),
    });
    return { importId, fileName, rowCount: rows.length };
  }

  preview(input: {
    importId: string;
    orderId: number;
    warehouseId: number;
  }): InboundImportPreview {
    const session = sessions.get(input.importId);
    if (!session) throw new ValidationError("NO_SESSION");

    this.requireEditableOrder(input.orderId);
    this.requireWarehouse(input.warehouseId);

    const rows = session.rows.map((raw) =>
      this.validateRow(raw, input.warehouseId),
    );

    // Merge duplicate ok rows in preview display (sum qty) for clarity
    const merged = this.mergeOkRows(rows);
    const okCount = merged.filter((r) => r.status === "ok").length;
    const errorCount = merged.filter((r) => r.status === "error").length;

    return {
      importId: session.importId,
      fileName: session.fileName,
      orderId: input.orderId,
      warehouseId: input.warehouseId,
      totalRows: merged.length,
      okCount,
      errorCount,
      canCommit: errorCount === 0 && okCount > 0,
      rows: merged,
    };
  }

  commit(input: {
    importId: string;
    orderId: number;
    warehouseId: number;
  }): InboundImportCommitResult {
    const preview = this.preview(input);
    if (!preview.canCommit) {
      throw new ValidationError("PREVIEW_HAS_ERRORS");
    }

    const inbound = new InboundService(this.db);
    const products = new ProductRepository(this.db);
    let linesApplied = 0;
    let quantityApplied = 0;

    const run = this.db.transaction(() => {
      const createdRefs = new Map<string, number>();
      for (const row of preview.rows) {
        if (row.status !== "ok" || row.locationId == null) continue;
        let productId = row.productId;
        if (productId == null && row.createProduct) {
          const key = `${row.reference}|${row.barcode}`;
          const cached = createdRefs.get(key);
          if (cached != null) {
            productId = cached;
          } else {
            const reference = row.reference || row.barcode;
            const existing = this.findProduct(reference, row.barcode);
            if (existing?.id != null && existing.conflict !== true) {
              productId = existing.id;
            } else {
              productId = products.create({
                reference,
                name: reference,
                barcode: row.barcode === "" ? null : row.barcode,
              }).id;
            }
            createdRefs.set(key, productId);
          }
        }
        if (productId == null) continue;
        inbound.upsertItem({
          orderId: input.orderId,
          productId,
          locationId: row.locationId,
          batchNo: row.batchNo,
          receivedQty: row.qty,
          expectedQty: row.qty,
          remark: row.remark,
        });
        linesApplied += 1;
        quantityApplied += row.qty;
      }
    });
    run();

    sessions.delete(input.importId);
    return {
      importId: input.importId,
      orderId: input.orderId,
      linesApplied,
      quantityApplied,
    };
  }

  private requireEditableOrder(orderId: number): void {
    const order = this.db
      .prepare(`SELECT id, status FROM inbound_orders WHERE id = ?`)
      .get(orderId) as { id: number; status: string } | undefined;
    if (!order) throw new ValidationError("ORDER_NOT_FOUND");
    if (order.status !== "draft" && order.status !== "receiving") {
      throw new ValidationError("ORDER_STATUS_INVALID");
    }
  }

  private requireWarehouse(warehouseId: number): void {
    const wh = this.db
      .prepare(`SELECT id FROM warehouses WHERE id = ?`)
      .get(warehouseId) as { id: number } | undefined;
    if (!wh) throw new ValidationError("UNKNOWN_WAREHOUSE");
  }

  private findProduct(
    reference: string,
    barcode: string,
  ): { id: number; conflict?: boolean } | null {
    const byRef = reference
      ? (this.db
          .prepare(`SELECT id FROM products WHERE reference = ? COLLATE NOCASE`)
          .get(reference) as { id: number } | undefined)
      : undefined;
    const byBarcode = barcode
      ? (this.db
          .prepare(`SELECT id FROM products WHERE barcode = ?`)
          .get(barcode) as { id: number } | undefined)
      : undefined;
    const refAsBarcode =
      !byRef && reference
        ? (this.db
            .prepare(`SELECT id FROM products WHERE barcode = ?`)
            .get(reference) as { id: number } | undefined)
        : undefined;
    if (byRef && byBarcode && byRef.id !== byBarcode.id) {
      return { id: byRef.id, conflict: true };
    }
    if (byRef) return { id: byRef.id };
    if (byBarcode) return { id: byBarcode.id };
    if (refAsBarcode) return { id: refAsBarcode.id };
    return null;
  }

  private resolveStagingLocation(
    warehouseId: number,
    locationCode: string,
  ): { id: number | null; code: string; error: string | null; warning: string | null } {
    const inbound = new InboundService(this.db);
    const staging = inbound.listActiveLocations(warehouseId);
    const fallback = staging[0];
    if (!locationCode) {
      if (!fallback) return { id: null, code: "", error: "NO_RECEIVING_LOCATION", warning: null };
      return { id: fallback.id, code: fallback.location_code, error: null, warning: null };
    }
    const loc = this.db
      .prepare(
        `SELECT id, status, location_role, location_code FROM locations
         WHERE warehouse_id = ? AND location_code = ? COLLATE NOCASE`,
      )
      .get(warehouseId, locationCode) as
      | { id: number; status: string; location_role: string; location_code: string }
      | undefined;
    if (loc) {
      if (loc.status !== "active") {
        return { id: null, code: loc.location_code, error: "LOCATION_NOT_ACTIVE", warning: null };
      }
      if (!STAGING_ROLES.has(loc.location_role)) {
        return { id: null, code: loc.location_code, error: "LOCATION_NOT_STAGING", warning: null };
      }
      return { id: loc.id, code: loc.location_code, error: null, warning: null };
    }
    if (!fallback) {
      return { id: null, code: locationCode, error: "UNKNOWN_LOCATION", warning: null };
    }
    return {
      id: fallback.id,
      code: fallback.location_code,
      error: null,
      warning: "LOCATION_DEFAULTED",
    };
  }

  private validateRow(
    raw: SessionRow,
    warehouseId: number,
  ): InboundImportPreviewRow {
    const errors: string[] = [];
    const warnings: string[] = [];
    const reference = normalizeImportToken(raw.cells.reference ?? "");
    const barcode = normalizeImportToken(raw.cells.barcode ?? "");
    const requestedLocation = normalizeImportToken(raw.cells.location_code ?? "");
    const batchNoRaw = (raw.cells.batch_no ?? "").trim();
    const remarkRaw = (raw.cells.remark ?? "").trim();
    const qtyRaw = (raw.cells.qty ?? "").trim();

    let qty = 0;
    if (!qtyRaw) {
      errors.push("MISSING_QTY");
    } else {
      const n = Number(qtyRaw);
      if (!Number.isInteger(n) || n < 1) errors.push("INVALID_QTY");
      else qty = n;
    }

    let productId: number | null = null;
    let createProduct = false;
    if (!reference && !barcode) {
      errors.push("MISSING_PRODUCT_KEY");
    } else {
      const found = this.findProduct(reference, barcode);
      if (found?.conflict) {
        errors.push("PRODUCT_KEY_CONFLICT");
      } else if (found) {
        productId = found.id;
      } else {
        createProduct = true;
        warnings.push("NEW_PRODUCT");
      }
    }

    const staging = this.resolveStagingLocation(warehouseId, requestedLocation);
    if (staging.error) errors.push(staging.error);
    else if (staging.warning) warnings.push(staging.warning);

    return {
      rowNumber: raw.rowNumber,
      reference,
      barcode,
      locationCode: staging.code || requestedLocation,
      qty,
      batchNo: batchNoRaw === "" ? null : batchNoRaw,
      remark: remarkRaw === "" ? null : remarkRaw,
      productId,
      locationId: staging.id,
      createProduct,
      status: errors.length === 0 ? "ok" : "error",
      errors,
      warnings,
    };
  }

  private mergeOkRows(rows: InboundImportPreviewRow[]): InboundImportPreviewRow[] {
    const out: InboundImportPreviewRow[] = [];
    const index = new Map<string, number>();
    for (const row of rows) {
      if (row.status !== "ok" || row.locationId == null) {
        out.push(row);
        continue;
      }
      const key = `${row.productId ?? `new:${row.reference}|${row.barcode}`}|${row.locationId}|${row.batchNo ?? ""}`;
      const existingIdx = index.get(key);
      if (existingIdx === undefined) {
        index.set(key, out.length);
        out.push({ ...row });
      } else {
        const existing = out[existingIdx]!;
        existing.qty += row.qty;
        existing.rowNumber = Math.min(existing.rowNumber, row.rowNumber);
      }
    }
    return out;
  }
}
