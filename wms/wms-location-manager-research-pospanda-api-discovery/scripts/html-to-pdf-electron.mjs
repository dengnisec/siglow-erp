/**
 * Convert HTML → PDF via Electron printToPDF (same engine as production export).
 * Usage:
 *   electron scripts/html-to-pdf-electron.mjs <htmlPath> <pdfPath> <widthMm> <heightMm>
 */
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [htmlPath, pdfPath, widthMmRaw, heightMmRaw] = process.argv.slice(2);
if (!htmlPath || !pdfPath || !widthMmRaw || !heightMmRaw) {
  console.error(
    "Usage: electron scripts/html-to-pdf-electron.mjs <html> <pdf> <widthMm> <heightMm>",
  );
  process.exit(2);
}

const widthMm = Number(widthMmRaw);
const heightMm = Number(heightMmRaw);

function mmToMicrons(mm) {
  return Math.max(1, Math.round(mm * 1000));
}

app.whenReady().then(async () => {
  const t0 = Date.now();
  const win = new BrowserWindow({
    show: false,
    width: Math.max(400, Math.round(widthMm * (96 / 25.4))),
    height: Math.max(400, Math.round(heightMm * (96 / 25.4))),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
    },
  });
  const tmp = path.join(
    os.tmpdir(),
    `wms-10k-pdf-${Date.now()}-${process.pid}.html`,
  );
  try {
    fs.copyFileSync(htmlPath, tmp);
    await win.loadFile(tmp);
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: {
        width: mmToMicrons(widthMm),
        height: mmToMicrons(heightMm),
      },
      margins: { marginType: "none" },
    });
    if (!pdf || pdf.length === 0) {
      throw new Error("empty PDF");
    }
    const partial = `${pdfPath}.${process.pid}.partial`;
    fs.writeFileSync(partial, pdf);
    fs.renameSync(partial, pdfPath);
    console.log(
      JSON.stringify({
        ok: true,
        bytes: pdf.length,
        ms: Date.now() - t0,
        path: pdfPath,
      }),
    );
    app.exit(0);
  } catch (error) {
    console.error(String(error));
    app.exit(1);
  } finally {
    if (!win.isDestroyed()) win.close();
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
});
