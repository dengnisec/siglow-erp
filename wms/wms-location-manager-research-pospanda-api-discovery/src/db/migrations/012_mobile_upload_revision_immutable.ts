import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.4: Immutable upload revisions + session_id lookup indexes.
 * Compatible with existing Stage 16.3 databases.
 */
export const migrations: Migration[] = [
  {
    id: "012_mobile_upload_revision_immutable",
    up(db) {
      const cols = db
        .prepare(`PRAGMA table_info(mobile_count_uploads)`)
        .all() as Array<{ name: string }>;
      const names = new Set(cols.map((c) => c.name));

      if (!names.has("previous_upload_id")) {
        db.exec(`
          ALTER TABLE mobile_count_uploads
            ADD COLUMN previous_upload_id INTEGER
              REFERENCES mobile_count_uploads(id);
        `);
      }

      db.exec(`
        CREATE INDEX IF NOT EXISTS ix_mobile_uploads_session_id
          ON mobile_count_uploads(device_id, mobile_session_id, mobile_revision);

        CREATE INDEX IF NOT EXISTS ix_mobile_uploads_previous
          ON mobile_count_uploads(previous_upload_id);
      `);
    },
  },
];
