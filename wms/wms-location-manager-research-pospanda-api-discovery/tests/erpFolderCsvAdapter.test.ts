import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ValidationError } from "../src/db/validation.js";
import {
  FileNameConflictError,
  FolderCsvSalesOrderAdapter,
} from "../src/services/integration/adapters/FolderCsvSalesOrderAdapter.js";
import {
  ensureSourceDirectoryTree,
  parseFolderCsvSourceConfig,
  resolveSourceDirectoryTree,
  type SourceDirectoryTree,
} from "../src/services/integration/adapters/sourceConfig.js";
import type { DiscoveredFile } from "../src/services/integration/adapters/erpOrderAdapterTypes.js";

const REQUIRED_HEADER =
  "order_id,order_no,revision,status,warehouse_code,line_id,line_no,product_reference,barcode,description,quantity,uom";

function writeReadyFile(dirs: SourceDirectoryTree, fileName: string, content: string): void {
  fs.writeFileSync(path.join(dirs.inbound.ready, fileName), content, "utf8");
}

/** Stats an arbitrary path (e.g. after the adapter has already moved it into processing/). */
function statAsDiscovered(fileName: string, absolutePath: string): DiscoveredFile {
  const stat = fs.statSync(absolutePath);
  return { fileName, absolutePath, size: stat.size, mtimeMs: stat.mtimeMs };
}

