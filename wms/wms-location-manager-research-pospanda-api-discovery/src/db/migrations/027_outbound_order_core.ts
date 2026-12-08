import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 19.1: evolves the Stage 15 formal outbound model (`outbound_orders` /
 * `outbound_order_items`) in place — no second formal outbound stack. Adds the richer
 * Stage 19.1 lifecycle (ready/planning/allocated/…/conflict), pre-allocation lines
 * (nullable location_id, ordered/planned/allocated/picked/shipped/cancelled/short qty),
 * an append-only event log, and cross-entity relations (e.g. promoted_from_staging).
 *
 * SQLite cannot ALTER a CHECK constraint or relax a NOT NULL column in place, so both
 * tables are rebuilt: create `_v2` shadow tables with the final schema, copy every
 * existing row across (ordered_quantity backfilled from the legacy `quantity`), drop the
 * old tables, then rename `_v2` into place. Renaming the parent after the child already
 * points at `..._v2` lets SQLite's default (non-legacy) ALTER TABLE RENAME behavior
 * rewrite the child's FK clause automatically, so the final FK always resolves by name.
 *
 * Never touches inventory. Never edits migrations 007/025/026.
 */
export const migrations: Migration[] = [
  {
    id: "027_outbound_order_core",
    up(db) {
      db.exec(`
        ----------------------------------------------------------------
        -- outbound_orders rebuild
        ----------------------------------------------------------------
        CREATE TABLE outbound_orders_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_no TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN (
              'draft', 'ready', 'planning', 'allocated', 'picking', 'partially_picked',
              'picked', 'shipping', 'partially_shipped', 'shipped', 'completed',
              'on_hold', 'cancelled', 'conflict'
            )),
          order_type TEXT NOT NULL DEFAULT 'manual' CHECK (order_type IN ('manual', 'promoted')),
          priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_ref TEXT,
          warehouse_id INTEGER,
          order_date TEXT,
          required_ship_date TEXT,
          customer_code TEXT,
          customer_name TEXT,
          shipping_name TEXT,
          shipping_address_1 TEXT,
          shipping_address_2 TEXT,
          shipping_city TEXT,
          shipping_postcode TEXT,
          shipping_province TEXT,
          shipping_country TEXT,
          shipping_phone TEXT,
          shipping_email TEXT,
          notes TEXT,
          internal_notes TEXT,
          remark TEXT,
          source_id INTEGER,
          source_system_id TEXT,
          external_order_id TEXT,
          external_order_no TEXT,
          staging_order_id INTEGER,
          total_lines INTEGER NOT NULL DEFAULT 0,
          total_ordered_quantity INTEGER NOT NULL DEFAULT 0,
          on_hold_at TEXT,
          on_hold_by TEXT,
          on_hold_reason TEXT,
          cancelled_at TEXT,
          cancelled_by TEXT,
          cancelled_reason TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
          FOREIGN KEY (source_id) REFERENCES integration_sources(id),
          FOREIGN KEY (staging_order_id) REFERENCES staging_outbound_orders(id)
        );

        INSERT INTO outbound_orders_v2 (
          id, order_no, status, source_type, source_ref, remark, created_by,
          created_at, updated_at, completed_at
        )
        SELECT id, order_no, status, source_type, source_ref, remark, created_by,
               created_at, updated_at, completed_at
        FROM outbound_orders;

        ----------------------------------------------------------------
        -- outbound_order_items rebuild (references outbound_orders_v2 —
        -- the rename below will repoint this FK at the final "outbound_orders" name)
        ----------------------------------------------------------------
        CREATE TABLE outbound_order_items_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER NOT NULL,
          product_id INTEGER NOT NULL,
          location_id INTEGER,
          batch_no TEXT,
          quantity INTEGER NOT NULL,
          line_no INTEGER,
          external_line_id TEXT,
          product_reference_snapshot TEXT,
          barcode_snapshot TEXT,
          description_snapshot TEXT,
          unit_of_measure TEXT,
          ordered_quantity INTEGER NOT NULL DEFAULT 0,
          cancelled_quantity INTEGER NOT NULL DEFAULT 0,
          planned_quantity INTEGER NOT NULL DEFAULT 0,
          allocated_quantity INTEGER NOT NULL DEFAULT 0,
          picked_quantity INTEGER NOT NULL DEFAULT 0,
          shipped_quantity INTEGER NOT NULL DEFAULT 0,
          short_quantity INTEGER NOT NULL DEFAULT 0,
          line_status TEXT NOT NULL DEFAULT 'open' CHECK (line_status IN ('open', 'on_hold', 'cancelled')),
          remark TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (order_id) REFERENCES outbound_orders_v2(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (location_id) REFERENCES locations(id),
          CHECK (quantity > 0)
        );

        INSERT INTO outbound_order_items_v2 (
          id, order_id, product_id, location_id, batch_no, quantity,
          ordered_quantity, remark, created_at, updated_at
        )
        SELECT id, order_id, product_id, location_id, batch_no, quantity,
               quantity, remark, created_at, updated_at
        FROM outbound_order_items;

        DROP TABLE outbound_order_items;
        DROP TABLE outbound_orders;
        ALTER TABLE outbound_orders_v2 RENAME TO outbound_orders;
        ALTER TABLE outbound_order_items_v2 RENAME TO outbound_order_items;

        CREATE UNIQUE INDEX ux_outbound_orders_order_no ON outbound_orders(order_no);
        CREATE INDEX ix_outbound_orders_status ON outbound_orders(status);
        CREATE INDEX ix_outbound_orders_created_at ON outbound_orders(created_at);
        CREATE INDEX ix_outbound_orders_created_id_desc ON outbound_orders(created_at DESC, id DESC);
        CREATE INDEX ix_outbound_orders_external_order_no ON outbound_orders(external_order_no);
        CREATE INDEX ix_outbound_orders_warehouse ON outbound_orders(warehouse_id);
        CREATE UNIQUE INDEX ux_outbound_orders_staging_order_id
          ON outbound_orders(staging_order_id) WHERE staging_order_id IS NOT NULL;

        CREATE UNIQUE INDEX ux_outbound_order_items_line
          ON outbound_order_items(
            order_id,
            product_id,
            location_id,
            ifnull(batch_no, '')
          );
        CREATE UNIQUE INDEX ux_outbound_order_items_external_line
          ON outbound_order_items(order_id, external_line_id) WHERE external_line_id IS NOT NULL;
        CREATE INDEX ix_outbound_order_items_order_id ON outbound_order_items(order_id);

        UPDATE outbound_orders SET
          total_lines = (SELECT COUNT(*) FROM outbound_order_items i WHERE i.order_id = outbound_orders.id),
          total_ordered_quantity = (
            SELECT COALESCE(SUM(ordered_quantity), 0) FROM outbound_order_items i WHERE i.order_id = outbound_orders.id
          );

        ----------------------------------------------------------------
        -- Staging → formal promotion bookkeeping
        ----------------------------------------------------------------
        ALTER TABLE staging_outbound_orders ADD COLUMN promoted_at TEXT;
        ALTER TABLE staging_outbound_orders ADD COLUMN promoted_by TEXT;
        ALTER TABLE staging_outbound_orders ADD COLUMN promoted_outbound_order_id INTEGER
          REFERENCES outbound_orders(id);

        CREATE TABLE outbound_order_core_sequences (
          day TEXT PRIMARY KEY,
          last_seq INTEGER NOT NULL DEFAULT 0
        );

        ----------------------------------------------------------------
        -- Append-only event log
        ----------------------------------------------------------------
        CREATE TABLE outbound_order_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          outbound_order_id INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          from_status TEXT,
          to_status TEXT,
          actor TEXT,
          message TEXT,
          metadata_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE INDEX ix_outbound_order_events_order
          ON outbound_order_events(outbound_order_id, created_at DESC, id DESC);

        ----------------------------------------------------------------
        -- Cross-entity relations (e.g. promoted_from_staging)
        ----------------------------------------------------------------
        CREATE TABLE outbound_order_relations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          outbound_order_id INTEGER NOT NULL,
          from_entity_type TEXT NOT NULL,
          from_entity_id INTEGER NOT NULL,
          to_entity_type TEXT NOT NULL,
          to_entity_id INTEGER NOT NULL,
          relation_type TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (outbound_order_id) REFERENCES outbound_orders(id)
        );
        CREATE INDEX ix_outbound_order_relations_order ON outbound_order_relations(outbound_order_id);
        CREATE UNIQUE INDEX ux_outbound_order_relations_promotion
          ON outbound_order_relations(from_entity_type, from_entity_id, relation_type)
          WHERE relation_type = 'promoted_from_staging';
      `);
    },
  },
];
