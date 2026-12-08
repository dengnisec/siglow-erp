import type { Migration } from "./001_warehouses_locations.js";

export const migrations: Migration[] = [
  {
    id: "048_erp_cloud_sync_outbox",
    up(db) {
      db.exec(`
        CREATE TABLE wms_cloud_sync_outbox (
          upload_uuid TEXT PRIMARY KEY NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced')),
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT NOT NULL,
          last_error TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          synced_at TEXT
        );
        CREATE INDEX ix_wms_cloud_sync_pending
          ON wms_cloud_sync_outbox(status, next_attempt_at);
      `);
    },
  },
];
