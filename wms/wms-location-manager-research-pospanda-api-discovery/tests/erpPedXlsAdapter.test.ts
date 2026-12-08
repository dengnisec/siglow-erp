import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FileNameConflictError,
  FolderCsvSalesOrderAdapter,
} from "../src/services/integration/adapters/FolderCsvSalesOrderAdapter.js";
import {
  isPedErpSheet,
  mapPedMatrixToSiglowRows,
  normalizePedDate,
  orderIdFromFileName,
} from "../src/services/integration/adapters/pedErpFormat.js";
import {
  ensureSourceDirectoryTree,
  parseFolderCsvSourceConfig,
  type SourceDirectoryTree,
} from "../src/services/integration/adapters/sourceConfig.js";
import type { DiscoveredFile } from "../src/services/integration/adapters/erpOrderAdapterTypes.js";

const SAMPLE_PED_XLS = path.resolve("samples/PED2608160111.xls");

function statAsDiscovered(fileName: string, absolutePath: string): DiscoveredFile {
  const stat = fs.statSync(absolutePath);
  return { fileName, absolutePath, size: stat.size, mtimeMs: stat.mtimeMs };
}

describe("pedErpFormat", () => {
  it("normalizes slash dates and derives order id from file name", () => {
    expect(normalizePedDate("2026/08/16")).toBe("2026-08-16");
    expect(normalizePedDate("16/08/2026")).toBe("2026-08-16");
    expect(orderIdFromFileName("PED2608160111.xls")).toBe("PED2608160111");
  });

  it("maps PED columns 1/6/8/10 into siglow rows and skips repeated headers", () => {
    const matrix = [
      ["codigobarras", "nombre", "", "", "", "cant.", "posizione.", "client", "indirizzo", "data"],
      ["8053630050039", "", "", "", "", 5, "905003", " xxii secolo srl ", "corso palermo", "2026/08/16"],
      ["codigobarras", "nombre", "", "", "", "cant.", "posizione.", "client", "indirizzo", "data"],
      ["8053630050060", "", "", "", "", 5, "905006", " xxii secolo srl ", "corso palermo", "2026/08/16"],
    ];
    expect(isPedErpSheet(matrix)).toBe(true);
    const rows = mapPedMatrixToSiglowRows(matrix, "PED2608160111.xls");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      order_id: "PED2608160111",
      order_no: "PED2608160111",
      barcode: "8053630050039",
      quantity: "5",
      customer_name: "xxii secolo srl",
      required_ship_date: "2026-08-16",
      product_reference: "905003",
      line_no: "1",
      status: "open",
    });
    expect(rows[1]!.line_no).toBe("2");
    expect(rows[1]!.barcode).toBe("8053630050060");
  });
});

describe("FolderCsvSalesOrderAdapter PED .xls", () => {
  let tmpDir: string;
  let dirs: SourceDirectoryTree;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-erp-ped-"));
    dirs = ensureSourceDirectoryTree(tmpDir, "TEST-PED");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads the sample PED workbook into one validated sales order", async () => {
    expect(fs.existsSync(SAMPLE_PED_XLS)).toBe(true);
    const dest = path.join(dirs.inbound.ready, "PED2608160111.xls");
    fs.copyFileSync(SAMPLE_PED_XLS, dest);

    const adapter = new FolderCsvSalesOrderAdapter(parseFolderCsvSourceConfig(null), dirs);
    const discovered = await adapter.discover();
    expect(discovered.map((f) => f.fileName)).toEqual(["PED2608160111.xls"]);

    const processingPath = adapter.moveToProcessing("PED2608160111.xls");
    const read = await adapter.read(statAsDiscovered("PED2608160111.xls", processingPath));
    expect(read.rowCount).toBeGreaterThan(20);

    const validated = adapter.validate(read);
    expect(validated.issues).toEqual([]);
    expect(validated.orders).toHaveLength(1);
    const order = validated.orders[0]!;
    expect(order.externalOrderId).toBe("PED2608160111");
    expect(order.customerName).toBe("xxii secolo srl");
    expect(order.requiredShipDate).toBe("2026-08-16");
    expect(order.lines[0]!.barcode).toBe("8053630050039");
    expect(order.lines[0]!.orderedQuantity).toBe(5);
    expect(order.lines.every((l) => l.barcode && l.orderedQuantity > 0)).toBe(true);
  });

  it("still raises FileNameConflictError for duplicate PED names", () => {
    fs.copyFileSync(SAMPLE_PED_XLS, path.join(dirs.inbound.ready, "PED2608160111.xls"));
    fs.copyFileSync(SAMPLE_PED_XLS, path.join(dirs.inbound.processing, "PED2608160111.xls"));
    const adapter = new FolderCsvSalesOrderAdapter(parseFolderCsvSourceConfig(null), dirs);
    expect(() => adapter.moveToProcessing("PED2608160111.xls")).toThrow(FileNameConflictError);
  });
});
