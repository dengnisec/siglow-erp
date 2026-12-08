/**
 * Stage 17.1 scan sample: 1 EAN-13 + 1 Code128 + 1 QR label → HTML + PDF.
 * Run: npx tsx scripts/generate-label-scan-sample.ts
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import {
  DEFAULT_LABEL_LAYOUT_OPTIONS,
  DEFAULT_SHEET_LAYOUT,
  LABEL_TEMPLATE_IDS,
  LabelPrintService,
  ProductLocationLabelService,
  makePlKey,
  type LabelJobConfig,
} from "../src/services/printing/index.js";
import {
  LocationRepository,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
} from "../src/db/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

function ean13(body12: string): string {
  const digits = body12.replace(/\D/g, "").padStart(12, "0").slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "wms-scan-"));
  const db = openDatabase(path.join(work, "scan.sqlite"));
  migrate(db);
  const warehouses = new WarehouseRepository(db);
  const locations = new LocationRepository(db);
  const products = new ProductRepository(db);
  const pls = new ProductLocationRepository(db);
  const wh = warehouses.create({ code: "SCAN", name: "Scan WH" });
  const loc = locations.create({
    warehouse_id: wh.id,
    aisle: "A",
    zone: 1,
    level: 1,
    position: 1,
  });
  const ean = ean13("805363005001");
  const pEan = products.create({
    reference: "SCAN-EAN",
    name: "扫码验收 EAN-13",
    barcode: ean,
  });
  const p128 = products.create({
    reference: "SCAN-C128",
    name: "Scansione Code128",
    barcode: "WMS-CODE128-ACCEPT-001",
  });
  const pQr = products.create({
    reference: "SCAN-QR",
    name: "QR only product",
    barcode: null,
  });
  for (const p of [pEan, p128, pQr]) {
    pls.create({
      product_id: p.id,
      location_id: loc.id,
      quantity: 1,
      batch_no: p.id === pQr.id ? "LOT-QR" : null,
    });
  }

  const keys = [
    makePlKey(pEan.id, loc.id, null),
    makePlKey(p128.id, loc.id, null),
    makePlKey(pQr.id, loc.id, "LOT-QR"),
  ];
  const pl = new ProductLocationLabelService(db);
  const expanded = pl.expandQueue({
    selection: { mode: "explicit", includedKeys: keys },
    queueOrder: keys,
    sortField: "added",
  });
  const print = new LabelPrintService(db);
  const config: LabelJobConfig = {
    labelKind: "product_location",
    templateId: LABEL_TEMPLATE_IDS.PRODUCT_LOCATION_STANDARD_V1,
    pageMode: "single_label",
    size: {
      widthMm: 70,
      heightMm: 40,
      orientation: "portrait",
      marginMm: 2,
    },
    a4: DEFAULT_SHEET_LAYOUT,
    selection: { productIds: [pEan.id] },
    layout: {
      ...DEFAULT_LABEL_LAYOUT_OPTIONS,
      showQr: true,
      showCode128: true,
      showProductName: true,
      showBarcodeText: true,
    },
  };
  const built = await print.buildPrintHtmlFromLabels(expanded.labels, config);
  const outDir = path.join(ROOT, "docs");
  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(outDir, "stage-17.1-scan-sample.html");
  const pdfPath = path.join(outDir, "stage-17.1-scan-sample.pdf");
  fs.writeFileSync(htmlPath, built.html, "utf8");
  const res = spawnSync(
    electronPath,
    [
      path.join(ROOT, "scripts", "html-to-pdf-electron.mjs"),
      htmlPath,
      pdfPath,
      String(built.pageWidthMm),
      String(built.pageHeightMm),
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  if (res.status !== 0 || !fs.existsSync(pdfPath)) {
    throw new Error(`PDF failed: ${res.stderr || res.stdout}`);
  }
  console.log(
    JSON.stringify(
      {
        ean,
        code128: "WMS-CODE128-ACCEPT-001",
        qrPayload:
          "WMS|PRODUCT=SCAN-QR|LOCATION=" +
          loc.location_code +
          "|BATCH=LOT-QR",
        htmlPath,
        pdfPath,
        bytes: fs.statSync(pdfPath).size,
        pageWidthMm: built.pageWidthMm,
        pageHeightMm: built.pageHeightMm,
        pages: built.estimate.pageCount,
      },
      null,
      2,
    ),
  );
  db.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
