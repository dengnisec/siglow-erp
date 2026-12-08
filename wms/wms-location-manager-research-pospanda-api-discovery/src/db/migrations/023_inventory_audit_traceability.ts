import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 18.1: inventory audit / traceability columns + indexes + txn sequences.
 * Append-only; historical rows keep NULLs for new columns.
 */
export const migrations: Migration[] = [
  {
    id: "023_inventory_audit_traceability",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS inventory_transaction_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ALTER TABLE inventory_transactions ADD COLUMN transaction_no TEXT;
        ALTER TABLE inventory_transactions ADD COLUMN transaction_type TEXT;
        ALTER TABLE inventory_transactions ADD COLUMN warehouse_id INTEGER;
        ALTER TABLE inventory_transactions ADD COLUMN quantity_before INTEGER;
        ALTER TABLE inventory_transactions ADD COLUMN revision_before INTEGER;
        ALTER TABLE inventory_transactions ADD COLUMN revision_after INTEGER;
        ALTER TABLE inventory_transactions ADD COLUMN source_id INTEGER;
        ALTER TABLE inventory_transactions ADD COLUMN source_line_id INTEGER;
        ALTER TABLE inventory_transactions ADD COLUMN correlation_id TEXT;
        ALTER TABLE inventory_transactions ADD COLUMN operator_id TEXT;
        ALTER TABLE inventory_transactions ADD COLUMN operator_name_snapshot TEXT;
        ALTER TABLE inventory_transactions ADD COLUMN device_ref TEXT;
        ALTER TABLE inventory_transactions ADD COLUMN reason TEXT;

        CREATE UNIQUE INDEX IF NOT EXISTS ux_inventory_transactions_no
          ON inventory_transactions(transaction_no)
          WHERE transaction_no IS NOT NULL;

        CREATE INDEX IF NOT EXISTS ix_inventory_tx_type
          ON inventory_transactions(transaction_type);

        CREATE INDEX IF NOT EXISTS ix_inventory_tx_correlation
          ON inventory_transactions(correlation_id);

        CREATE INDEX IF NOT EXISTS ix_inventory_tx_source_id
          ON inventory_transactions(source_type, source_id);

        CREATE INDEX IF NOT EXISTS ix_inventory_tx_operator
          ON inventory_transactions(operator_id);

        CREATE INDEX IF NOT EXISTS ix_inventory_tx_warehouse
          ON inventory_transactions(warehouse_id);

        CREATE INDEX IF NOT EXISTS ix_inventory_tx_rel_timeline
          ON inventory_transactions(
            product_id,
            location_id,
            ifnull(batch_no, ''),
            created_at,
            id
          );

        CREATE INDEX IF NOT EXISTS ix_inventory_tx_created_id
          ON inventory_transactions(created_at DESC, id DESC);
      `);
    },
  },
];
