import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.5: wave / multi-order picking core.
 *
 * Additive. Increases order picked_quantity only after cluster pick or batch sortation.
 * Never touches on_hand, inventory revision, inventory_transactions, shipped_quantity,
 * or reservation consumption.
 */
export const migrations: Migration[] = [
  {
    id: "031_wave_picking_core",
    up(db) {
      db.exec(`
        CREATE TABLE picking_wave_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE picking_waves (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_no TEXT NOT NULL,
          warehouse_id INTEGER NOT NULL,
          wave_type TEXT NOT NULL
            CHECK (wave_type IN ('batch', 'cluster', 'zone', 'manual')),
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN (
              'draft', 'planned', 'released', 'in_progress', 'paused',
              'completed', 'completed_with_shortage', 'cancelled', 'stale', 'conflict'
            )),
          priority INTEGER NOT NULL DEFAULT 0,
          strategy_code TEXT NOT NULL DEFAULT 'MANUAL',
          short_assignment_strategy TEXT NOT NULL DEFAULT 'MANUAL'
            CHECK (short_assignment_strategy IN ('MANUAL', 'PRIORITY_FIRST', 'EARLIEST_SHIP_FIRST')),
          planned_start_at TEXT,
          required_complete_at TEXT,
          order_count INTEGER NOT NULL DEFAULT 0,
          line_count INTEGER NOT NULL DEFAULT 0,
          stop_count INTEGER NOT NULL DEFAULT 0,
          total_quantity INTEGER NOT NULL DEFAULT 0,
          assigned_operator_id TEXT,
          assigned_operator_name TEXT,
          assigned_device_id TEXT,
          allocation_snapshot_hash TEXT,
          route_snapshot_hash TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          released_at TEXT,
          started_at TEXT,
          paused_at TEXT,
          completed_at TEXT,
          cancelled_at TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE UNIQUE INDEX ux_picking_waves_wave_no ON picking_waves(wave_no);
        CREATE INDEX ix_picking_waves_warehouse_status ON picking_waves(warehouse_id, status);
        CREATE INDEX ix_picking_waves_status ON picking_waves(status, updated_at DESC);

        CREATE TABLE picking_wave_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          route_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'included'
            CHECK (status IN ('included', 'picking', 'picked', 'partially_picked', 'removed', 'conflict')),
          allocation_snapshot_hash TEXT NOT NULL,
          route_snapshot_hash TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (route_id) REFERENCES outbound_routes(id)
        );
        CREATE UNIQUE INDEX ux_picking_wave_orders_wave_order
          ON picking_wave_orders(wave_id, outbound_order_id);
        CREATE UNIQUE INDEX ux_picking_wave_orders_one_active_per_order
          ON picking_wave_orders(outbound_order_id)
          WHERE status IN ('included', 'picking');
        CREATE INDEX ix_picking_wave_orders_order ON picking_wave_orders(outbound_order_id);

        CREATE TABLE picking_wave_stops (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          sequence_no INTEGER NOT NULL,
          location_id INTEGER,
          location_code_snapshot TEXT,
          zone_id INTEGER,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'active', 'completed', 'partially_completed', 'blocked', 'skipped'
            )),
          location_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (location_confirmed IN (0, 1)),
          order_count INTEGER NOT NULL DEFAULT 0,
          item_count INTEGER NOT NULL DEFAULT 0,
          total_quantity INTEGER NOT NULL DEFAULT 0,
          started_at TEXT,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id),
          FOREIGN KEY (location_id) REFERENCES locations(id)
        );
        CREATE UNIQUE INDEX ux_picking_wave_stops_wave_seq
          ON picking_wave_stops(wave_id, sequence_no);
        CREATE INDEX ix_picking_wave_stops_wave ON picking_wave_stops(wave_id);

        CREATE TABLE picking_wave_task_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          wave_stop_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          outbound_order_line_id INTEGER NOT NULL,
          allocation_id INTEGER NOT NULL,
          reservation_id INTEGER,
          route_id INTEGER NOT NULL,
          route_stop_id INTEGER,
          product_id INTEGER NOT NULL,
          product_reference_snapshot TEXT,
          barcode_snapshot TEXT,
          batch_no TEXT,
          required_quantity INTEGER NOT NULL CHECK (required_quantity > 0),
          picked_quantity INTEGER NOT NULL DEFAULT 0 CHECK (picked_quantity >= 0),
          short_quantity INTEGER NOT NULL DEFAULT 0 CHECK (short_quantity >= 0),
          container_id INTEGER,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'in_progress', 'picked', 'short', 'sorted', 'conflict'
            )),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id),
          FOREIGN KEY (wave_stop_id) REFERENCES picking_wave_stops(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (outbound_order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (allocation_id) REFERENCES outbound_allocations(id),
          FOREIGN KEY (reservation_id) REFERENCES inventory_reservations(id),
          FOREIGN KEY (route_id) REFERENCES outbound_routes(id),
          FOREIGN KEY (route_stop_id) REFERENCES outbound_route_stops(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          CHECK (picked_quantity + short_quantity <= required_quantity)
        );
        CREATE INDEX ix_picking_wave_task_items_wave ON picking_wave_task_items(wave_id);
        CREATE INDEX ix_picking_wave_task_items_stop ON picking_wave_task_items(wave_stop_id);
        CREATE INDEX ix_picking_wave_task_items_order ON picking_wave_task_items(outbound_order_id);
        CREATE INDEX ix_picking_wave_task_items_allocation ON picking_wave_task_items(allocation_id);

        CREATE TABLE picking_wave_containers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          container_code TEXT NOT NULL,
          container_type TEXT NOT NULL DEFAULT 'tote',
          wave_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'assigned'
            CHECK (status IN (
              'available', 'assigned', 'in_use', 'ready_for_sortation',
              'sorted', 'closed', 'blocked'
            )),
          assigned_at TEXT,
          closed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE UNIQUE INDEX ux_picking_wave_containers_code ON picking_wave_containers(container_code);
        CREATE UNIQUE INDEX ux_picking_wave_containers_active_order
          ON picking_wave_containers(outbound_order_id)
          WHERE status IN ('assigned', 'in_use', 'ready_for_sortation');
        CREATE INDEX ix_picking_wave_containers_wave ON picking_wave_containers(wave_id);

        -- Batch mode: quantity taken from location before sortation to orders.
        CREATE TABLE picking_wave_picked_pools (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          wave_stop_id INTEGER NOT NULL,
          location_id INTEGER,
          product_id INTEGER NOT NULL,
          batch_no TEXT,
          picked_total INTEGER NOT NULL DEFAULT 0 CHECK (picked_total >= 0),
          sorted_total INTEGER NOT NULL DEFAULT 0 CHECK (sorted_total >= 0),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id),
          FOREIGN KEY (wave_stop_id) REFERENCES picking_wave_stops(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          CHECK (sorted_total <= picked_total)
        );
        CREATE UNIQUE INDEX ux_picking_wave_picked_pools_key
          ON picking_wave_picked_pools(wave_id, wave_stop_id, product_id, ifnull(batch_no, ''));
        CREATE INDEX ix_picking_wave_picked_pools_wave ON picking_wave_picked_pools(wave_id);

        CREATE TABLE picking_wave_scan_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          wave_stop_id INTEGER,
          wave_item_id INTEGER,
          container_id INTEGER,
          event_type TEXT NOT NULL,
          client_event_id TEXT NOT NULL,
          device_id TEXT NOT NULL,
          operator_id TEXT,
          operator_name TEXT,
          input_method TEXT NOT NULL DEFAULT 'scan'
            CHECK (input_method IN ('scan', 'manual', 'system')),
          scanned_value TEXT,
          quantity INTEGER,
          result_status TEXT NOT NULL
            CHECK (result_status IN ('accepted', 'rejected', 'duplicate')),
          error_code TEXT,
          response_json TEXT,
          occurred_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id)
        );
        CREATE UNIQUE INDEX ux_picking_wave_scan_events_device_client
          ON picking_wave_scan_events(device_id, client_event_id);
        CREATE INDEX ix_picking_wave_scan_events_wave
          ON picking_wave_scan_events(wave_id, created_at DESC, id DESC);

        CREATE TABLE picking_sortation_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          pool_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          wave_item_id INTEGER NOT NULL,
          container_id INTEGER,
          product_id INTEGER NOT NULL,
          batch_no TEXT,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          client_event_id TEXT NOT NULL,
          device_id TEXT NOT NULL,
          operator_id TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id),
          FOREIGN KEY (pool_id) REFERENCES picking_wave_picked_pools(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (wave_item_id) REFERENCES picking_wave_task_items(id),
          FOREIGN KEY (container_id) REFERENCES picking_wave_containers(id),
          FOREIGN KEY (product_id) REFERENCES products(id)
        );
        CREATE UNIQUE INDEX ux_picking_sortation_events_device_client
          ON picking_sortation_events(device_id, client_event_id);
        CREATE INDEX ix_picking_sortation_events_wave ON picking_sortation_events(wave_id);

        CREATE TABLE picking_wave_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          actor TEXT,
          message TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id)
        );
        CREATE INDEX ix_picking_wave_events_wave
          ON picking_wave_events(wave_id, created_at DESC, id DESC);

        CREATE TABLE picking_wave_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          wave_id INTEGER NOT NULL,
          wave_stop_id INTEGER,
          wave_item_id INTEGER,
          exception_code TEXT NOT NULL,
          reason_code TEXT,
          remark TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (wave_id) REFERENCES picking_waves(id)
        );
        CREATE INDEX ix_picking_wave_exceptions_wave ON picking_wave_exceptions(wave_id);
      `);
    },
  },
];
