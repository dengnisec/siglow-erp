import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse";
import XLSX from "xlsx";
import { ValidationError } from "../../../db/validation.js";
import type {
  AcknowledgeInput,
  AcknowledgeResult,
  DiscoveredFile,
  ErpOrderAdapter,
  FileOutcome,
  NormalizedSalesOrder,
  NormalizedSalesOrderLine,
  OrderValidationIssue,
  ReadFileResult,
  ValidatedFile,
} from "./erpOrderAdapterTypes.js";
import {
  isPedErpSheet,
  mapPedMatrixToSiglowRows,
  type PedCell,
} from "./pedErpFormat.js";
import type { FolderCsvSourceConfig, SourceDirectoryTree } from "./sourceConfig.js";

const SPREADSHEET_EXT = new Set([".xls", ".xlsx", ".xlsm"]);

/** Order-level CSV columns that must be identical across every line of the same order. */
const ORDER_LEVEL_FIELDS = [
  "order_no",
  "revision",
  "status",
  "order_date",
  "required_ship_date",
  "warehouse_code",
  "customer_code",
  "customer_name",
  "ship_name",
  "ship_address1",
  "ship_address2",
  "ship_city",
  "ship_postcode",
  "ship_province",
  "ship_country",
  "ship_phone",
  "ship_email",
  "notes",
] as const;

const REQUIRED_HEADERS = ["order_id", "order_no", "line_id", "line_no", "quantity"] as const;

