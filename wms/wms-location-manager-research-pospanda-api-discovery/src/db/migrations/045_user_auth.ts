import { hashPassword } from "../../services/auth/passwordHash.js";
import type { Migration } from "./001_warehouses_locations.js";

/**
 * Desktop operator accounts + default superuser (admin/admin, must change password).
 */
export const migrations: Migration[] = [
  {
    id: "045_user_auth",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wms_users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL COLLATE NOCASE UNIQUE,
          password_hash TEXT NOT NULL,
          display_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('superuser', 'operator')),
          is_active INTEGER NOT NULL DEFAULT 1,
          must_change_password INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS ix_wms_users_role ON wms_users(role);
        CREATE INDEX IF NOT EXISTS ix_wms_users_active ON wms_users(is_active);
      `);

      const existing = db.prepare(`SELECT COUNT(*) AS c FROM wms_users`).get() as { c: number };
      if (Number(existing.c) === 0) {
        const ts = new Date().toISOString();
        db.prepare(
          `INSERT INTO wms_users (
             username, password_hash, display_name, role, is_active, must_change_password, created_at, updated_at
           ) VALUES (?, ?, ?, 'superuser', 1, 1, ?, ?)`,
        ).run("admin", hashPassword("admin"), "Administrator", ts, ts);
      }
    },
  },
];
