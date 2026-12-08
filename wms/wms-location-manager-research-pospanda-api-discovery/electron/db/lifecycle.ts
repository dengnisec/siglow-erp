import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import {
  openDatabase,
  type SqliteDatabase,
} from "../../src/db/connection.js";

const globalKey = "__wmsSqliteDb__" as const;

type GlobalDbHolder = typeof globalThis & {
  [globalKey]?: SqliteDatabase;
  __wmsSqlitePath__?: string;
};

function holder(): GlobalDbHolder {
  return globalThis as GlobalDbHolder;
}

/**
 * Dev: <project>/data/wms-dev.sqlite
 * Production: <userData>/wms.sqlite
 */
export function resolveDatabasePath(): string {
  const isDev =
    process.env.WMS_ENV === "development" ||
    !app.isPackaged ||
    Boolean(process.env.VITE_DEV_SERVER_URL);

  if (process.env.WMS_DB_PATH) {
    return process.env.WMS_DB_PATH;
  }

  if (isDev) {
    const dir = path.join(process.cwd(), "data");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "wms-dev.sqlite");
  }

  return path.join(app.getPath("userData"), "wms.sqlite");
}

/**
 * Singleton connection for Electron main.
 * Survives accidental double-init during main-process reload in dev.
 */
export function initAppDatabase(): SqliteDatabase {
  const g = holder();
  const dbPath = resolveDatabasePath();

  if (g[globalKey] && g.__wmsSqlitePath__ === dbPath) {
    return g[globalKey]!;
  }

  if (g[globalKey]) {
    try {
      g[globalKey]!.close();
    } catch {
      // ignore close errors on path change
    }
  }

  const db = openDatabase(dbPath, { wal: true, busyTimeoutMs: 5000 });
  g[globalKey] = db;
  g.__wmsSqlitePath__ = dbPath;
  console.log(`[wms] database ready: ${dbPath}`);
  return db;
}

export function getAppDatabase(): SqliteDatabase {
  const g = holder();
  if (!g[globalKey]) {
    return initAppDatabase();
  }
  return g[globalKey]!;
}

export function closeAppDatabase(): void {
  const g = holder();
  if (g[globalKey]) {
    try {
      g[globalKey]!.close();
    } finally {
      delete g[globalKey];
      delete g.__wmsSqlitePath__;
    }
  }
}

export function getActiveDatabasePath(): string | undefined {
  return holder().__wmsSqlitePath__;
}
