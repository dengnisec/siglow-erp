import Database from "better-sqlite3";
import { migrate } from "./migrate.js";

export type SqliteDatabase = Database.Database;

export interface OpenDatabaseOptions {
  /** When true (default), runs pending migrations after open. */
  migrate?: boolean;
  /**
   * Apply WAL + busy_timeout. Defaults to true for file databases,
   * false for `:memory:` (tests).
   */
  wal?: boolean;
  busyTimeoutMs?: number;
}

/**
 * Opens a SQLite database with foreign_keys enabled.
 * File DBs also get WAL + busy_timeout unless disabled.
 */
export function openDatabase(
  path: string,
  options: OpenDatabaseOptions = {},
): SqliteDatabase {
  const db = new Database(path);
  db.pragma("foreign_keys = ON");

  const foreignKeys = db.pragma("foreign_keys", { simple: true });
  if (foreignKeys !== 1) {
    db.close();
    throw new Error("Failed to enable SQLite foreign_keys");
  }

  const isMemory = path === ":memory:";
  const useWal = options.wal ?? !isMemory;
  if (useWal) {
    db.pragma("journal_mode = WAL");
    db.pragma(`busy_timeout = ${options.busyTimeoutMs ?? 5000}`);
  }

  if (options.migrate !== false) {
    migrate(db);
  }

  return db;
}

/** In-memory DB for unit tests — no WAL file side effects. */
export function openMemoryDatabase(
  options: OpenDatabaseOptions = {},
): SqliteDatabase {
  return openDatabase(":memory:", {
    ...options,
    wal: options.wal ?? false,
  });
}
