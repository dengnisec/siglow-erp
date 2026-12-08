import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.4: PDA picking task & scan execution core.
 *
 * Append-only. Increases picked_quantity via task items only.
 * Never touches product_locations.quantity/revision or inventory_transactions.
 * Never increases shipped_quantity. Reservations remain active (not consumed).
 */
export const migrations: Migration[] = [
  {
    id: "030_picking_execution_core",
    up(db) {
      db.exec(`
        CREATE TABLE picking_task_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE picking_containers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          container_code TEXT NOT NULL,
          warehouse_id INTEGER NOT NULL,
          picking_task_id INTEGER,
          status TEXT NOT NULL DEFAULT 'available'
            CHECK (status IN ('available', 'assigned', 'closed')),
          assigned_at TEXT,
          closed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
        );
        CREATE UNIQUE INDEX ux_picking_containers_code ON picking_containers(container_code);
        CREATE INDEX ix_picking_containers_task ON picking_containers(picking_task_id);

        CREATE TABLE picking_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_no TEXT NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          route_id INTEGER NOT NULL,
          route_run_id INTEGER,
          warehouse_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'created'
            CHECK (status IN (
              'created', 'assigned', 'in_progress', 'paused',
              'completed', 'completed_with_shortage', 'cancelled', 'stale', 'conflict'
            )),
          priority INTEGER NOT NULL DEFAULT 0,
          assigned_operator_id TEXT,
          assigned_operator_name TEXT,
          assigned_device_id TEXT,
          container_id INTEGER,
          allow_skip_stop INTEGER NOT NULL DEFAULT 0 CHECK (allow_skip_stop IN (0, 1)),
          current_stop_sequence INTEGER NOT NULL DEFAULT 1,
          started_at TEXT,
          paused_at TEXT,
          completed_at TEXT,
          cancelled_at TEXT,
          pause_reason TEXT,
          route_snapshot_hash TEXT NOT NULL,
          allocation_snapshot_hash TEXT NOT NULL,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (route_id) REFERENCES outbound_routes(id),
          FOREIGN KEY (route_run_id) REFERENCES outbound_route_runs(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (container_id) REFERENCES picking_containers(id)
        );
        CREATE UNIQUE INDEX ux_picking_tasks_task_no ON picking_tasks(task_no);
        CREATE INDEX ix_picking_tasks_order ON picking_tasks(outbound_order_id, status);
        CREATE INDEX ix_picking_tasks_route ON picking_tasks(route_id);
        CREATE INDEX ix_picking_tasks_status ON picking_tasks(status, updated_at DESC);

        -- At most one active task per order (created/assigned/in_progress/paused).
        CREATE UNIQUE INDEX ux_picking_tasks_one_active_per_order
          ON picking_tasks(outbound_order_id)
          WHERE status IN ('created', 'assigned', 'in_progress', 'paused');

        CREATE TABLE picking_task_stops (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          picking_task_id INTEGER NOT NULL,
          route_stop_id INTEGER NOT NULL,
          sequence_no INTEGER NOT NULL,
          location_id INTEGER,
          location_code_snapshot TEXT,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'active', 'completed', 'partially_completed', 'skipped', 'blocked'
            )),
          location_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (location_confirmed IN (0, 1)),
          started_at TEXT,
          completed_at TEXT,
          skipped_at TEXT,
          skip_reason TEXT,
          exception_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (picking_task_id) REFERENCES picking_tasks(id),
          FOREIGN KEY (route_stop_id) REFERENCES outbound_route_stops(id),
          FOREIGN KEY (location_id) REFERENCES locations(id)
        );
        CREATE UNIQUE INDEX ux_picking_task_stops_task_seq
          ON picking_task_stops(picking_task_id, sequence_no);
        CREATE INDEX ix_picking_task_stops_task ON picking_task_stops(picking_task_id);

        CREATE TABLE picking_task_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          picking_task_stop_id INTEGER NOT NULL,
          picking_task_id INTEGER NOT NULL,
          allocation_id INTEGER NOT NULL,
          reservation_id INTEGER,
          outbound_order_line_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          product_reference_snapshot TEXT,
          barcode_snapshot TEXT,
          batch_no TEXT,
          required_quantity INTEGER NOT NULL CHECK (required_quantity > 0),
          picked_quantity INTEGER NOT NULL DEFAULT 0 CHECK (picked_quantity >= 0),
          short_quantity INTEGER NOT NULL DEFAULT 0 CHECK (short_quantity >= 0),
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN (
              'pending', 'in_progress', 'picked', 'short', 'skipped', 'conflict'
            )),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (picking_task_stop_id) REFERENCES picking_task_stops(id),
          FOREIGN KEY (picking_task_id) REFERENCES picking_tasks(id),
          FOREIGN KEY (allocation_id) REFERENCES outbound_allocations(id),
          FOREIGN KEY (reservation_id) REFERENCES inventory_reservations(id),
          FOREIGN KEY (outbound_order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (product_id) REFERENCES products(id),
          CHECK (picked_quantity + short_quantity <= required_quantity)
        );
        CREATE INDEX ix_picking_task_items_task ON picking_task_items(picking_task_id);
        CREATE INDEX ix_picking_task_items_stop ON picking_task_items(picking_task_stop_id);
        CREATE INDEX ix_picking_task_items_allocation ON picking_task_items(allocation_id);
        CREATE INDEX ix_picking_task_items_line ON picking_task_items(outbound_order_line_id);

        CREATE TABLE picking_scan_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          picking_task_id INTEGER NOT NULL,
          picking_task_stop_id INTEGER,
          picking_task_item_id INTEGER,
          event_type TEXT NOT NULL,
          client_event_id TEXT NOT NULL,
          device_id TEXT NOT NULL,
          operator_id TEXT,
          operator_name TEXT,
          input_method TEXT NOT NULL DEFAULT 'scan'
            CHECK (input_method IN ('scan', 'manual', 'system')),
          scanned_value TEXT,
          quantity INTEGER,
          confirmation_method TEXT,
          result_status TEXT NOT NULL
            CHECK (result_status IN ('accepted', 'rejected', 'duplicate')),
          error_code TEXT,
          response_json TEXT,
          occurred_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (picking_task_id) REFERENCES picking_tasks(id),
          FOREIGN KEY (picking_task_stop_id) REFERENCES picking_task_stops(id),
          FOREIGN KEY (picking_task_item_id) REFERENCES picking_task_items(id)
        );
        CREATE UNIQUE INDEX ux_picking_scan_events_device_client
          ON picking_scan_events(device_id, client_event_id);
        CREATE INDEX ix_picking_scan_events_task
          ON picking_scan_events(picking_task_id, created_at DESC, id DESC);

        CREATE TABLE picking_exceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          picking_task_id INTEGER NOT NULL,
          picking_task_stop_id INTEGER,
          picking_task_item_id INTEGER,
          exception_code TEXT NOT NULL,
          reason_code TEXT,
          short_quantity INTEGER,
          remark TEXT,
          operator_id TEXT,
          device_id TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (picking_task_id) REFERENCES picking_tasks(id),
          FOREIGN KEY (picking_task_stop_id) REFERENCES picking_task_stops(id),
          FOREIGN KEY (picking_task_item_id) REFERENCES picking_task_items(id)
        );
        CREATE INDEX ix_picking_exceptions_task ON picking_exceptions(picking_task_id);

        CREATE TABLE picking_task_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          picking_task_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          actor TEXT,
          message TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (picking_task_id) REFERENCES picking_tasks(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE INDEX ix_picking_task_events_task
          ON picking_task_events(picking_task_id, created_at DESC, id DESC);
        CREATE INDEX ix_picking_task_events_order
          ON picking_task_events(outbound_order_id, created_at DESC, id DESC);
      `);

      // Back-fill container FK after picking_tasks exists (circular: container.task ↔ task.container).
      try {
        db.exec(`
          CREATE TRIGGER IF NOT EXISTS trg_picking_container_task_bind
          AFTER UPDATE OF picking_task_id ON picking_containers
          BEGIN
            SELECT 1;
          END;
        `);
      } catch {
        /* optional */
      }
    },
  },
];
