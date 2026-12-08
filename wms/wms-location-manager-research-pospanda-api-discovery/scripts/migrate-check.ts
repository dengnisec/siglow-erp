/**
 * Opens an in-memory DB, runs migrations, prints applied ids and schema summary.
 */
import {
  listAppliedMigrations,
  openMemoryDatabase,
} from "../src/db/index.js";

const db = openMemoryDatabase();
const applied = listAppliedMigrations(db);

const tables = db
  .prepare(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
     ORDER BY name`,
  )
  .all() as Array<{ name: string }>;

const indexes = db
  .prepare(
    `SELECT name, tbl_name, sql FROM sqlite_master
     WHERE type = 'index' AND name NOT LIKE 'sqlite_%'
     ORDER BY name`,
  )
  .all() as Array<{ name: string; tbl_name: string; sql: string | null }>;

const foreignKeys = db.pragma("foreign_keys", { simple: true });

const productLocationFks = db
  .prepare("PRAGMA foreign_key_list(product_locations)")
  .all() as Array<{ table: string; from: string; to: string; on_delete: string }>;

const requiredTables = [
  "inbound_order_items",
  "inbound_order_sequences",
  "inbound_orders",
  "inventory_transactions",
  "locations",
  "outbound_order_items",
  "outbound_order_sequences",
  "outbound_orders",
  "product_locations",
  "products",
  "schema_migrations",
  "shelf_templates",
  "stocktake_items",
  "stocktake_order_sequences",
  "stocktake_orders",
  "transfer_order_items",
  "transfer_order_sequences",
  "transfer_orders",
  "warehouse_aisles",
  "warehouses",
];
const missingTables = requiredTables.filter(
  (name) => !tables.some((t) => t.name === name),
);
if (missingTables.length > 0) {
  throw new Error(`Missing tables: ${missingTables.join(", ")}`);
}

const requiredIndexes = [
  "ux_products_reference",
  "ux_products_barcode",
  "ux_product_locations_product_location_batch",
  "ux_locations_coords",
  "ix_products_name",
];
const missingIndexes = requiredIndexes.filter(
  (name) => !indexes.some((i) => i.name === name),
);
if (missingIndexes.length > 0) {
  throw new Error(`Missing indexes: ${missingIndexes.join(", ")}`);
}

const batchIndex = indexes.find(
  (i) => i.name === "ux_product_locations_product_location_batch",
);
if (!batchIndex?.sql?.toLowerCase().includes("ifnull")) {
  throw new Error(
    "ux_product_locations_product_location_batch must use ifnull for NULL batch_no",
  );
}

if (foreignKeys !== 1) {
  throw new Error(`foreign_keys expected 1, got ${foreignKeys}`);
}

const fkTargets = new Set(
  productLocationFks.map((fk) => `${fk.from}->${fk.table}.${fk.to}:${fk.on_delete}`),
);
const expectedFks = [
  "product_id->products.id:CASCADE",
  "location_id->locations.id:CASCADE",
];
for (const expected of expectedFks) {
  if (![...fkTargets].some((t) => t.toLowerCase() === expected.toLowerCase())) {
    throw new Error(
      `Missing/incorrect FK on product_locations: ${expected}; got ${[...fkTargets].join(", ")}`,
    );
  }
}

console.log("foreign_keys:", foreignKeys);
console.log("applied_migrations:", applied.join(", ") || "(none)");
console.log(
  "tables:",
  tables.map((t) => t.name).join(", "),
);
console.log(
  "indexes:",
  indexes.map((i) => `${i.name}(${i.tbl_name})`).join(", "),
);
console.log(
  "product_locations_fks:",
  productLocationFks
    .map((fk) => `${fk.from}->${fk.table}(${fk.to}) ON DELETE ${fk.on_delete}`)
    .join("; "),
);

db.close();
console.log("migrate-check: OK");
