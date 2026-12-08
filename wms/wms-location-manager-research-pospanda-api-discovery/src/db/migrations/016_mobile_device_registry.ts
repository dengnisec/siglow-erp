import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.6: mobile device registry + audit log.
 */
export const migrations: Migration[] = [
  {
    id: "016_mobile_device_registry",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS mobile_devices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id TEXT NOT NULL UNIQUE,
          device_name TEXT,
          last_app_version TEXT,
          last_android_version TEXT,
          last_seen_at TEXT,
          last_catalog_version TEXT,
          last_upload_at TEXT,
          current_assignment_id INTEGER,
          token_ok INTEGER,
          status TEXT NOT NULL,
          notes TEXT,
          allow_use INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ix_mobile_devices_status
          ON mobile_devices(status);
        CREATE INDEX IF NOT EXISTS ix_mobile_devices_last_seen
          ON mobile_devices(last_seen_at);

        CREATE TABLE IF NOT EXISTS mobile_device_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id TEXT NOT NULL,
          action TEXT NOT NULL,
          operator_name TEXT,
          note TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ix_mobile_device_audit_device
          ON mobile_device_audit(device_id);
      `);
    },
  },
];
