import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 20.0: Inventory Aging & Slow-Moving Analysis core schema.
 *
 * Append-only. Does not alter on_hand, revision, reservations, or shipped_quantity.
 * Aging layers track receipt-origin quantities separately from product_locations.
 */
export const migrations: Migration[] = [
  {
    id: "034_inventory_aging_core",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- Sequences
        ----------------------------------------------------------------
        CREATE TABLE inventory_aging_layer_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE inventory_aging_rebuild_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ----------------------------------------------------------------
        -- Configurable age buckets (days inclusive; max_days NULL = open end)
        ----------------------------------------------------------------
        CREATE TABLE inventory_aging_bucket_config (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          label_zh TEXT NOT NULL,
          label_it TEXT NOT NULL,
          min_days INTEGER NOT NULL CHECK (min_days >= 0),
          max_days INTEGER,
          sort_order INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (max_days IS NULL OR max_days >= min_days)
        );

        INSERT INTO inventory_aging_bucket_config
          (code, label_zh, label_it, min_days, max_days, sort_order, active, created_at, updated_at)
        VALUES
          ('0_30', '0–30天', '0–30 giorni', 0, 30, 10, 1, datetime('now'), datetime('now')),
          ('31_60', '31–60天', '31–60 giorni', 31, 60, 20, 1, datetime('now'), datetime('now')),
          ('61_90', '61–90天', '61–90 giorni', 61, 90, 30, 1, datetime('now'), datetime('now')),
          ('91_180', '91–180天', '91–180 giorni', 91, 180, 40, 1, datetime('now'), datetime('now')),
          ('181_365', '181–365天', '181–365 giorni', 181, 365, 50, 1, datetime('now'), datetime('now')),
          ('365_PLUS', '365天以上', 'Oltre 365 giorni', 366, NULL, 60, 1, datetime('now'), datetime('now'));

        ----------------------------------------------------------------
        -- Slow-moving / dead-stock rule definitions (classification codes)
        ----------------------------------------------------------------
        CREATE TABLE inventory_aging_slow_moving_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          rule_kind TEXT NOT NULL
            CHECK (rule_kind IN (
              'NO_OUTBOUND_DAYS',
              'NO_MOVEMENT_DAYS',
              'AGE_DAYS',
              'HIGH_QUANTITY'
            )),
          threshold_days INTEGER,
          threshold_quantity INTEGER,
          label_zh TEXT NOT NULL,
          label_it TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        INSERT INTO inventory_aging_slow_moving_rules
          (code, rule_kind, threshold_days, threshold_quantity, label_zh, label_it, active, sort_order, created_at, updated_at)
        VALUES
          ('NO_OUTBOUND_30_DAYS', 'NO_OUTBOUND_DAYS', 30, NULL, '30天无出库', 'Nessuna uscita 30g', 1, 10, datetime('now'), datetime('now')),
          ('NO_OUTBOUND_60_DAYS', 'NO_OUTBOUND_DAYS', 60, NULL, '60天无出库', 'Nessuna uscita 60g', 1, 20, datetime('now'), datetime('now')),
          ('NO_OUTBOUND_90_DAYS', 'NO_OUTBOUND_DAYS', 90, NULL, '90天无出库', 'Nessuna uscita 90g', 1, 30, datetime('now'), datetime('now')),
          ('NO_OUTBOUND_180_DAYS', 'NO_OUTBOUND_DAYS', 180, NULL, '180天无出库', 'Nessuna uscita 180g', 1, 40, datetime('now'), datetime('now')),
          ('NO_MOVEMENT_365_DAYS', 'NO_MOVEMENT_DAYS', 365, NULL, '365天无移动', 'Nessun movimento 365g', 1, 50, datetime('now'), datetime('now'));

        ----------------------------------------------------------------
        -- Inventory Aging Layer (receipt / age strata)
        ----------------------------------------------------------------
        CREATE TABLE inventory_aging_layers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          layer_no TEXT NOT NULL UNIQUE,
          inventory_relation_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          batch_no TEXT,
          source_type TEXT NOT NULL
            CHECK (source_type IN (
              'RECEIVING',
              'INITIAL_INVENTORY',
              'INVENTORY_ADJUSTMENT',
              'INVENTORY_TRANSFER',
              'RETURN',
              'REVERSAL',
              'BATCH_RECEIPT',
              'INVENTORY_TRANSACTION',
              'AGING_SOURCE_UNKNOWN'
            )),
          source_id TEXT,
          source_transaction_id INTEGER,
          received_at TEXT,
          original_quantity INTEGER NOT NULL CHECK (original_quantity >= 0),
          remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity >= 0),
          unit_cost REAL,
          expiry_date TEXT,
          consume_strategy TEXT NOT NULL DEFAULT 'FIFO'
            CHECK (consume_strategy IN ('FIFO', 'FEFO')),
          rebuild_run_id INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (source_transaction_id) REFERENCES inventory_transactions(id),
          CHECK (remaining_quantity <= original_quantity)
        );

        CREATE INDEX ix_aging_layers_relation
          ON inventory_aging_layers(inventory_relation_id, remaining_quantity);
        CREATE INDEX ix_aging_layers_product_loc
          ON inventory_aging_layers(product_id, location_id, batch_no);
        CREATE INDEX ix_aging_layers_warehouse
          ON inventory_aging_layers(warehouse_id, remaining_quantity);
        CREATE INDEX ix_aging_layers_received
          ON inventory_aging_layers(received_at);
        CREATE INDEX ix_aging_layers_expiry
          ON inventory_aging_layers(expiry_date);
        CREATE INDEX ix_aging_layers_source_tx
          ON inventory_aging_layers(source_transaction_id);

        ----------------------------------------------------------------
        -- Layer consumption audit (outbound / transfer_out / decrease)
        ----------------------------------------------------------------
        CREATE TABLE inventory_aging_layer_consumptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          layer_id INTEGER NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          inventory_transaction_id INTEGER,
          source_type TEXT NOT NULL,
          source_id TEXT,
          correlation_id TEXT,
          consume_strategy TEXT NOT NULL CHECK (consume_strategy IN ('FIFO', 'FEFO')),
          created_at TEXT NOT NULL,
          FOREIGN KEY (layer_id) REFERENCES inventory_aging_layers(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          FOREIGN KEY (inventory_transaction_id) REFERENCES inventory_transactions(id)
        );

        CREATE UNIQUE INDEX ux_aging_consumptions_tx_layer
          ON inventory_aging_layer_consumptions(inventory_transaction_id, layer_id)
          WHERE inventory_transaction_id IS NOT NULL;
        CREATE INDEX ix_aging_consumptions_relation
          ON inventory_aging_layer_consumptions(inventory_relation_id, created_at);
        CREATE INDEX ix_aging_consumptions_correlation
          ON inventory_aging_layer_consumptions(correlation_id);

        ----------------------------------------------------------------
        -- Rebuild runs + checkpoints
        ----------------------------------------------------------------
        CREATE TABLE inventory_aging_rebuild_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL UNIQUE,
          mode TEXT NOT NULL CHECK (mode IN ('dry-run', 'preview', 'commit')),
          status TEXT NOT NULL
            CHECK (status IN (
              'pending', 'running', 'paused', 'completed', 'failed', 'cancelled'
            )),
          scope_json TEXT,
          checkpoint_relation_id INTEGER,
          relations_total INTEGER NOT NULL DEFAULT 0,
          relations_done INTEGER NOT NULL DEFAULT 0,
          layers_created INTEGER NOT NULL DEFAULT 0,
          layers_unknown INTEGER NOT NULL DEFAULT 0,
          mismatches INTEGER NOT NULL DEFAULT 0,
          preview_json TEXT,
          error_message TEXT,
          actor TEXT,
          started_at TEXT,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE inventory_aging_rebuild_checkpoints (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('done', 'skipped', 'error')),
          layers_created INTEGER NOT NULL DEFAULT 0,
          on_hand INTEGER NOT NULL DEFAULT 0,
          layered_remaining INTEGER NOT NULL DEFAULT 0,
          detail_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES inventory_aging_rebuild_runs(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          UNIQUE (run_id, inventory_relation_id)
        );

        CREATE INDEX ix_aging_rebuild_checkpoints_run
          ON inventory_aging_rebuild_checkpoints(run_id, inventory_relation_id);
      `);
    },
  },
];
