import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 18.2: advanced audit anomalies, integration traceability foundations,
 * correction relations, product archive fields, keyset-friendly indexes.
 */
export const migrations: Migration[] = [
  {
    id: "024_inventory_audit_advanced_integration",
    up(db) {
      db.exec(`
        -- Product archive extras (is_active/archived_at already from 013)
        ALTER TABLE products ADD COLUMN archived_by TEXT;
        ALTER TABLE products ADD COLUMN archive_reason TEXT;

        CREATE TABLE IF NOT EXISTS inventory_transaction_relations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          from_transaction_id INTEGER NOT NULL,
          to_transaction_id INTEGER NOT NULL,
          relation_type TEXT NOT NULL,
          created_by TEXT,
          created_at TEXT NOT NULL,
          CHECK (relation_type IN ('corrects', 'reverses', 'replaced_by', 'related_to')),
          CHECK (from_transaction_id <> to_transaction_id),
          FOREIGN KEY (from_transaction_id) REFERENCES inventory_transactions(id),
          FOREIGN KEY (to_transaction_id) REFERENCES inventory_transactions(id)
        );
        CREATE INDEX IF NOT EXISTS ix_inv_tx_rel_from
          ON inventory_transaction_relations(from_transaction_id);
        CREATE INDEX IF NOT EXISTS ix_inv_tx_rel_to
          ON inventory_transaction_relations(to_transaction_id);
        CREATE UNIQUE INDEX IF NOT EXISTS ux_inv_tx_rel_reverses
          ON inventory_transaction_relations(from_transaction_id)
          WHERE relation_type = 'reverses';

        CREATE TABLE IF NOT EXISTS integration_sources (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_code TEXT NOT NULL UNIQUE,
          source_name TEXT NOT NULL,
          source_type TEXT NOT NULL,
          connection_mode TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (source_type IN ('erp','marketplace','customer_portal','manual_import','other')),
          CHECK (connection_mode IN ('api','folder','csv','xlsx','database_readonly','mock')),
          CHECK (is_active IN (0, 1))
        );

        CREATE TABLE IF NOT EXISTS integration_job_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS integration_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_no TEXT NOT NULL UNIQUE,
          source_id INTEGER NOT NULL,
          direction TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          trigger_type TEXT NOT NULL,
          status TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT,
          received_count INTEGER NOT NULL DEFAULT 0,
          created_count INTEGER NOT NULL DEFAULT 0,
          updated_count INTEGER NOT NULL DEFAULT 0,
          unchanged_count INTEGER NOT NULL DEFAULT 0,
          ignored_count INTEGER NOT NULL DEFAULT 0,
          conflict_count INTEGER NOT NULL DEFAULT 0,
          failed_count INTEGER NOT NULL DEFAULT 0,
          payload_hash TEXT,
          error_summary TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          CHECK (direction IN ('inbound','outbound')),
          CHECK (status IN ('queued','running','completed','completed_with_errors','failed','cancelled')),
          CHECK (trigger_type IN ('manual','scheduled','api','folder','retry','system')),
          FOREIGN KEY (source_id) REFERENCES integration_sources(id)
        );
        CREATE INDEX IF NOT EXISTS ix_integration_jobs_source_started
          ON integration_jobs(source_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS ix_integration_jobs_status_started
          ON integration_jobs(status, started_at DESC);

        CREATE TABLE IF NOT EXISTS external_entity_links (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_id INTEGER NOT NULL,
          external_entity_type TEXT NOT NULL,
          external_entity_id TEXT NOT NULL,
          external_ref TEXT,
          external_line_id TEXT,
          external_revision TEXT,
          external_status TEXT,
          wms_entity_type TEXT,
          wms_entity_id INTEGER,
          wms_line_id INTEGER,
          payload_hash TEXT,
          sync_status TEXT NOT NULL,
          first_synced_at TEXT NOT NULL,
          last_synced_at TEXT NOT NULL,
          last_job_id INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (sync_status IN ('created','updated','unchanged','ignored','conflict','failed','cancelled')),
          FOREIGN KEY (source_id) REFERENCES integration_sources(id),
          FOREIGN KEY (last_job_id) REFERENCES integration_jobs(id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_external_entity_doc
          ON external_entity_links(
            source_id, external_entity_type, external_entity_id
          )
          WHERE ifnull(external_line_id, '') = '';
        CREATE UNIQUE INDEX IF NOT EXISTS ux_external_entity_line
          ON external_entity_links(
            source_id, external_entity_type, external_entity_id, ifnull(external_line_id, '')
          )
          WHERE ifnull(external_line_id, '') <> '';
        CREATE INDEX IF NOT EXISTS ix_external_links_ref
          ON external_entity_links(external_ref);
        CREATE INDEX IF NOT EXISTS ix_external_links_wms
          ON external_entity_links(wms_entity_type, wms_entity_id);
        CREATE INDEX IF NOT EXISTS ix_external_links_sync
          ON external_entity_links(sync_status, last_synced_at DESC);

        CREATE TABLE IF NOT EXISTS integration_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          integration_job_id INTEGER NOT NULL,
          source_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          external_entity_type TEXT,
          external_entity_id TEXT,
          external_ref TEXT,
          external_line_id TEXT,
          wms_entity_type TEXT,
          wms_entity_id INTEGER,
          wms_line_id INTEGER,
          status TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'info',
          message TEXT,
          payload_hash TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          CHECK (severity IN ('info','warning','error','critical')),
          FOREIGN KEY (integration_job_id) REFERENCES integration_jobs(id),
          FOREIGN KEY (source_id) REFERENCES integration_sources(id)
        );
        CREATE INDEX IF NOT EXISTS ix_integration_events_job
          ON integration_events(integration_job_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ix_integration_events_ref
          ON integration_events(external_ref);

        CREATE TABLE IF NOT EXISTS integration_writeback_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS integration_writebacks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          writeback_no TEXT NOT NULL UNIQUE,
          source_id INTEGER NOT NULL,
          integration_job_id INTEGER,
          external_entity_type TEXT NOT NULL,
          external_entity_id TEXT NOT NULL,
          external_ref TEXT,
          external_line_id TEXT,
          wms_entity_type TEXT,
          wms_entity_id INTEGER,
          event_type TEXT NOT NULL,
          status TEXT NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          payload_hash TEXT,
          last_attempt_at TEXT,
          next_retry_at TEXT,
          acknowledged_at TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (status IN ('pending','sending','success','failed','retrying','dead_letter','cancelled')),
          FOREIGN KEY (source_id) REFERENCES integration_sources(id),
          FOREIGN KEY (integration_job_id) REFERENCES integration_jobs(id)
        );
        CREATE INDEX IF NOT EXISTS ix_writebacks_status_retry
          ON integration_writebacks(status, next_retry_at);
        CREATE INDEX IF NOT EXISTS ix_writebacks_external_ref
          ON integration_writebacks(external_ref);

        CREATE TABLE IF NOT EXISTS audit_scan_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS audit_scan_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          scan_no TEXT NOT NULL UNIQUE,
          scan_type TEXT NOT NULL,
          scope_type TEXT NOT NULL DEFAULT 'all',
          scope_id TEXT,
          status TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT,
          scanned_count INTEGER NOT NULL DEFAULT 0,
          anomaly_count INTEGER NOT NULL DEFAULT 0,
          error_count INTEGER NOT NULL DEFAULT 0,
          last_transaction_id INTEGER,
          cancel_requested INTEGER NOT NULL DEFAULT 0,
          created_by TEXT,
          created_at TEXT NOT NULL,
          CHECK (scan_type IN ('incremental','full','relationship','source','integration')),
          CHECK (status IN ('queued','running','completed','failed','cancelled')),
          CHECK (cancel_requested IN (0, 1))
        );

        CREATE TABLE IF NOT EXISTS audit_anomalies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          scan_run_id INTEGER,
          anomaly_type TEXT NOT NULL,
          severity TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          entity_type TEXT,
          entity_id INTEGER,
          product_id INTEGER,
          warehouse_id INTEGER,
          location_id INTEGER,
          batch_no TEXT,
          transaction_id INTEGER,
          source_type TEXT,
          source_id INTEGER,
          source_ref TEXT,
          integration_source_id INTEGER,
          external_ref TEXT,
          detected_at TEXT NOT NULL,
          first_detected_at TEXT NOT NULL,
          last_detected_at TEXT NOT NULL,
          details_json TEXT,
          recommended_action TEXT,
          resolved_at TEXT,
          resolution_note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (severity IN ('info','warning','error','critical')),
          CHECK (status IN ('open','acknowledged','resolved','ignored')),
          FOREIGN KEY (scan_run_id) REFERENCES audit_scan_runs(id)
        );
        CREATE INDEX IF NOT EXISTS ix_audit_anomalies_status_sev
          ON audit_anomalies(status, severity, detected_at DESC);
        CREATE INDEX IF NOT EXISTS ix_audit_anomalies_type
          ON audit_anomalies(anomaly_type, detected_at DESC);
        CREATE INDEX IF NOT EXISTS ix_audit_anomalies_product_loc
          ON audit_anomalies(product_id, location_id, detected_at DESC);
        CREATE INDEX IF NOT EXISTS ix_audit_anomalies_tx
          ON audit_anomalies(transaction_id);

        -- Keyset-friendly composite indexes for inventory transactions
        CREATE INDEX IF NOT EXISTS ix_inventory_tx_created_id_desc
          ON inventory_transactions(created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS ix_inventory_tx_type_created
          ON inventory_transactions(transaction_type, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS ix_inventory_tx_wh_created
          ON inventory_transactions(warehouse_id, created_at DESC, id DESC);
      `);
    },
  },
];