function blankToNull(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * A filename-collision guard raised when `ready -> processing` would silently overwrite an
 * in-flight file. The orchestrator catches this and routes the incoming file to `conflict/`.
 */
export class FileNameConflictError extends Error {
  constructor(fileName: string) {
    super(`a file named "${fileName}" is already being processed`);
    this.name = "FileNameConflictError";
  }
}

/**
 * Folder-drop CSV adapter for ERP sales orders (schema `siglow-sales-order-v1`).
 * Pure I/O + parsing — never touches the database. Directory moves are atomic renames
 * within the same filesystem (same integration root), so no partial-file states are visible.
 */
export class FolderCsvSalesOrderAdapter implements ErpOrderAdapter {
  readonly adapterCode = "folder_csv_sales_order";
  readonly schemaVersion: string;

  constructor(
    private readonly config: FolderCsvSourceConfig,
    private readonly dirs: SourceDirectoryTree,
  ) {
    this.schemaVersion = config.schemaVersion;
  }

  async discover(): Promise<DiscoveredFile[]> {
    const readyDir = this.dirs.inbound.ready;
    const entries = fs.readdirSync(readyDir, { withFileTypes: true });
    const files: DiscoveredFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== ".csv" && !SPREADSHEET_EXT.has(ext)) continue;
      const absolutePath = path.join(readyDir, entry.name);
      const stat = fs.statSync(absolutePath);
      files.push({ fileName: entry.name, absolutePath, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    return files.sort((a, b) => a.fileName.localeCompare(b.fileName));
  }

  /** Atomically claims a ready file by moving it into processing/. Throws FileNameConflictError on name clash. */
  moveToProcessing(fileName: string): string {
    const src = path.join(this.dirs.inbound.ready, fileName);
    const dest = path.join(this.dirs.inbound.processing, fileName);
    if (fs.existsSync(dest)) {
      throw new FileNameConflictError(fileName);
    }
    fs.renameSync(src, dest);
    return dest;
  }

  /** Atomically moves a processing file into failed/duplicate/conflict/processed. */
  moveToOutcomeFolder(processingPath: string, outcome: FileOutcome): string {
    const fileName = path.basename(processingPath);
    const finalDir = this.dirs.inbound[outcome];
    let dest = path.join(finalDir, fileName);
    if (fs.existsSync(dest)) {
      const ext = path.extname(fileName);
      const base = fileName.slice(0, fileName.length - ext.length);
      dest = path.join(finalDir, `${base}-${Date.now()}${ext}`);
    }
    fs.renameSync(processingPath, dest);
    return dest;
  }

  /**
   * Reads and streams-parses a file already sitting in processing/ (moved there by the caller
   * via moveToProcessing). Enforces max file size before opening the stream, and max rows while
   * streaming, so an oversized file never fully loads into memory.
   */
  async read(file: DiscoveredFile): Promise<ReadFileResult> {
    const processingPath = file.absolutePath.includes(this.dirs.inbound.processing)
      ? file.absolutePath
      : path.join(this.dirs.inbound.processing, file.fileName);

    const stat = fs.statSync(processingPath);
    const maxBytes = this.config.maxFileSizeMb * 1024 * 1024;
    if (stat.size > maxBytes) {
      throw new ValidationError(
        `MAX_FILE_SIZE_EXCEEDED: ${stat.size} bytes exceeds limit of ${maxBytes} bytes`,
      );
    }

    const ext = path.extname(file.fileName).toLowerCase();
    if (SPREADSHEET_EXT.has(ext)) {
      return this.readSpreadsheet(file.fileName, processingPath, stat.size);
    }
    return this.readCsv(file.fileName, processingPath, stat.size);
  }

  private readSpreadsheet(fileName: string, processingPath: string, fileSize: number): ReadFileResult {
    const buffer = fs.readFileSync(processingPath);
    const fileHash = createHash("sha256").update(buffer).digest("hex");
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: true });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new ValidationError("EMPTY_WORKBOOK: spreadsheet has no sheets");
    }
    const sheet = workbook.Sheets[firstSheetName]!;
    const matrix = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: "",
      raw: false,
    }) as PedCell[][];

    let rows: Array<Record<string, string>>;
    if (isPedErpSheet(matrix)) {
      rows = mapPedMatrixToSiglowRows(matrix, fileName);
    } else {
      throw new ValidationError(
        "UNSUPPORTED_SPREADSHEET_FORMAT: expected PED ERP columns (EAN / cant. / client / data)",
      );
    }

    if (rows.length > this.config.maxRows) {
      throw new ValidationError(`MAX_ROWS_EXCEEDED: limit is ${this.config.maxRows}`);
    }

    return {
      fileName,
      processingPath,
      fileHash,
      fileSize,
      rowCount: rows.length,
      rows,
    };
  }

  private async readCsv(
    fileName: string,
    processingPath: string,
    fileSize: number,
  ): Promise<ReadFileResult> {
    const hash = createHash("sha256");
    const rows: Array<Record<string, string>> = [];
    const altDelimiter = this.config.delimiter === "," ? ";" : ",";

    await new Promise<void>((resolve, reject) => {
      const source = fs.createReadStream(processingPath);
      const parser = parse({
        columns: true,
        bom: true,
        trim: true,
        skip_empty_lines: true,
        relax_column_count: true,
        delimiter: [this.config.delimiter, altDelimiter],
      });

      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        source.destroy();
        parser.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      source.on("data", (chunk: string | Buffer) => {
        hash.update(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });
      source.on("error", fail);
      parser.on("error", fail);
      parser.on("readable", () => {
        let record: Record<string, string> | null;
        while ((record = parser.read() as Record<string, string> | null) !== null) {
          rows.push(record);
          if (rows.length > this.config.maxRows) {
            fail(new ValidationError(`MAX_ROWS_EXCEEDED: limit is ${this.config.maxRows}`));
            return;
          }
        }
      });
      parser.on("end", () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      source.pipe(parser);
    });

    return {
      fileName,
      processingPath,
      fileHash: hash.digest("hex"),
      fileSize,
      rowCount: rows.length,
      rows,
    };
  }

  validate(read: ReadFileResult): ValidatedFile {
    const issues: OrderValidationIssue[] = [];
    const orders: NormalizedSalesOrder[] = [];

    if (read.rows.length === 0) {
      issues.push({
        externalOrderId: null,
        externalLineId: null,
        code: "EMPTY_FILE",
        message: "file contains no data rows",
      });
      return {
        fileName: read.fileName,
        processingPath: read.processingPath,
        fileHash: read.fileHash,
        fileSize: read.fileSize,
        rowCount: read.rowCount,
        schemaVersion: this.schemaVersion,
        orders,
        issues,
      };
    }

    const headerKeys = Object.keys(read.rows[0]!);
    const missingHeaders = REQUIRED_HEADERS.filter((h) => !headerKeys.includes(h));
    if (missingHeaders.length > 0) {
      issues.push({
        externalOrderId: null,
        externalLineId: null,
        code: "MISSING_REQUIRED_COLUMNS",
        message: `missing required column(s): ${missingHeaders.join(", ")}`,
      });
      return {
        fileName: read.fileName,
        processingPath: read.processingPath,
        fileHash: read.fileHash,
        fileSize: read.fileSize,
        rowCount: read.rowCount,
        schemaVersion: this.schemaVersion,
        orders,
        issues,
      };
    }

    if (headerKeys.includes("schema_version")) {
      const mismatched = read.rows.find(
        (row) => blankToNull(row.schema_version) && row.schema_version !== this.schemaVersion,
      );
      if (mismatched) {
        issues.push({
          externalOrderId: null,
          externalLineId: null,
          code: "SCHEMA_VERSION_MISMATCH",
          message: `expected schema_version "${this.schemaVersion}", found "${mismatched.schema_version}"`,
        });
        return {
          fileName: read.fileName,
          processingPath: read.processingPath,
          fileHash: read.fileHash,
          fileSize: read.fileSize,
          rowCount: read.rowCount,
          schemaVersion: this.schemaVersion,
          orders,
          issues,
        };
      }
    }

    const groups = new Map<string, Array<Record<string, string>>>();
    for (const row of read.rows) {
      const orderId = blankToNull(row.order_id);
      if (!orderId) {
        issues.push({
          externalOrderId: null,
          externalLineId: blankToNull(row.line_id),
          code: "MISSING_ORDER_ID",
          message: "row is missing order_id",
        });
        continue;
      }
      const list = groups.get(orderId) ?? [];
      list.push(row);
      groups.set(orderId, list);
    }

    for (const [orderId, rows] of groups) {
      const order = this.buildOrder(orderId, rows, issues);
      if (order) orders.push(order);
    }

    return {
      fileName: read.fileName,
      processingPath: read.processingPath,
      fileHash: read.fileHash,
      fileSize: read.fileSize,
      rowCount: read.rowCount,
      schemaVersion: this.schemaVersion,
      orders,
      issues,
    };
  }

  normalize(validated: ValidatedFile): NormalizedSalesOrder[] {
    return validated.orders;
  }

  private buildOrder(
    orderId: string,
    rows: Array<Record<string, string>>,
    issues: OrderValidationIssue[],
  ): NormalizedSalesOrder | null {
    const first = rows[0]!;
    for (const field of ORDER_LEVEL_FIELDS) {
      const firstValue = blankToNull(first[field]);
      const inconsistent = rows.some((row) => blankToNull(row[field]) !== firstValue);
      if (inconsistent) {
        issues.push({
          externalOrderId: orderId,
          externalLineId: null,
          code: "INCONSISTENT_ORDER_HEADER_FIELDS",
          message: `field "${field}" differs across lines of order ${orderId}`,
        });
        return null;
      }
    }

    const seenLineIds = new Set<string>();
    const lines: NormalizedSalesOrderLine[] = [];
    for (const row of rows) {
      const lineId = blankToNull(row.line_id);
      if (!lineId) {
        issues.push({
          externalOrderId: orderId,
          externalLineId: null,
          code: "MISSING_LINE_ID",
          message: `order ${orderId} has a row missing line_id`,
        });
        return null;
      }
      if (seenLineIds.has(lineId)) {
        issues.push({
          externalOrderId: orderId,
          externalLineId: lineId,
          code: "DUPLICATE_LINE_ID",
          message: `order ${orderId} has duplicate line_id "${lineId}"`,
        });
        return null;
      }
      seenLineIds.add(lineId);

      const lineNoRaw = blankToNull(row.line_no);
      const lineNo = lineNoRaw ? Number(lineNoRaw) : NaN;
      if (!Number.isInteger(lineNo)) {
        issues.push({
          externalOrderId: orderId,
          externalLineId: lineId,
          code: "INVALID_LINE_NO",
          message: `order ${orderId} line ${lineId} has a non-integer line_no`,
        });
        return null;
      }

      const quantityRaw = blankToNull(row.quantity);
      const quantity = quantityRaw ? Number(quantityRaw) : NaN;
      if (!Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity <= 0) {
        issues.push({
          externalOrderId: orderId,
          externalLineId: lineId,
          code: "INVALID_QUANTITY",
          message: `order ${orderId} line ${lineId} has a non-positive-integer quantity "${quantityRaw ?? ""}" (decimal quantities are rejected)`,
        });
        return null;
      }

      lines.push({
        externalLineId: lineId,
        lineNo,
        productReference: blankToNull(row.product_reference),
        barcode: blankToNull(row.barcode),
        description: blankToNull(row.description),
        orderedQuantity: quantity,
        unitOfMeasure: blankToNull(row.uom),
      });
    }

    if (lines.length === 0) {
      issues.push({
        externalOrderId: orderId,
        externalLineId: null,
        code: "NO_VALID_LINES",
        message: `order ${orderId} has no valid lines`,
      });
      return null;
    }

    lines.sort((a, b) => a.lineNo - b.lineNo);

    const externalStatus = blankToNull(first.status);
    const mappedAction =
      this.config.statusActionMap[(externalStatus ?? "").toLowerCase()] ?? "upsert";

    const order: NormalizedSalesOrder = {
      externalOrderId: orderId,
      externalOrderNo: blankToNull(first.order_no) ?? orderId,
      externalRevision: blankToNull(first.revision),
      externalStatus,
      mappedAction,
      orderDate: blankToNull(first.order_date),
      requiredShipDate: blankToNull(first.required_ship_date),
      warehouseCode: blankToNull(first.warehouse_code),
      customerCode: blankToNull(first.customer_code),
      customerName: blankToNull(first.customer_name),
      shippingName: blankToNull(first.ship_name),
      shippingAddress1: blankToNull(first.ship_address1),
      shippingAddress2: blankToNull(first.ship_address2),
      shippingCity: blankToNull(first.ship_city),
      shippingPostcode: blankToNull(first.ship_postcode),
      shippingProvince: blankToNull(first.ship_province),
      shippingCountry: blankToNull(first.ship_country),
      shippingPhone: blankToNull(first.ship_phone),
      shippingEmail: blankToNull(first.ship_email),
      notes: blankToNull(first.notes),
      lines,
      rawPayload: null,
    };
    order.rawPayload = { ...order, rawPayload: undefined };
    return order;
  }

  /**
   * Moves the input file to its final folder and writes a result CSV (UTF-8 BOM, atomic
   * rename) into outbound/sent/. Folder-drop delivery is synchronous, so results are
   * considered delivered as soon as the file is written — outbound/ready and outbound/failed
   * are provisioned for a future retry-capable transport and are not used in Stage 19.0.
   */
  async acknowledge(input: AcknowledgeInput): Promise<AcknowledgeResult> {
    const finalPath = this.moveToOutcomeFolder(input.processingPath, input.outcome);

    const resultFileName = `${path.basename(input.fileName, path.extname(input.fileName))}.result.csv`;
    const resultPath = path.join(this.dirs.outbound.sent, resultFileName);
    const csv = buildResultCsv(input);
    writeFileAtomic(resultPath, csv);

    return {
      finalPath,
      resultFileRelPath: path.relative(this.dirs.outboundRoot, resultPath),
    };
  }
}

/** Guards against CSV formula injection by prefixing risky leading characters with a quote-safe apostrophe. */
function guardFormulaInjection(value: string): string {
  if (/^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

function csvField(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  const guarded = guardFormulaInjection(str);
  if (/[",\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

function buildResultCsv(input: AcknowledgeInput): string {
  const lines: string[] = [];
  lines.push(["external_order_id", "external_order_no", "status", "message"].map(csvField).join(","));
  for (const row of input.orderResults) {
    lines.push(
      [row.externalOrderId, row.externalOrderNo, row.status, row.message ?? ""]
        .map(csvField)
        .join(","),
    );
  }
  if (input.errorSummary) {
    lines.push(["", "", "file_error", input.errorSummary].map(csvField).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function writeFileAtomic(filePath: string, contents: string): void {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, contents, "utf8");
  fs.renameSync(tempPath, filePath);
}
