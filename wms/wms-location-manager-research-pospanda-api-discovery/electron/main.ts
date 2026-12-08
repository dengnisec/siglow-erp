/**
 * Electron main process — Stage 4 wires SQLite + IPC securely.
 * Stage 16.3 starts optional mobile LAN API when enabled.
 */
import { app, BrowserWindow } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupApplicationMenu } from "./appMenu.js";
import { initMainAppLanguageFromSystem } from "./appLanguage.js";
import {
  closeAppDatabase,
  getActiveDatabasePath,
  getAppDatabase,
  initAppDatabase,
} from "./db/lifecycle.js";
import { registerIpcHandlers } from "./ipc/handlers.js";
import { getMobileHttpServer } from "../src/services/mobile/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Avoid crash dialog when parent terminal/pipe closes while Electron still logs. */
function ignoreBrokenPipe(err: NodeJS.ErrnoException): void {
  if (err?.code === "EPIPE") return;
  throw err;
}
process.stdout?.on?.("error", ignoreBrokenPipe);
process.stderr?.on?.("error", ignoreBrokenPipe);
process.on("uncaughtException", (err: NodeJS.ErrnoException) => {
  if (err?.code === "EPIPE") return;
  console.error("[wms] uncaughtException:", err);
});

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.whenReady().then(() => {
  try {
    (globalThis as { __wmsElectronAppVersion__?: string }).__wmsElectronAppVersion__ =
      app.getVersion();
    initAppDatabase();
    registerIpcHandlers();
    // Menu may briefly use OS-locale language until Renderer syncs saved preference.
    initMainAppLanguageFromSystem();
    setupApplicationMenu();
    console.log(
      `[wms] using database at ${getActiveDatabasePath() ?? "(unknown)"}`,
    );
    void getMobileHttpServer(getAppDatabase())
      .startIfEnabled()
      .then((status) => {
        if (status.running) {
          console.log(
            `[mobile-api] ready: ${status.serverUrls.join(", ")}`,
          );
        }
      })
      .catch((err) => {
        console.error("[mobile-api] failed to start:", err);
      });
    createWindow();
  } catch (error) {
    console.error("[wms] failed to start:", error);
    app.quit();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  const server = getMobileHttpServer(getAppDatabase());
  void server.stop();
  closeAppDatabase();
});
