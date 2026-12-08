import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.7: shipment confirmation + formal inventory deduction.
 *
 * Additive shipment tables. Extends reservations with consumed_quantity and
 * status value `consumed` (table rebuild for CHECK). Inventory transaction type
 * `outbound_shipment` is free-text (no CHECK on inventory_transactions.transaction_type).
 */
export const migrations: Migration[] = [
  {
    id: "033_shipment_confirmation_core",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- Reservation: consumed_quantity + status consumed (rebuild CHECK)
        ----------------------------------------------------------------
        ALTER TABLE inventory_reservations ADD COLUMN consumed_quantity INTEGER NOT NULL DEFAULT 0
          CHECK (consumed_quantity >= 0);

        PRAGMA foreign_keys = OFF;

        CREATE TABLE inventory_reservations_v2 (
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
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'released', 'cancelled', 'consumed')),
          active_quantity INTEGER,
          consumed_quantity INTEGER NOT NULL DEFAULT 0 CHECK (consumed_quantity >= 0),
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

        INSERT INTO inventory_reservations_v2 (
          id, reservation_no, inventory_relation_id, product_id, location_id, batch_no,
          order_id, order_line_id, allocation_id, run_id, quantity, status,
          active_quantity, consumed_quantity, released_at, released_by, released_reason,
          created_at, updated_at
        )
        SELECT
          id, reservation_no, inventory_relation_id, product_id, location_id, batch_no,
          order_id, order_line_id, allocation_id, run_id, quantity, status,
          active_quantity, consumed_quantity, released_at, released_by, released_reason,
          created_at, updated_at
        FROM inventory_reservations;

        DROP TABLE inventory_reservations;
        ALTER TABLE inventory_reservations_v2 RENAME TO inventory_reservations;

        CREATE UNIQUE INDEX ux_inventory_reservations_reservation_no ON inventory_reservations(reservation_no);
        CREATE INDEX ix_inventory_reservations_relation_active
          ON inventory_reservations(inventory_relation_id, status);
        CREATE INDEX ix_inventory_reservations_order ON inventory_reservations(order_id, status);
        CREATE INDEX ix_inventory_reservations_order_line ON inventory_reservations(order_line_id, status);
        CREATE INDEX ix_inventory_reservations_run ON inventory_reservations(run_id);

        PRAGMA foreign_keys = ON;

        ----------------------------------------------------------------
        -- Sequences
        ----------------------------------------------------------------
        CREATE TABLE shipment_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE shipment_confirmation_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ----------------------------------------------------------------
        -- shipments
        ----------------------------------------------------------------
        CREATE TABLE shipments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          shipment_no TEXT NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN (
              'draft', 'ready', 'confirming', 'confirmed',
              'partially_confirmed', 'cancelled', 'conflict', 'failed'
            )),
          shipment_type TEXT NOT NULL DEFAULT 'outbound'
            CHECK (shipment_type IN ('outbound')),
          confirmation_status TEXT NOT NULL DEFAULT 'none'
            CHECK (confirmation_status IN (
              'none', 'previewed', 'confirming', 'confirmed', 'partial', 'failed', 'cancelled'
            )),
          partial_policy TEXT NOT NULL DEFAULT 'FULL_ONLY'
            CHECK (partial_policy IN ('FULL_ONLY', 'ALLOW_PARTIAL')),
          picked_quantity INTEGER NOT NULL DEFAULT 0 CHECK (picked_quantity >= 0),
          shipped_quantity INTEGER NOT NULL DEFAULT 0 CHECK (shipped_quantity >= 0),
          short_quantity INTEGER NOT NULL DEFAULT 0 CHECK (short_quantity >= 0),
          snapshot_token TEXT,
          confirmed_by TEXT,
          confirmed_at TEXT,
          cancelled_at TEXT,
          cancelled_by TEXT,
          cancel_reason TEXT,
          idempotency_key TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE UNIQUE INDEX ux_shipments_shipment_no ON shipments(shipment_no);
        CREATE UNIQUE INDEX ux_shipments_idempotency
          ON shipments(idempotency_key) WHERE idempotency_key IS NOT NULL;
        CREATE UNIQUE INDEX ux_shipments_one_open_per_order
          ON shipments(outbound_order_id)
          WHERE status IN ('draft', 'ready', 'confirming');
        CREATE INDEX ix_shipments_order ON shipments(outbound_order_id, status);
        CREATE INDEX ix_shipments_status ON shipments(status, updated_at DESC);
        CREATE INDEX ix_shipments_warehouse ON shipments(warehouse_id, status);

        ----------------------------------------------------------------
        -- shipment_items (pick-source granular)
        ----------------------------------------------------------------
        CREATE TABLE shipment_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          shipment_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          outbound_order_line_id INTEGER NOT NULL,
          allocation_id INTEGER,
          reservation_id INTEGER,
          picking_task_item_id INTEGER,
          wave_item_id INTEGER,
          product_id INTEGER NOT NULL,
          inventory_relation_id INTEGER,
          location_id INTEGER,
          batch_no TEXT,
          picked_quantity INTEGER NOT NULL DEFAULT 0 CHECK (picked_quantity >= 0),
          requested_ship_quantity INTEGER NOT NULL DEFAULT 0 CHECK (requested_ship_quantity >= 0),
          confirmed_ship_quantity INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_ship_quantity >= 0),
          short_quantity INTEGER NOT NULL DEFAULT 0 CHECK (short_quantity >= 0),
          inventory_revision_snapshot INTEGER,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'confirmed', 'cancelled', 'conflict', 'failed')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (shipment_id) REFERENCES shipments(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (outbound_order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (allocation_id) REFERENCES outbound_allocations(id),
          FOREIGN KEY (reservation_id) REFERENCES inventory_reservations(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          CHECK (confirmed_ship_quantity <= picked_quantity)
        );
        CREATE INDEX ix_shipment_items_shipment ON shipment_items(shipment_id);
        CREATE INDEX ix_shipment_items_order_line ON shipment_items(outbound_order_line_id);
        CREATE INDEX ix_shipment_items_reservation ON shipment_items(reservation_id);
        CREATE INDEX ix_shipment_items_allocation ON shipment_items(allocation_id);

        ----------------------------------------------------------------
        -- shipment_confirmations (idempotent confirm attempts)
        ----------------------------------------------------------------
        CREATE TABLE shipment_confirmations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          confirmation_no TEXT NOT NULL,
          shipment_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          idempotency_key TEXT NOT NULL,
          mode TEXT NOT NULL CHECK (mode IN ('full', 'partial')),
          status TEXT NOT NULL DEFAULT 'accepted'
            CHECK (status IN ('accepted', 'duplicate', 'failed')),
          snapshot_token TEXT,
          requested_quantity_total INTEGER NOT NULL DEFAULT 0,
          confirmed_quantity_total INTEGER NOT NULL DEFAULT 0,
          actor TEXT,
          result_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (shipment_id) REFERENCES shipments(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE UNIQUE INDEX ux_shipment_confirmations_confirmation_no ON shipment_confirmations(confirmation_no);
        CREATE UNIQUE INDEX ux_shipment_confirmations_idempotency ON shipment_confirmations(idempotency_key);
        CREATE INDEX ix_shipment_confirmations_shipment ON shipment_confirmations(shipment_id);

        ----------------------------------------------------------------
        -- shipment_inventory_links
        ----------------------------------------------------------------
        CREATE TABLE shipment_inventory_links (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          shipment_id INTEGER NOT NULL,
          shipment_item_id INTEGER NOT NULL,
          inventory_transaction_id INTEGER NOT NULL,
          inventory_relation_id INTEGER NOT NULL,
          reservation_id INTEGER,
          allocation_id INTEGER,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          quantity_before INTEGER NOT NULL,
          quantity_after INTEGER NOT NULL,
          revision_before INTEGER NOT NULL,
          revision_after INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (shipment_id) REFERENCES shipments(id),
          FOREIGN KEY (shipment_item_id) REFERENCES shipment_items(id),
          FOREIGN KEY (inventory_transaction_id) REFERENCES inventory_transactions(id),
          FOREIGN KEY (inventory_relation_id) REFERENCES product_locations(id)
        );
        CREATE UNIQUE INDEX ux_shipment_inventory_links_tx ON shipment_inventory_links(inventory_transaction_id);
        CREATE INDEX ix_shipment_inventory_links_shipment ON shipment_inventory_links(shipment_id);

        ----------------------------------------------------------------
        -- shipment_events / exceptions
        ----------------------------------------------------------------
        CREATE TABLE shipment_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          shipment_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          actor TEXT,
          message TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (shipment_id) REFERENCES shipments(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE INDEX ix_shipment_events_shipment
          ON shipment_events(shipment_id, created_at DESC, id DESC);

        CREATE TABLE shipment_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          shipment_id INTEGER,
          outbound_order_id INTEGER,
          exception_code TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'error'
            CHECK (severity IN ('info', 'warning', 'error', 'critical')),
          message TEXT,
          details_json TEXT,
          actor TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (shipment_id) REFERENCES shipments(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE INDEX ix_shipment_exceptions_shipment ON shipment_exceptions(shipment_id, created_at DESC);
        CREATE INDEX ix_shipment_exceptions_code ON shipment_exceptions(exception_code, created_at DESC);
      `);
    },
  },
];
