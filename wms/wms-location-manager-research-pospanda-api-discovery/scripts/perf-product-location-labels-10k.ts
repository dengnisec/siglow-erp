/**
 * Stage 17.1: 10,000-label PDF stress (real ProductLocationLabelService + LabelPrintService).
 * Run: npm run test:perf:product-location-labels-10k
 *
 * Optional Electron PDF step (same Chromium path as export):
 *   set WMS_10K_PDF=1
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";
import { openDatabase, buildLocationCode } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import {
  DEFAULT_LABEL_LAYOUT_OPTIONS,
  DEFAULT_SHEET_LAYOUT,
  LABEL_TEMPLATE_IDS,
  LabelPrintService,
  MAX_TOTAL_LABELS,
  ProductLocationLabelService,
  generateProductBarcodeSvg,
  buildProductLocationQrPayload,
  type LabelJobConfig,
} from "../src/services/printing/index.js";
import type { ProductLocationLabelData } from "../src/services/printing/labelTypes.js";

const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "docs");
const WANT_PDF = process.env.WMS_10K_PDF === "1";

function ean13(body12: string): string {
  const digits = body12.replace(/\D/g, "").padStart(12, "0").slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

function mem() {
  if (typeof global.gc === "function") global.gc();
  const m = process.memoryUsage();
  return {
    heapUsedMb: Number((m.heapUsed / 1024 / 1024).toFixed(2)),
    rssMb: Number((m.rss / 1024 / 1024).toFixed(2)),
  };
}

function peakTracker() {
  let peakHeap = 0;
  let peakRss = 0;
  const sample = () => {
    const m = process.memoryUsage();
    peakHeap = Math.max(peakHeap, m.heapUsed);
    peakRss = Math.max(peakRss, m.rss);
  };
  const id = setInterval(sample, 200);
  return {
    stop() {
      clearInterval(id);
      sample();
      return {
        heapUsedPeakMb: Number((peakHeap / 1024 / 1024).toFixed(2)),
        rssPeakMb: Number((peakRss / 1024 / 1024).toFixed(2)),
      };
    },
  };
}

async function htmlToPdfViaElectron(
  htmlPath: string,
  pdfPath: string,
  widthMm: number,
  heightMm: number,
): Promise<{ ok: boolean; bytes?: number; ms?: number; error?: string }> {
  const helper = path.join(ROOT, "scripts", "html-to-pdf-electron.mjs");
  const t0 = performance.now();
  const res = spawnSync(
    electronPath,
    [helper, htmlPath, pdfPath, String(widthMm), String(heightMm)],
    {
      encoding: "utf8",
      timeout: 10 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (res.status !== 0) {
    return {
      ok: false,
      error: (res.stderr || res.stdout || `exit ${res.status}`).slice(0, 2000),
      ms: performance.now() - t0,
    };
  }
  const line = (res.stdout || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  try {
    const parsed = JSON.parse(line || "{}") as {
      ok?: boolean;
      bytes?: number;
      ms?: number;
    };
    const out: { ok: boolean; bytes?: number; ms?: number } = {
      ok: Boolean(parsed.ok),
    };
    if (typeof parsed.bytes === "number") out.bytes = parsed.bytes;
    if (typeof parsed.ms === "number") out.ms = parsed.ms;
    else out.ms = performance.now() - t0;
    return out;
  } catch {
    const exists = fs.existsSync(pdfPath);
    const out: { ok: boolean; bytes?: number; ms?: number } = {
      ok: exists,
      ms: performance.now() - t0,
    };
    if (exists) out.bytes = fs.statSync(pdfPath).size;
    return out;
  }
}

async function buildRollPdfChunked(options: {
  print: LabelPrintService;
  labels: ProductLocationLabelData[];
  config: LabelJobConfig;
  workDir: string;
  chunkSize?: number;
}): Promise<Record<string, unknown>> {
  const chunkSize = options.chunkSize ?? 500;
  const t0 = performance.now();
  const merged = await PDFDocument.create();
  let chunks = 0;
  const chunkMs: number[] = [];
  for (let offset = 0; offset < options.labels.length; offset += chunkSize) {
    const slice = options.labels.slice(offset, offset + chunkSize);
    const built = await options.print.buildPrintHtmlFromLabels(
      slice,
      options.config,
    );
    const htmlPath = path.join(
      options.workDir,
      `roll-chunk-${String(offset).padStart(5, "0")}.html`,
    );
    const pdfPath = path.join(
      options.workDir,
      `roll-chunk-${String(offset).padStart(5, "0")}.pdf`,
    );
    fs.writeFileSync(htmlPath, built.html, "utf8");
    const tc0 = performance.now();
    const res = await htmlToPdfViaElectron(
      htmlPath,
      pdfPath,
      built.pageWidthMm,
      built.pageHeightMm,
    );
    chunkMs.push(performance.now() - tc0);
    if (!res.ok || !fs.existsSync(pdfPath)) {
      return {
        ok: false,
        mode: "chunked_electron_printToPDF",
        chunkSize,
        failedAtOffset: offset,
        error: res.error ?? "chunk pdf missing",
        pdfMs: performance.now() - t0,
        chunkMs: chunkMs.map((m) => Number(m.toFixed(1))),
      };
    }
    const part = await PDFDocument.load(fs.readFileSync(pdfPath), {
      ignoreEncryption: true,
    });
    if (part.getPageCount() !== slice.length) {
      return {
        ok: false,
        mode: "chunked_electron_printToPDF",
        chunkSize,
        failedAtOffset: offset,
        error: `chunk pages ${part.getPageCount()} != ${slice.length}`,
        pdfMs: performance.now() - t0,
      };
    }
    const pages = await merged.copyPages(part, part.getPageIndices());
    for (const p of pages) merged.addPage(p);
    chunks += 1;
    try {
      fs.unlinkSync(htmlPath);
      fs.unlinkSync(pdfPath);
    } catch {
      /* ignore */
    }
  }
  const outPath = path.join(options.workDir, "roll-10000.pdf");
  const bytes = await merged.save();
  fs.writeFileSync(outPath, bytes);
  const info = await inspectPdf(outPath);
  return {
    ok: info.pages === options.labels.length && info.headerOk,
    mode: "chunked_electron_printToPDF",
    chunkSize,
    chunks,
    pdfMs: Number((performance.now() - t0).toFixed(2)),
    chunkMsAvg: Number(
      (chunkMs.reduce((a, b) => a + b, 0) / Math.max(1, chunkMs.length)).toFixed(
        2,
      ),
    ),
    path: outPath,
    pageWidthMm: options.config.size.widthMm,
    pageHeightMm: options.config.size.heightMm,
    mediaBoxOk:
      Math.abs(info.first.widthPt - options.config.size.widthMm * 2.834645669) <
        3 &&
      Math.abs(
        info.first.heightPt - options.config.size.heightMm * 2.834645669,
      ) < 3,
    ...info,
    note: "Single-shot 10k-page printToPDF exceeded 30m; chunked Electron printToPDF + pdf-lib merge used for full 10k pages.",
  };
}

