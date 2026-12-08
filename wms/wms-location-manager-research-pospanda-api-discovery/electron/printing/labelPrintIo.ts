/**
 * Electron-only print / PDF helpers. Not imported by Renderer.
 */
import { app, BrowserWindow, dialog } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ValidationError } from "../../src/db/validation.js";
import { filterPdf, nativeT } from "../nativeUiText.js";

const PRINT_DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

export async function exportHtmlToPdfFile(options: {
  html: string;
  pageWidthMm: number;
  pageHeightMm: number;
  defaultFileName: string;
  dialogTitle?: string;
}): Promise<{ cancelled: true } | { cancelled: false; bytesWritten: number }> {
  const save = await dialog.showSaveDialog({
    title: options.dialogTitle ?? nativeT("electron.dialog.exportPdf"),
    defaultPath: sanitizeFileName(options.defaultFileName),
    filters: [filterPdf()],
  });
  if (save.canceled || !save.filePath) {
    return { cancelled: true };
  }

  const pdf = await renderHtmlToPdfBuffer(
    options.html,
    options.pageWidthMm,
    options.pageHeightMm,
  );
  // Write via temp then rename so a failed write cannot leave a corrupt target.
  const target = save.filePath;
  const tmp = `${target}.${process.pid}.${Date.now()}.partial`;
  try {
    fs.writeFileSync(tmp, pdf);
    fs.renameSync(tmp, target);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw error;
  }
  return { cancelled: false, bytesWritten: pdf.byteLength };
}

/** Headless PDF write for stress/scripts (no save dialog). */
export async function writeHtmlToPdfPath(options: {
  html: string;
  pageWidthMm: number;
  pageHeightMm: number;
  filePath: string;
}): Promise<{ bytesWritten: number }> {
  const pdf = await renderHtmlToPdfBuffer(
    options.html,
    options.pageWidthMm,
    options.pageHeightMm,
  );
  const target = options.filePath;
  const tmp = `${target}.${process.pid}.${Date.now()}.partial`;
  try {
    fs.writeFileSync(tmp, pdf);
    fs.renameSync(tmp, target);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw error;
  }
  return { bytesWritten: pdf.byteLength };
}

export async function printHtmlDocument(options: {
  html: string;
  pageWidthMm: number;
  pageHeightMm: number;
}): Promise<{ cancelled: boolean }> {
  const parent =
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const widthPx = Math.max(
    320,
    Math.round(options.pageWidthMm * (96 / 25.4)),
  );
  const heightPx = Math.max(
    200,
    Math.round(options.pageHeightMm * (96 / 25.4)),
  );

  const win = new BrowserWindow({
    ...(parent ? { parent } : {}),
    show: false,
    width: widthPx,
    height: heightPx,
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
    },
  });

  const tmpPath = path.join(
    app.getPath("temp") || os.tmpdir(),
    `wms-label-print-${Date.now()}-${process.pid}.html`,
  );

  try {
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => {
      event.preventDefault();
    });

    // File URL lays out more reliably than data: URLs on Windows (avoids empty page size).
    fs.writeFileSync(tmpPath, options.html, "utf8");
    await win.loadFile(tmpPath);

    // Hidden windows often report empty printable metrics; show inactive so Chromium sizes the page.
    win.setMenuBarVisibility(false);
    win.showInactive();
    await delay(150);

    const pageSize = {
      width: mmToMicrons(options.pageWidthMm),
      height: mmToMicrons(options.pageHeightMm),
    };

    const result = await Promise.race([
      new Promise<{ cancelled: boolean }>((resolve, reject) => {
        try {
          // Explicit pageSize avoids Electron/Chromium "page size is empty" hang on Windows.
          win.webContents.print(
            {
              silent: false,
              printBackground: true,
              margins: { marginType: "none" },
              pageSize,
            },
            (success, failureReason) => {
              if (success) {
                resolve({ cancelled: false });
                return;
              }
              const reason = failureReason ?? "";
              if (/cancel/i.test(reason) || reason === "") {
                resolve({ cancelled: true });
                return;
              }
              reject(
                new ValidationError(
                  nativeT("print.errors.printFailedWithDetail", {
                    detail: reason,
                  }),
                ),
              );
            },
          );
        } catch (error) {
          reject(error);
        }
      }),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new ValidationError(nativeT("print.errors.systemPrintTimeout")));
        }, PRINT_DIALOG_TIMEOUT_MS);
      }),
    ]);

    return result;
  } finally {
    if (!win.isDestroyed()) {
      win.close();
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
  }
}

async function renderHtmlToPdfBuffer(
  html: string,
  pageWidthMm: number,
  pageHeightMm: number,
): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    width: Math.max(400, Math.round(pageWidthMm * (96 / 25.4))),
    height: Math.max(400, Math.round(pageHeightMm * (96 / 25.4))),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
    },
  });
  const tmpPath = path.join(
    app.getPath("temp") || os.tmpdir(),
    `wms-label-pdf-${Date.now()}-${process.pid}.html`,
  );
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => {
      event.preventDefault();
    });
    fs.writeFileSync(tmpPath, html, "utf8");
    await win.loadFile(tmpPath);
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: {
        width: mmToMicrons(pageWidthMm),
        height: mmToMicrons(pageHeightMm),
      },
      margins: { marginType: "none" },
    });
    if (!pdf || pdf.length === 0) {
      throw new ValidationError(nativeT("print.errors.pdfGenerationFailed"));
    }
    return pdf;
  } finally {
    if (!win.isDestroyed()) {
      win.close();
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
  }
}

function mmToMicrons(mm: number): number {
  return Math.max(1, Math.round(mm * 1000));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function sanitizeFileName(name: string): string {
  let base = path.basename(name);
  // Strip path-illegal and ASCII control characters without control-char regex literals.
  base = Array.from(base)
    .map((ch) => {
      const code = ch.charCodeAt(0);
      if (code < 32 || '<>:"/\\|?*'.includes(ch)) return "_";
      return ch;
    })
    .join("");
  return base.endsWith(".pdf") ? base : `${base}.pdf`;
}
