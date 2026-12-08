import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 18.2: lightweight fixture table backing the mock ERP sales-order sync scenario.
 * The real WMS OutboundOrder status model (draft/picking/completed/cancelled) is too coarse
 * to exercise ERP order-conflict rules (reserved/allocated/picking/partially_picked/shipped),
 * so IntegrationService tracks a richer simulated status here — dev/test fixture data only,
 * never read by production outbound flows.
 */
export const migrations: Migration[] = [
  {
    id: "025_integration_fixture_orders",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS integration_fixture_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          external_ref TEXT NOT NULL UNIQUE,
          wms_entity_type TEXT NOT NULL DEFAULT 'outbound_order',
          wms_entity_id INTEGER,
          fixture_status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (fixture_status IN (
            'draft', 'imported', 'ready', 'reserved', 'allocated',
            'picking', 'partially_picked', 'shipped', 'completed', 'cancelled'
          ))
        );
      `);
    },
  },
];