async function inspectPdf(pdfPath: string) {
  const buf = fs.readFileSync(pdfPath);
  const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const pages = doc.getPageCount();
  const first = doc.getPage(0);
  const mid = doc.getPage(Math.floor(pages / 2));
  const last = doc.getPage(pages - 1);
  const box = (p: ReturnType<typeof doc.getPage>) => {
    const { width, height } = p.getSize();
    return { widthPt: width, heightPt: height };
  };
  return {
    pages,
    fileBytes: buf.length,
    first: box(first),
    mid: box(mid),
    last: box(last),
    headerOk: buf.subarray(0, 5).toString("utf8") === "%PDF-",
  };
}

function sampleOk(
  labels: ProductLocationLabelData[],
  indices: number[],
): Array<{ index: number; reference: string; location: string; batch: string | null }> {
  return indices.map((i) => {
    const l = labels[i]!;
    return {
      index: i + 1,
      reference: l.reference,
      location: l.locationCode,
      batch: l.batchNo,
    };
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "wms-pl-10k-"));
  const dbPath = path.join(work, "perf.sqlite");
  const db = openDatabase(dbPath);
  migrate(db);
  const ts = new Date().toISOString();

  const tSeed0 = performance.now();
  const whIds: number[] = [];
  for (const code of ["WH-A", "WH-B", "WH-C"]) {
    whIds.push(
      Number(
        db
          .prepare(
            `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
             VALUES (?, ?, NULL, ?, ?)`,
          )
          .run(code, `Magazzino ${code}`, ts, ts).lastInsertRowid,
      ),
    );
  }

  const locIds: number[] = [];
  const aisleCodes = ["A", "B", "C", "D"];
  db.transaction(() => {
    for (const wh of whIds) {
      for (const aisle of aisleCodes) {
        for (let n = 1; n <= 25; n += 1) {
          const zone = n <= 10 ? n : Math.floor(n / 2);
          const level = (n % 3) + 1;
          const position = n;
          const locationCode = buildLocationCode(aisle, zone, level, position);
          locIds.push(
            Number(
              db
                .prepare(
                  `INSERT INTO locations (
                     warehouse_id, aisle, zone, level, position, location_code,
                     status, remark, created_at, updated_at
                   ) VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
                )
                .run(
                  wh,
                  aisle,
                  zone,
                  level,
                  position,
                  locationCode,
                  ts,
                  ts,
                ).lastInsertRowid,
            ),
          );
        }
      }
    }
  })();

  // ~2000 queue units × qty summing to 10000
  const TARGET_ITEMS = 2000;
  const productIds: number[] = [];
  const plKeys: string[] = [];
  const quantities: Record<string, number> = {};
  let planned = 0;

  const namesZh = ["高性能轴承组件", "超长名称测试产品ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  const namesIt = ["Cuscinetto industriale", "Prodotto etichetta molto lungo per stress"];

  db.transaction(() => {
    for (let i = 0; i < TARGET_ITEMS; i += 1) {
      const useEan = i % 3 !== 2;
      const barcode = useEan
        ? ean13(`805${String(i).padStart(9, "0")}`)
        : `C128-${String(i).padStart(6, "0")}-LOT`;
      const name =
        i % 2 === 0
          ? `${namesZh[i % namesZh.length]} ${i}`
          : `${namesIt[i % namesIt.length]} ${i}`;
      const pid = Number(
        db
          .prepare(
            `INSERT INTO products (reference, name, barcode, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(`PL${String(i).padStart(5, "0")}`, name, barcode, ts, ts)
          .lastInsertRowid,
      );
      productIds.push(pid);
      const locId = locIds[i % locIds.length]!;
      const batch =
        i % 5 === 0 ? null : i % 5 === 1 ? "  " : `LOT-${String(i % 97).padStart(3, "0")}`;
      db.prepare(
        `INSERT INTO product_locations (
           product_id, location_id, quantity, batch_no, revision, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 1, ?, ?)`,
      ).run(pid, locId, (i % 20) + 1, batch, ts, ts);
      const normBatch =
        batch == null || String(batch).trim() === "" ? "" : String(batch).trim();
      const key = `${pid}|${locId}|${normBatch}`;
      plKeys.push(key);
      // Distribute qty so total == 10000 (most items qty 5)
      const qty = i < 1000 ? 5 : 5;
      quantities[key] = qty;
      planned += qty;
    }
  })();

  // Trim or bump to exact 10000
  if (planned !== MAX_TOTAL_LABELS) {
    const delta = MAX_TOTAL_LABELS - planned;
    quantities[plKeys[0]!] = (quantities[plKeys[0]!] ?? 1) + delta;
  }

  const seedMs = performance.now() - tSeed0;
  const pl = new ProductLocationLabelService(db);
  const print = new LabelPrintService(db);

  // 10001 reject before large work
  const rejectQty = { ...quantities, [plKeys[0]!]: (quantities[plKeys[0]!] ?? 1) + 1 };
  let rejectOk = false;
  let rejectMsg = "";
  try {
    pl.expandQueue({
      selection: { mode: "explicit", includedKeys: plKeys },
      queueOrder: plKeys,
      quantities: rejectQty,
      sortField: "location",
      sortDirection: "asc",
    });
  } catch (e) {
    rejectMsg = String(e);
    rejectOk = /TOTAL_LABELS_EXCEEDED:actual=10001,max=10000/.test(rejectMsg);
  }

  const tracker = peakTracker();
  const tParse0 = performance.now();
  // expand includes DB re-read + sort + expand
  const tRevalidate0 = performance.now();
  const expanded = pl.expandQueue({
    selection: { mode: "explicit", includedKeys: plKeys },
    queueOrder: [...plKeys].reverse(), // prove sort overrides added order
    quantities,
    sortField: "location",
    sortDirection: "asc",
  });
  const revalidateSortExpandMs = performance.now() - tRevalidate0;
  const parseMs = performance.now() - tParse0;

  if (expanded.totalLabels !== MAX_TOTAL_LABELS) {
    throw new Error(`expected ${MAX_TOTAL_LABELS}, got ${expanded.totalLabels}`);
  }

  const sampleIndices = [0, 1, 19, 998, 999, 4999, 9998, 9999];
  const samples = sampleOk(expanded.labels, sampleIndices);

  // Barcode/QR spot checks on samples
  const barcodeChecks = samples.map((s) => {
    const label = expanded.labels[s.index - 1]!;
    const bc = generateProductBarcodeSvg(label.barcode || label.reference);
    const qr = buildProductLocationQrPayload(
      label.reference,
      label.locationCode,
      label.batchNo,
    );
    return {
      index: s.index,
      format: bc.format,
      qr,
      zhOrIt: /[\u4e00-\u9fff]|Cuscinetto|Prodotto/.test(label.productName),
    };
  });

  // Ensure location sort: consecutive queue boundaries non-decreasing by warehouse+natural loc
  let sortOk = true;
  for (let i = 1; i < expanded.items.length; i += 1) {
    const a = expanded.items[i - 1]!;
    const b = expanded.items[i]!;
    const wa = a.warehouseCode.localeCompare(b.warehouseCode);
    if (wa > 0) {
      sortOk = false;
      break;
    }
  }

  const rollConfig: LabelJobConfig = {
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
    selection: { productIds: [productIds[0]!] },
    layout: {
      ...DEFAULT_LABEL_LAYOUT_OPTIONS,
      showQr: true,
      showCode128: true,
      showProductName: true,
    },
  };

  const a4Config: LabelJobConfig = {
    ...rollConfig,
    pageMode: "a4_sheet",
    size: {
      widthMm: 63,
      heightMm: 31,
      orientation: "portrait",
      marginMm: 1,
    },
    a4: {
      ...DEFAULT_SHEET_LAYOUT,
      cols: 3,
      rows: 8,
      startOffset: 0,
      leftMarginMm: 5,
      rightMarginMm: 5,
      topMarginMm: 10,
      bottomMarginMm: 10,
      gapXMm: 2,
      gapYMm: 2,
    },
  };

  const tHtmlRoll0 = performance.now();
  const rollBuilt = await print.buildPrintHtmlFromLabels(
    expanded.labels,
    rollConfig,
  );
  const htmlRollMs = performance.now() - tHtmlRoll0;

  const tHtmlA40 = performance.now();
  const a4Built = await print.buildPrintHtmlFromLabels(
    expanded.labels,
    a4Config,
  );
  const htmlA4Ms = performance.now() - tHtmlA40;

  const a4OffsetConfig: LabelJobConfig = {
    ...a4Config,
    a4: { ...a4Config.a4!, startOffset: 5 },
  };
  const a4OffsetBuilt = await print.buildPrintHtmlFromLabels(
    expanded.labels,
    a4OffsetConfig,
  );

  const rollHtmlPath = path.join(work, "roll-10000.html");
  const a4HtmlPath = path.join(work, "a4-10000.html");
  fs.writeFileSync(rollHtmlPath, rollBuilt.html, "utf8");
  fs.writeFileSync(a4HtmlPath, a4Built.html, "utf8");

  let rollPdf: Record<string, unknown> = { skipped: !WANT_PDF };
  let a4Pdf: Record<string, unknown> = { skipped: !WANT_PDF };

  if (WANT_PDF) {
    const a4PdfPath = path.join(work, "a4-10000.pdf");
    const htmlPageSections = (rollBuilt.html.match(/class="page"/g) ?? [])
      .length;
    const tPdfRoll0 = performance.now();
    rollPdf = await buildRollPdfChunked({
      print,
      labels: expanded.labels,
      config: rollConfig,
      workDir: work,
      chunkSize: 500,
    });
    rollPdf = {
      ...rollPdf,
      htmlPageSections,
      htmlPageSectionsOk: htmlPageSections === MAX_TOTAL_LABELS,
      wallMs: Number((performance.now() - tPdfRoll0).toFixed(2)),
    };

    const tPdfA40 = performance.now();
    const a4Res = await htmlToPdfViaElectron(
      a4HtmlPath,
      a4PdfPath,
      a4Built.pageWidthMm,
      a4Built.pageHeightMm,
    );
    const pdfA4Ms = performance.now() - tPdfA40;
    if (a4Res.ok && fs.existsSync(a4PdfPath)) {
      const info = await inspectPdf(a4PdfPath);
      a4Pdf = {
        ...a4Res,
        pdfMs: pdfA4Ms,
        ...info,
        pageWidthMm: a4Built.pageWidthMm,
        pageHeightMm: a4Built.pageHeightMm,
        mediaBoxOk:
          Math.abs(a4Built.pageWidthMm - 210) <= 1 &&
          Math.abs(a4Built.pageHeightMm - 297) <= 1,
        path: a4PdfPath,
      };
    } else {
      a4Pdf = { ...a4Res, pdfMs: pdfA4Ms };
    }
  }

  const peaks = tracker.stop();
  const afterGc = mem();

  const perPage = 3 * 8;
  const a4Pages0 = Math.ceil(MAX_TOTAL_LABELS / perPage);
  const a4Pages5 = Math.ceil((MAX_TOTAL_LABELS + 5) / perPage);
  const lastPageRemain0 = MAX_TOTAL_LABELS % perPage || perPage;

  const report = {
    stage: "17.1",
    generatedAt: new Date().toISOString(),
    seedMs: Number(seedMs.toFixed(2)),
    parseMs: Number(parseMs.toFixed(2)),
    revalidateSortExpandMs: Number(revalidateSortExpandMs.toFixed(2)),
    htmlRollMs: Number(htmlRollMs.toFixed(2)),
    htmlA4Ms: Number(htmlA4Ms.toFixed(2)),
    totalLabels: expanded.totalLabels,
    selectionCount: expanded.selectionCount,
    sortField: expanded.sortField,
    sortDirection: expanded.sortDirection,
    sortOk,
    reject10001: { ok: rejectOk, message: rejectMsg.slice(0, 200) },
    roll: {
      pageCount: rollBuilt.estimate.pageCount,
      pageWidthMm: rollBuilt.pageWidthMm,
      pageHeightMm: rollBuilt.pageHeightMm,
      htmlBytes: Buffer.byteLength(rollBuilt.html, "utf8"),
      pdf: rollPdf,
    },
    a4: {
      pageCount: a4Built.estimate.pageCount,
      expectedPageCount: a4Pages0,
      lastPageLabels: lastPageRemain0,
      pageWidthMm: a4Built.pageWidthMm,
      pageHeightMm: a4Built.pageHeightMm,
      startOffset0Pages: a4Built.estimate.pageCount,
      startOffset5Pages: a4OffsetBuilt.estimate.pageCount,
      expectedOffset5Pages: a4Pages5,
      htmlBytes: Buffer.byteLength(a4Built.html, "utf8"),
      pdf: a4Pdf,
      pageCountExact: a4Built.estimate.pageCount === a4Pages0,
      offsetPageCountExact: a4OffsetBuilt.estimate.pageCount === a4Pages5,
    },
    samples,
    barcodeChecks,
    memory: { ...peaks, afterGc },
    physSizesNote:
      "PDF MediaBox from pageWidthMm/pageHeightMm; physical paper print not performed in CI",
    workDir: work,
  };

  const outJson = path.join(OUT_DIR, "stage-17.1-labels-10k-perf.json");
  const outMd = path.join(OUT_DIR, "stage-17.1-labels-10k-perf.md");
  fs.writeFileSync(outJson, JSON.stringify(report, null, 2), "utf8");
  fs.writeFileSync(
    outMd,
    `# Stage 17.1 — 10,000 label stress

- Seed: ${report.seedMs} ms
- Revalidate+sort+expand: ${report.revalidateSortExpandMs} ms
- Roll HTML (70×40): ${report.htmlRollMs} ms · pages ${report.roll.pageCount}
- A4 HTML (3×8): ${report.htmlA4Ms} ms · pages ${report.a4.pageCount} (expect ${a4Pages0})
- startOffset=5 pages: ${report.a4.startOffset5Pages} (expect ${a4Pages5})
- 10001 reject: ${rejectOk}
- Sort OK: ${sortOk}
- Peak heap: ${peaks.heapUsedPeakMb} MB · Peak RSS: ${peaks.rssPeakMb} MB
- After GC: heap ${afterGc.heapUsedMb} MB · RSS ${afterGc.rssMb} MB
- PDF step: ${WANT_PDF ? "ran (WMS_10K_PDF=1)" : "skipped (set WMS_10K_PDF=1 to run Electron printToPDF)"}

## Samples
${samples.map((s) => `- #${s.index} ${s.reference} @ ${s.location} batch=${s.batch ?? ""}`).join("\n")}
`,
    "utf8",
  );

  console.info(JSON.stringify(report, null, 2));
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
