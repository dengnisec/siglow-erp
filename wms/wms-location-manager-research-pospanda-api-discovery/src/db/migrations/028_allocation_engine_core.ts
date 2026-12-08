import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.2: explainable allocation/reservation engine core schema.
 *
 * Append-only additions on top of the existing inventory model — never touches
 * on_hand quantity or product_locations.revision (those remain exclusively owned by
 * InventoryService). `inventory_relation_id` throughout this stage always refers to
 * `product_locations.id`.
 *
 * Inventory enrichment columns are nullable/defaulted so existing rows are unaffected:
 *   - product_locations.received_at / expiry_date: optional FIFO/FEFO inputs.
 *   - locations.picking_priority / location_role: optional zone classification used
 *     purely for allocation eligibility + ranking, never for capacity/physical modeling.
 *
 * Never edits migrations 007/025/026/027.
 */
export const migrations: Migration[] = [
  {
    id: "028_allocation_engine_core",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- Inventory enrichment (nullable / defaulted — no on_hand changes)
        ----------------------------------------------------------------
        ALTER TABLE product_locations ADD COLUMN received_at TEXT;
        ALTER TABLE product_locations ADD COLUMN expiry_date TEXT;

        ALTER TABLE locations ADD COLUMN picking_priority INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE locations ADD COLUMN location_role TEXT NOT NULL DEFAULT 'storage'
          CHECK (location_role IN (
            'storage', 'picking', 'receiving', 'quality_control', 'quarantine',
            'damaged', 'returns', 'blocked', 'non_pickable'
          ));

        CREATE INDEX ix_product_locations_product_expiry
          ON product_locations(product_id, expiry_date);
        CREATE INDEX ix_product_locations_product_received
          ON product_locations(product_id, received_at);
        CREATE INDEX ix_locations_role ON locations(location_role);

        ----------------------------------------------------------------
        -- Sequences (day-scoped, same pattern as existing order/tx sequences)
        ----------------------------------------------------------------
        CREATE TABLE inventory_reservation_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE outbound_allocation_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE outbound_allocation_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ----------------------------------------------------------------
        -- outbound_allocation_runs: one row per commit/manual/reallocate attempt.
        -- Preview never writes here — only actual commits (including shortage
        -- outcomes, for audit/explainability).
        ----------------------------------------------------------------
        CREATE TABLE outbound_allocation_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL,
          order_id INTEGER NOT NULL,
          strategy_code TEXT NOT NULL
            CHECK (strategy_code IN ('FIFO', 'FEFO', 'MIN_SPLIT', 'LOCATION_PRIORITY', 'MANUAL', 'COMPOSITE')),
          status TEXT NOT NULL
            CHECK (status IN ('completed', 'partial', 'shortage', 'failed', 'released')),
          allow_partial INTEGER NOT NULL DEFAULT 0 CHECK (allow_partial IN (0, 1)),
          requested_quantity_total INTEGER NOT NULL DEFAULT 0,
          allocated_quantity_total INTEGER NOT NULL DEFAULT 0,
          shortage_quantity_total INTEGER NOT NULL DEFAULT 0,
          previous_run_id INTEGER,
          actor TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          FOREIGN KEY (order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (previous_run_id) REFERENCES outbound_allocation_runs(id)
        );
        CREATE UNIQUE INDEX ux_outbound_allocation_runs_run_no ON outbound_allocation_runs(run_no);
        CREATE INDEX ix_outbound_allocation_runs_order ON outbound_allocation_runs(order_id, created_at DESC, id DESC);
        CREATE INDEX ix_outbound_allocation_runs_created_at ON outbound_allocation_runs(created_at DESC, id DESC);

        ----------------------------------------------------------------
        -- outbound_allocation_candidates: every candidate considered by a run
        -- (selected or rejected) — the explainability record for the UI.
        ----------------------------------------------------------------
        CREATE TABLE outbound_allocation_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          order_line_id INTEGER NOT NULL,
          inventory_relation_id INTEGER,
          product_id INTEGER NOT NULL,
          location_id INTEGER,
          batch_no TEXT,
          available_quantity INTEGER NOT NULL DEFAULT 0,
          candidate_rank INTEGER,
          selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
          allocated_quantity INTEGER NOT NULL DEFAULT 0,
          rejection_reason TEXT,
          explanation_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES outbound_allocation_runs(id),
          FOREIGN KEY (order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id)
        );
        CREATE INDEX ix_outbound_allocation_candidates_run_line
          ON outbound_allocation_candidates(run_id, order_line_id);

        ----------------------------------------------------------------
        -- inventory_reservations: the only thing that reduces "available".
        -- Never touches product_locations.quantity or revision.
        ----------------------------------------------------------------
        CREATE TABLE inventory_reservations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reservation_no TEXT NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          order_id INTEGER NOT NULL,
          order_line_id INTEGER NOT NULL,
          allocation_id INTEGER,
          run_id INTEGER NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'cancelled')),
          released_at TEXT,
          released_by TEXT,
          released_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          FOREIGN KEY (order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (run_id) REFERENCES outbound_allocation_runs(id)
        );
        CREATE UNIQUE INDEX ux_inventory_reservations_reservation_no ON inventory_reservations(reservation_no);
        CREATE INDEX ix_inventory_reservations_relation_active
          ON inventory_reservations(inventory_relation_id, status);
        CREATE INDEX ix_inventory_reservations_order ON inventory_reservations(order_id, status);
        CREATE INDEX ix_inventory_reservations_order_line ON inventory_reservations(order_line_id, status);
        CREATE INDEX ix_inventory_reservations_run ON inventory_reservations(run_id);

        ----------------------------------------------------------------
        -- outbound_allocations: the explainable "why this pick" record. One row
        -- per (line, inventory_relation) selected in a run; superseded/released
        -- rows are kept (never deleted) for reallocate history.
        ----------------------------------------------------------------
        CREATE TABLE outbound_allocations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          allocation_no TEXT NOT NULL,
          run_id INTEGER NOT NULL,
          order_id INTEGER NOT NULL,
          order_line_id INTEGER NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          batch_no TEXT,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'superseded')),
          reservation_id INTEGER,
          strategy_code TEXT NOT NULL,
          explanation_json TEXT NOT NULL,
          released_at TEXT,
          released_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES outbound_allocation_runs(id),
          FOREIGN KEY (order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          FOREIGN KEY (reservation_id) REFERENCES inventory_reservations(id)
        );
        CREATE UNIQUE INDEX ux_outbound_allocations_allocation_no ON outbound_allocations(allocation_no);
        CREATE INDEX ix_outbound_allocations_order ON outbound_allocations(order_id, status);
        CREATE INDEX ix_outbound_allocations_line ON outbound_allocations(order_line_id, status);
        CREATE INDEX ix_outbound_allocations_run ON outbound_allocations(run_id);

        ----------------------------------------------------------------
        -- Append-only allocation event log (mirrors outbound_order_events pattern).
        ----------------------------------------------------------------
        CREATE TABLE outbound_allocation_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER NOT NULL,
          order_line_id INTEGER,
          run_id INTEGER,
          event_type TEXT NOT NULL,
          actor TEXT,
          message TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (run_id) REFERENCES outbound_allocation_runs(id)
        );
        CREATE INDEX ix_outbound_allocation_events_order
          ON outbound_allocation_events(order_id, created_at DESC, id DESC);
        CREATE INDEX ix_outbound_allocation_events_run ON outbound_allocation_events(run_id);
      `);
    },
  },
];