describe("FolderCsvSalesOrderAdapter", () => {
  let tmpDir: string;
  let dirs: SourceDirectoryTree;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-erp-adapter-"));
    dirs = ensureSourceDirectoryTree(tmpDir, "TEST-ERP");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function adapter(overrides: Record<string, unknown> = {}) {
    const config = parseFolderCsvSourceConfig(JSON.stringify(overrides));
    return new FolderCsvSalesOrderAdapter(config, dirs);
  }

  /** Writes a ready/ file, claims it into processing/, and returns the read result. */
  async function claimAndRead(a: FolderCsvSalesOrderAdapter, fileName: string, csv: string) {
    writeReadyFile(dirs, fileName, csv);
    const processingPath = a.moveToProcessing(fileName);
    return a.read(statAsDiscovered(fileName, processingPath));
  }

  it("discover() lists files sitting in ready/, sorted by name", async () => {
    writeReadyFile(dirs, "b.csv", `${REQUIRED_HEADER}\n`);
    writeReadyFile(dirs, "a.csv", `${REQUIRED_HEADER}\n`);
    const files = await adapter().discover();
    expect(files.map((f) => f.fileName)).toEqual(["a.csv", "b.csv"]);
  });

  it("moveToProcessing atomically claims a file and throws FileNameConflictError on name clash", () => {
    writeReadyFile(dirs, "order.csv", `${REQUIRED_HEADER}\n`);
    const a = adapter();
    const processingPath = a.moveToProcessing("order.csv");
    expect(fs.existsSync(processingPath)).toBe(true);
    expect(fs.existsSync(path.join(dirs.inbound.ready, "order.csv"))).toBe(false);

    // Simulate a second file with the same name already in processing/.
    fs.writeFileSync(path.join(dirs.inbound.ready, "order.csv"), "dummy");
    expect(() => a.moveToProcessing("order.csv")).toThrow(FileNameConflictError);
  });

  it("parses comma-delimited CSV with BOM, quotes, and embedded newlines", async () => {
    const csv =
      "\uFEFF" +
      `${REQUIRED_HEADER}\n` +
      `SO-1,SO-1,1,open,WH1,L1,1,REF-1,,"Line with, comma",2,PCS\n` +
      `SO-1,SO-1,1,open,WH1,L2,2,REF-2,,"Multi\nline desc",3,PCS\n`;
    const a = adapter();
    const read = await claimAndRead(a, "orders.csv", csv);
    expect(read.rows).toHaveLength(2);
    expect(read.rows[0]!.description).toBe("Line with, comma");
    expect(read.rows[1]!.description).toBe("Multi\nline desc");
    expect(read.fileHash).toMatch(/^[0-9a-f]{64}$/);

    const validated = a.validate(read);
    expect(validated.issues).toHaveLength(0);
    expect(validated.orders).toHaveLength(1);
    expect(validated.orders[0]!.lines).toHaveLength(2);
  });

  it("parses semicolon-delimited CSV when configured", async () => {
    const csv = `${REQUIRED_HEADER.replaceAll(",", ";")}\nSO-1;SO-1;1;open;WH1;L1;1;REF-1;;desc;2;PCS\n`;
    const a = adapter({ delimiter: ";" });
    const read = await claimAndRead(a, "orders.csv", csv);
    expect(read.rows).toHaveLength(1);
    expect(read.rows[0]!.order_id).toBe("SO-1");
  });

  it("rejects a file with the wrong schema_version", async () => {
    const csv = `${REQUIRED_HEADER},schema_version\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,2,PCS,siglow-sales-order-v2\n`;
    const a = adapter();
    const read = await claimAndRead(a, "orders.csv", csv);
    const validated = a.validate(read);
    expect(validated.issues.some((i) => i.code === "SCHEMA_VERSION_MISMATCH")).toBe(true);
    expect(validated.orders).toHaveLength(0);
  });

  it("rejects rows with an inconsistent order-level field across lines of the same order", async () => {
    const csv =
      `${REQUIRED_HEADER}\n` +
      `SO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,2,PCS\n` +
      `SO-1,SO-1,1,confirmed,WH1,L2,2,REF-2,,d,1,PCS\n`;
    const a = adapter();
    const read = await claimAndRead(a, "orders.csv", csv);
    const validated = a.validate(read);
    expect(validated.issues.some((i) => i.code === "INCONSISTENT_ORDER_HEADER_FIELDS")).toBe(true);
    expect(validated.orders).toHaveLength(0);
  });

  it("rejects a decimal or non-positive ordered_quantity", async () => {
    const csv = `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,2.5,PCS\n`;
    const a = adapter();
    const read = await claimAndRead(a, "orders.csv", csv);
    const validated = a.validate(read);
    expect(validated.issues.some((i) => i.code === "INVALID_QUANTITY")).toBe(true);
  });

  it("maps external_status through the configured statusActionMap", async () => {
    const csv = `${REQUIRED_HEADER}\nSO-1,SO-1,1,cancelled,WH1,L1,1,REF-1,,d,2,PCS\n`;
    const a = adapter();
    const read = await claimAndRead(a, "orders.csv", csv);
    const validated = a.validate(read);
    expect(validated.orders[0]!.mappedAction).toBe("cancel");
  });

  it("enforces maxRows while streaming", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => `SO-1,SO-1,1,open,WH1,L${i},${i + 1},REF-${i},,d,1,PCS`);
    const csv = `${REQUIRED_HEADER}\n${rows.join("\n")}\n`;
    const a = adapter({ maxRows: 3 });
    await expect(claimAndRead(a, "orders.csv", csv)).rejects.toThrow(ValidationError);
  });

  it("enforces maxFileSizeMb before reading", async () => {
    const bigDescription = "x".repeat(2 * 1024 * 1024);
    const csv = `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,${bigDescription},1,PCS\n`;
    const a = adapter({ maxFileSizeMb: 1 });
    await expect(claimAndRead(a, "orders.csv", csv)).rejects.toThrow(ValidationError);
  });

  it("acknowledge moves the file to the outcome folder and writes a BOM-prefixed, formula-guarded result CSV", async () => {
    writeReadyFile(dirs, "orders.csv", `${REQUIRED_HEADER}\nSO-1,SO-1,1,open,WH1,L1,1,REF-1,,d,1,PCS\n`);
    const a = adapter();
    const processingPath = a.moveToProcessing("orders.csv");
    const result = await a.acknowledge({
      fileName: "orders.csv",
      processingPath,
      outcome: "processed",
      orderResults: [{ externalOrderId: "SO-1", externalOrderNo: "=cmd|/c calc", status: "created" }],
      errorSummary: null,
    });
    expect(fs.existsSync(path.join(dirs.inbound.processed, "orders.csv"))).toBe(true);
    expect(result.resultFileRelPath).toBe(path.join("sent", "orders.result.csv"));
    const resultContents = fs.readFileSync(path.join(dirs.outbound.sent, "orders.result.csv"), "utf8");
    expect(resultContents.startsWith("\uFEFF")).toBe(true);
    expect(resultContents).toContain("'=cmd|/c calc");
  });
});

describe("customRootPath directory resolution", () => {
  let dataRoot: string;
  let customRoot: string;

  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wms-erp-data-"));
    customRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wms-erp-custom-"));
  });

  afterEach(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(customRoot, { recursive: true, force: true });
  });

  it("parseFolderCsvSourceConfig accepts absolute customRootPath", () => {
    const config = parseFolderCsvSourceConfig(
      JSON.stringify({ customRootPath: customRoot }),
    );
    expect(config.customRootPath).toBe(path.resolve(customRoot));
  });

  it("resolveSourceDirectoryTree uses custom root instead of dataRoot/integration/code", () => {
    const config = parseFolderCsvSourceConfig(
      JSON.stringify({ customRootPath: customRoot }),
    );
    const tree = resolveSourceDirectoryTree(dataRoot, "siglow", config.customRootPath);
    expect(tree.root).toBe(path.resolve(customRoot));
    expect(tree.inbound.ready).toBe(path.join(path.resolve(customRoot), "inbound", "ready"));
    expect(fs.existsSync(tree.inbound.ready)).toBe(true);
  });
});
