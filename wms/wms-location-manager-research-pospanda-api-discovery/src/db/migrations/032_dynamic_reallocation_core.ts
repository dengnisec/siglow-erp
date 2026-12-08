import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.6: dynamic reallocation / short-pick recovery core.
 *
 * Additive. Never touches on_hand, product_locations.revision, or inventory_transactions.
 * Partial reservation release uses active_quantity without rewriting historical quantity.
 * Replacement allocations are new rows linked via replacement_of_allocation_id.
 */
export const migrations: Migration[] = [
  {
    id: "032_dynamic_reallocation_core",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- Extend reservation / allocation for partial release + replacement links
        ----------------------------------------------------------------
        ALTER TABLE inventory_reservations ADD COLUMN active_quantity INTEGER;
        -- NULL means full quantity is still locking availability.

        ALTER TABLE outbound_allocations ADD COLUMN replacement_of_allocation_id INTEGER
          REFERENCES outbound_allocations(id);
        ALTER TABLE outbound_allocations ADD COLUMN reallocation_request_id INTEGER;
        ALTER TABLE outbound_allocations ADD COLUMN lifecycle_status TEXT;
        -- lifecycle_status: null | partially_replaced | replaced | conflict (orthogonal to status)

        ALTER TABLE picking_task_items ADD COLUMN recovered_quantity INTEGER NOT NULL DEFAULT 0
          CHECK (recovered_quantity >= 0);
        ALTER TABLE picking_wave_task_items ADD COLUMN recovered_quantity INTEGER NOT NULL DEFAULT 0
          CHECK (recovered_quantity >= 0);

        CREATE TABLE reallocation_request_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE reallocation_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE reallocation_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_no TEXT NOT NULL,
          source_type TEXT NOT NULL
            CHECK (source_type IN (
              'short_pick', 'location_empty', 'stock_damaged', 'batch_mismatch',
              'location_blocked', 'reservation_invalid', 'allocation_conflict',
              'inventory_revision_changed', 'manual_supervisor_request', 'wave_shortage'
            )),
          source_id INTEGER,
          outbound_order_id INTEGER NOT NULL,
          outbound_order_line_id INTEGER NOT NULL,
          picking_task_id INTEGER,
          picking_task_item_id INTEGER,
          wave_id INTEGER,
          wave_item_id INTEGER,
          original_allocation_id INTEGER NOT NULL,
          original_reservation_id INTEGER,
          product_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          original_location_id INTEGER,
          original_batch_no TEXT,
          required_recovery_quantity INTEGER NOT NULL CHECK (required_recovery_quantity > 0),
          allow_batch_substitution INTEGER NOT NULL DEFAULT 0 CHECK (allow_batch_substitution IN (0, 1)),
          status TEXT NOT NULL DEFAULT 'open'
            CHECK (status IN (
              'open', 'searching', 'candidate_ready', 'awaiting_decision',
              'approved', 'partially_approved', 'rejected', 'applied',
              'partially_applied', 'failed', 'cancelled', 'conflict'
            )),
          reason_code TEXT,
          priority INTEGER NOT NULL DEFAULT 0,
          strategy_code TEXT NOT NULL DEFAULT 'SAME_BATCH_FIRST',
          requested_by TEXT,
          requested_at TEXT NOT NULL,
          resolved_by TEXT,
          resolved_at TEXT,
          permanent_shortage_quantity INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (outbound_order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (original_allocation_id) REFERENCES outbound_allocations(id),
          FOREIGN KEY (original_reservation_id) REFERENCES inventory_reservations(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE UNIQUE INDEX ux_reallocation_requests_request_no ON reallocation_requests(request_no);
        CREATE INDEX ix_reallocation_requests_order ON reallocation_requests(outbound_order_id, status);
        CREATE INDEX ix_reallocation_requests_status ON reallocation_requests(status, updated_at DESC);
        CREATE UNIQUE INDEX ux_reallocation_requests_one_open_per_item
          ON reallocation_requests(picking_task_item_id)
          WHERE picking_task_item_id IS NOT NULL
            AND status IN ('open','searching','candidate_ready','awaiting_decision','approved','partially_approved');
        CREATE UNIQUE INDEX ux_reallocation_requests_one_open_per_wave_item
          ON reallocation_requests(wave_item_id)
          WHERE wave_item_id IS NOT NULL
            AND status IN ('open','searching','candidate_ready','awaiting_decision','approved','partially_approved');

        CREATE TABLE reallocation_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL,
          request_id INTEGER NOT NULL,
          strategy_code TEXT NOT NULL,
          status TEXT NOT NULL
            CHECK (status IN ('preview', 'committed', 'failed', 'cancelled')),
          snapshot_token TEXT NOT NULL,
          recovery_required INTEGER NOT NULL,
          allocated_quantity INTEGER NOT NULL DEFAULT 0,
          unmet_quantity INTEGER NOT NULL DEFAULT 0,
          actor TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          FOREIGN KEY (request_id) REFERENCES reallocation_requests(id)
        );
        CREATE UNIQUE INDEX ux_reallocation_runs_run_no ON reallocation_runs(run_no);
        CREATE INDEX ix_reallocation_runs_request ON reallocation_runs(request_id);

        CREATE TABLE reallocation_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL,
          request_id INTEGER NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER NOT NULL,
          location_code TEXT,
          batch_no TEXT,
          available_quantity INTEGER NOT NULL,
          suggested_quantity INTEGER NOT NULL DEFAULT 0,
          candidate_rank INTEGER,
          score REAL,
          same_batch INTEGER NOT NULL DEFAULT 0 CHECK (same_batch IN (0, 1)),
          selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
          rejection_reason TEXT,
          explanation_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES reallocation_runs(id),
          FOREIGN KEY (request_id) REFERENCES reallocation_requests(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id)
        );
        CREATE INDEX ix_reallocation_candidates_run ON reallocation_candidates(run_id);

        CREATE TABLE reallocation_decisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id INTEGER NOT NULL,
          run_id INTEGER,
          decision_type TEXT NOT NULL
            CHECK (decision_type IN (
              'approve_recommended', 'approve_selected', 'approve_partial',
              'reject', 'accept_permanent_shortage'
            )),
          actor TEXT NOT NULL,
          role TEXT,
          reason TEXT,
          allow_batch_substitution INTEGER NOT NULL DEFAULT 0 CHECK (allow_batch_substitution IN (0, 1)),
          approved_quantity INTEGER NOT NULL DEFAULT 0,
          permanent_shortage_quantity INTEGER NOT NULL DEFAULT 0,
          selected_candidate_ids_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES reallocation_requests(id),
          FOREIGN KEY (run_id) REFERENCES reallocation_runs(id)
        );
        CREATE INDEX ix_reallocation_decisions_request ON reallocation_decisions(request_id);

        CREATE TABLE reallocation_links (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id INTEGER NOT NULL,
          run_id INTEGER,
          link_type TEXT NOT NULL
            CHECK (link_type IN (
              'reservation_partial_release', 'reservation_split_keep',
              'replacement_allocation', 'replacement_reservation',
              'execution_patch', 'route_patch'
            )),
          original_allocation_id INTEGER,
          original_reservation_id INTEGER,
          replacement_allocation_id INTEGER,
          replacement_reservation_id INTEGER,
          released_quantity INTEGER NOT NULL DEFAULT 0,
          quantity INTEGER NOT NULL DEFAULT 0,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES reallocation_requests(id)
        );
        CREATE INDEX ix_reallocation_links_request ON reallocation_links(request_id);

        CREATE TABLE execution_patch_sets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          picking_task_id INTEGER,
          wave_id INTEGER,
          route_id INTEGER,
          status TEXT NOT NULL DEFAULT 'applied'
            CHECK (status IN ('draft', 'applied', 'cancelled', 'conflict')),
          summary_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES reallocation_requests(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE INDEX ix_execution_patch_sets_request ON execution_patch_sets(request_id);
        CREATE INDEX ix_execution_patch_sets_task ON execution_patch_sets(picking_task_id);
        CREATE INDEX ix_execution_patch_sets_wave ON execution_patch_sets(wave_id);

        CREATE TABLE execution_patch_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          patch_set_id INTEGER NOT NULL,
          patch_kind TEXT NOT NULL
            CHECK (patch_kind IN (
              'task_stop_added', 'task_item_added', 'wave_stop_added', 'wave_item_added',
              'route_stop_added', 'recovery_task_created'
            )),
          target_table TEXT,
          target_id INTEGER,
          sequence_no INTEGER,
          allocation_id INTEGER,
          reservation_id INTEGER,
          quantity INTEGER NOT NULL DEFAULT 0,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (patch_set_id) REFERENCES execution_patch_sets(id)
        );
        CREATE INDEX ix_execution_patch_items_set ON execution_patch_items(patch_set_id);

        CREATE TABLE reallocation_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id INTEGER NOT NULL,
          run_id INTEGER,
          event_type TEXT NOT NULL,
          actor TEXT,
          message TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (request_id) REFERENCES reallocation_requests(id)
        );
        CREATE INDEX ix_reallocation_events_request
          ON reallocation_events(request_id, created_at DESC, id DESC);
      `);
    },
  },
];
