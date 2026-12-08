import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.3: warehouse routing engine core schema.
 *
 * Additive only — never touches product_locations.quantity/revision,
 * inventory_reservations quantities, outbound_allocations quantities,
 * or inventory_transactions. Routes are plans over reserved allocations.
 */
export const migrations: Migration[] = [
  {
    id: "029_routing_engine_core",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- Order-level routing status (does not expand primary order SM)
        ----------------------------------------------------------------
        ALTER TABLE outbound_orders ADD COLUMN routing_status TEXT NOT NULL DEFAULT 'not_planned'
          CHECK (routing_status IN (
            'not_planned', 'previewed', 'ready', 'stale', 'conflict'
          ));

        ----------------------------------------------------------------
        -- Sequences
        ----------------------------------------------------------------
        CREATE TABLE outbound_route_run_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE outbound_route_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ----------------------------------------------------------------
        -- Warehouse route graph (optional; heuristic strategies work without)
        ----------------------------------------------------------------
        CREATE TABLE warehouse_route_nodes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          node_code TEXT NOT NULL,
          node_type TEXT NOT NULL
            CHECK (node_type IN (
              'entrance', 'exit', 'packing', 'staging', 'aisle_entry', 'aisle_exit',
              'intersection', 'elevator', 'stairs', 'location', 'virtual'
            )),
          zone_hint INTEGER,
          location_id INTEGER,
          x REAL,
          y REAL,
          z REAL,
          floor_no INTEGER NOT NULL DEFAULT 0,
          sequence_hint INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          is_pickable INTEGER NOT NULL DEFAULT 0 CHECK (is_pickable IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (location_id) REFERENCES locations(id)
        );
        CREATE UNIQUE INDEX ux_warehouse_route_nodes_wh_code
          ON warehouse_route_nodes(warehouse_id, node_code);
        CREATE INDEX ix_warehouse_route_nodes_location
          ON warehouse_route_nodes(location_id) WHERE location_id IS NOT NULL;
        CREATE INDEX ix_warehouse_route_nodes_warehouse
          ON warehouse_route_nodes(warehouse_id, is_active);

        CREATE TABLE warehouse_route_edges (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          from_node_id INTEGER NOT NULL,
          to_node_id INTEGER NOT NULL,
          distance REAL,
          travel_cost REAL NOT NULL DEFAULT 1,
          direction TEXT NOT NULL DEFAULT 'bidirectional'
            CHECK (direction IN ('bidirectional', 'one_way')),
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          restriction_code TEXT
            CHECK (restriction_code IS NULL OR restriction_code IN (
              'blocked', 'forklift_only', 'pedestrian_only', 'stairs',
              'elevator', 'temporary_closed'
            )),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (from_node_id) REFERENCES warehouse_route_nodes(id),
          FOREIGN KEY (to_node_id) REFERENCES warehouse_route_nodes(id)
        );
        CREATE INDEX ix_warehouse_route_edges_from ON warehouse_route_edges(from_node_id, is_active);
        CREATE INDEX ix_warehouse_route_edges_to ON warehouse_route_edges(to_node_id, is_active);
        CREATE INDEX ix_warehouse_route_edges_warehouse ON warehouse_route_edges(warehouse_id);

        CREATE TABLE warehouse_route_profiles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          warehouse_id INTEGER NOT NULL,
          profile_code TEXT NOT NULL,
          profile_name TEXT NOT NULL,
          start_node_id INTEGER,
          end_node_id INTEGER,
          strategy_code TEXT NOT NULL
            CHECK (strategy_code IN (
              'LOCATION_SEQUENCE', 'ZONE_AISLE', 'NEAREST_NEIGHBOR',
              'SHORTEST_PATH', 'S_SHAPE', 'RETURN', 'MANUAL'
            )),
          return_to_start INTEGER NOT NULL DEFAULT 0 CHECK (return_to_start IN (0, 1)),
          prefer_same_zone INTEGER NOT NULL DEFAULT 1 CHECK (prefer_same_zone IN (0, 1)),
          avoid_floor_changes INTEGER NOT NULL DEFAULT 1 CHECK (avoid_floor_changes IN (0, 1)),
          is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          config_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (start_node_id) REFERENCES warehouse_route_nodes(id),
          FOREIGN KEY (end_node_id) REFERENCES warehouse_route_nodes(id)
        );
        CREATE UNIQUE INDEX ux_warehouse_route_profiles_wh_code
          ON warehouse_route_profiles(warehouse_id, profile_code);
        CREATE INDEX ix_warehouse_route_profiles_warehouse
          ON warehouse_route_profiles(warehouse_id, is_active);

        ----------------------------------------------------------------
        -- Route runs / routes / stops / links / events
        ----------------------------------------------------------------
        CREATE TABLE outbound_route_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          allocation_run_id INTEGER,
          route_profile_id INTEGER,
          strategy_code TEXT NOT NULL,
          status TEXT NOT NULL
            CHECK (status IN (
              'running', 'completed', 'completed_with_warnings', 'failed',
              'cancelled', 'stale', 'conflict'
            )),
          map_version TEXT,
          allocation_snapshot_hash TEXT NOT NULL,
          started_at TEXT NOT NULL,
          completed_at TEXT,
          stop_count INTEGER NOT NULL DEFAULT 0,
          location_count INTEGER NOT NULL DEFAULT 0,
          estimated_cost REAL,
          estimated_distance REAL,
          warning_count INTEGER NOT NULL DEFAULT 0,
          conflict_count INTEGER NOT NULL DEFAULT 0,
          trigger_type TEXT NOT NULL DEFAULT 'manual'
            CHECK (trigger_type IN (
              'manual', 'automatic', 'recalculate', 'allocation_changed',
              'map_changed', 'system'
            )),
          is_preview INTEGER NOT NULL DEFAULT 0 CHECK (is_preview IN (0, 1)),
          explanation_json TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (allocation_run_id) REFERENCES outbound_allocation_runs(id),
          FOREIGN KEY (route_profile_id) REFERENCES warehouse_route_profiles(id)
        );
        CREATE UNIQUE INDEX ux_outbound_route_runs_run_no ON outbound_route_runs(run_no);
        CREATE INDEX ix_outbound_route_runs_order
          ON outbound_route_runs(outbound_order_id, created_at DESC, id DESC);

        CREATE TABLE outbound_routes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          route_no TEXT NOT NULL,
          route_run_id INTEGER NOT NULL,
          outbound_order_id INTEGER NOT NULL,
          warehouse_id INTEGER NOT NULL,
          status TEXT NOT NULL
            CHECK (status IN ('draft', 'ready', 'stale', 'cancelled', 'completed')),
          start_node_id INTEGER,
          end_node_id INTEGER,
          estimated_cost REAL,
          estimated_distance REAL,
          stop_count INTEGER NOT NULL DEFAULT 0,
          allocation_snapshot_hash TEXT NOT NULL,
          map_version TEXT,
          strategy_code TEXT NOT NULL,
          explanation_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (route_run_id) REFERENCES outbound_route_runs(id),
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (start_node_id) REFERENCES warehouse_route_nodes(id),
          FOREIGN KEY (end_node_id) REFERENCES warehouse_route_nodes(id)
        );
        CREATE UNIQUE INDEX ux_outbound_routes_route_no ON outbound_routes(route_no);
        CREATE INDEX ix_outbound_routes_order ON outbound_routes(outbound_order_id, status);
        CREATE INDEX ix_outbound_routes_run ON outbound_routes(route_run_id);

        CREATE TABLE outbound_route_stops (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          route_id INTEGER NOT NULL,
          sequence_no INTEGER NOT NULL,
          node_id INTEGER,
          zone_id INTEGER,
          location_id INTEGER,
          location_code_snapshot TEXT,
          stop_type TEXT NOT NULL
            CHECK (stop_type IN ('start', 'pick', 'transition', 'packing', 'end')),
          allocation_count INTEGER NOT NULL DEFAULT 0,
          total_quantity INTEGER NOT NULL DEFAULT 0,
          estimated_arrival_cost REAL,
          instruction TEXT,
          explanation_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (route_id) REFERENCES outbound_routes(id),
          FOREIGN KEY (node_id) REFERENCES warehouse_route_nodes(id),
          FOREIGN KEY (location_id) REFERENCES locations(id)
        );
        CREATE UNIQUE INDEX ux_outbound_route_stops_route_seq
          ON outbound_route_stops(route_id, sequence_no);
        CREATE INDEX ix_outbound_route_stops_route ON outbound_route_stops(route_id);
        CREATE INDEX ix_outbound_route_stops_location ON outbound_route_stops(location_id);

        CREATE TABLE outbound_route_stop_allocations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          route_stop_id INTEGER NOT NULL,
          allocation_id INTEGER NOT NULL,
          reservation_id INTEGER,
          outbound_order_line_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          batch_no TEXT,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          sequence_within_stop INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          FOREIGN KEY (route_stop_id) REFERENCES outbound_route_stops(id),
          FOREIGN KEY (allocation_id) REFERENCES outbound_allocations(id),
          FOREIGN KEY (reservation_id) REFERENCES inventory_reservations(id),
          FOREIGN KEY (outbound_order_line_id) REFERENCES outbound_order_items(id),
          FOREIGN KEY (product_id) REFERENCES products(id)
        );
        CREATE UNIQUE INDEX ux_outbound_route_stop_allocations_stop_alloc
          ON outbound_route_stop_allocations(route_stop_id, allocation_id);
        CREATE INDEX ix_outbound_route_stop_allocations_allocation
          ON outbound_route_stop_allocations(allocation_id);

        CREATE TABLE outbound_route_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          outbound_order_id INTEGER NOT NULL,
          route_id INTEGER,
          route_run_id INTEGER,
          event_type TEXT NOT NULL,
          actor TEXT,
          message TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id),
          FOREIGN KEY (route_id) REFERENCES outbound_routes(id),
          FOREIGN KEY (route_run_id) REFERENCES outbound_route_runs(id)
        );
        CREATE INDEX ix_outbound_route_events_order
          ON outbound_route_events(outbound_order_id, created_at DESC, id DESC);
        CREATE INDEX ix_outbound_route_events_route ON outbound_route_events(route_id);
      `);
    },
  },
];
