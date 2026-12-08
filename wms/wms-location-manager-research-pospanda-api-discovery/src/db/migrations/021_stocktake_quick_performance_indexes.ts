import type { Migration } from "./001_warehouses_locations.js";

/**
 * Stage 16.2.1: Quick Count performance indexes.
 * Note: migration id 011 is already used by mobile; this is append-only 021.
 */
export const migrations: Migration[] = [
  {
    id: "021_stocktake_quick_performance_indexes",
    up(db) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS ix_stocktake_quick_entries_order_barcode
          ON stocktake_quick_entries(stocktake_order_id, barcode);

        CREATE INDEX IF NOT EXISTS ix_stocktake_quick_entries_order_barcode_scanned
          ON stocktake_quick_entries(
            stocktake_order_id, barcode, scanned_at DESC, id DESC
          );

        CREATE INDEX IF NOT EXISTS ix_stocktake_quick_entries_order_product_active
          ON stocktake_quick_entries(stocktake_order_id, product_id)
          WHERE voided_at IS NULL;

        CREATE INDEX IF NOT EXISTS ix_stocktake_quick_entries_order_void_scanned
          ON stocktake_quick_entries(
            stocktake_order_id, voided_at, scanned_at DESC, id DESC
          );

        CREATE INDEX IF NOT EXISTS ix_product_locations_location_product
          ON product_locations(location_id, product_id);
      `);
    },
  },
];
