/**
 * Dev-only demo seed (Stage 4–6). Idempotent.
 * Usage: npm run seed:demo
 *
 * Stage 6 barcodes:
 * - 8053630050015  single location
 * - 8053630050020  multi location (same warehouse)
 * - 8053630050030  cross-warehouse
 * - 8053630050050  product exists, no locations
 * - 8053630050060  zero-stock location
 * - ABC905001XYZ   Code 128 style alphanumeric
 * - 9999999999999  intentionally absent (manual not-found test)
 */
import fs from "node:fs";
import path from "node:path";
import { openDatabase } from "../src/db/connection.js";
import { ProductLocationRepository } from "../src/db/repositories/ProductLocationRepository.js";
import { ProductRepository } from "../src/db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../src/db/repositories/WarehouseRepository.js";
import { LocationGenerationService } from "../src/services/LocationGenerationService.js";
import { LocationRepository } from "../src/db/repositories/LocationRepository.js";

const dbPath =
  process.env.WMS_DB_PATH ??
  path.join(process.cwd(), "data", "wms-dev.sqlite");

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = openDatabase(dbPath, { wal: true, busyTimeoutMs: 5000 });
const warehouses = new WarehouseRepository(db);
const locations = new LocationRepository(db);
const products = new ProductRepository(db);
const productLocations = new ProductLocationRepository(db);
const generator = new LocationGenerationService(db);

function ensureWarehouse(code: string, name: string) {
  return (
    warehouses.findByCode(code) ??
    warehouses.create({ code, name, remark: "Stage 6 demo seed" })
  );
}

function ensureProduct(
  reference: string,
  name: string,
  barcode: string | null,
) {
  const existing = products.findByReference(reference);
  if (existing) {
    if (barcode !== null && existing.barcode !== barcode) {
      return products.update(existing.id, { barcode });
    }
    return existing;
  }
  return products.create({ reference, name, barcode });
}

function ensureLink(
  productId: number,
  locationId: number,
  quantity: number,
  batchNo: string | null,
) {
  const existing = productLocations.findByProductLocationBatch(
    productId,
    locationId,
    batchNo,
  );
  if (existing) return existing;
  return productLocations.create({
    product_id: productId,
    location_id: locationId,
    quantity,
    batch_no: batchNo,
  });
}

/** Keep only the given location links for a product (Stage 6 single-loc fix). */
function retainOnlyLinks(
  productId: number,
  keep: Array<{ locationId: number; batchNo: string | null }>,
) {
  const keepKeys = new Set(
    keep.map((k) => `${k.locationId}::${k.batchNo ?? ""}`),
  );
  for (const row of productLocations.listByProduct(productId)) {
    const key = `${row.location_id}::${row.batch_no ?? ""}`;
    if (!keepKeys.has(key)) {
      productLocations.deleteById(row.id);
    }
  }
}

const warehouse = ensureWarehouse("DEMO-WH", "Demo Warehouse");
const warehouse2 = ensureWarehouse("DEMO-WH2", "Demo Warehouse 2");
const emptyWh = ensureWarehouse("DEMO-EMPTY", "Empty Warehouse");

generator.generate({
  warehouseId: warehouse.id,
  aisleStart: "Z",
  aisleEnd: "Z",
  zoneStart: 1,
  zoneEnd: 1,
  levelStart: 1,
  levelEnd: 3,
  positionStart: 1,
  positionEnd: 4,
});

const irregular: Array<[number, number]> = [
  [1, 1],
  [1, 2],
  [2, 1],
  [2, 3],
  [3, 2],
];
for (const [level, position] of irregular) {
  locations.tryInsert({
    warehouse_id: warehouse.id,
    aisle: "AA",
    zone: 1,
    level,
    position,
  });
}

generator.generate({
  warehouseId: warehouse.id,
  aisleStart: "AB",
  aisleEnd: "AB",
  zoneStart: 1,
  zoneEnd: 2,
  levelStart: 1,
  levelEnd: 2,
  positionStart: 1,
  positionEnd: 3,
});

generator.generate({
  warehouseId: warehouse2.id,
  aisleStart: "A",
  aisleEnd: "A",
  zoneStart: 1,
  zoneEnd: 1,
  levelStart: 1,
  levelEnd: 2,
  positionStart: 1,
  positionEnd: 2,
});

const bulb = ensureProduct("905001", "球泡灯A60", "8053630050015");
const single = ensureProduct("905010", "单货位灯", "8053630050010");
const multiLoc = ensureProduct("905020", "双货位灯", "8053630050020");
const crossWh = ensureProduct("905030", "跨仓灯 CrossLamp", "8053630050030");
const multiBatch = ensureProduct("905040", "多批次灯", "8053630050040");
const unassigned = ensureProduct("905050", "未分配灯", "8053630050050");
const zeroStock = ensureProduct("905060", "零库存灯", "8053630050060");
const code128 = ensureProduct("905070", "Code128样例", "ABC905001XYZ");

const zLoc = locations.findByCoordinates(warehouse.id, "Z", 1, 2, 1)!;
const aaLoc = locations.findByCoordinates(warehouse.id, "AA", 1, 1, 1)!;
const abLoc = locations.findByCoordinates(warehouse.id, "AB", 1, 1, 1)!;
const abZ2 = locations.findByCoordinates(warehouse.id, "AB", 2, 1, 2)!;
const wh2Loc = locations.findByCoordinates(warehouse2.id, "A", 1, 1, 1)!;
const zeroLoc = locations.findByCoordinates(warehouse.id, "Z", 1, 1, 4)!;

// 8053630050015: single location only (Stage 6)
ensureLink(bulb.id, zLoc.id, 5, null);
retainOnlyLinks(bulb.id, [{ locationId: zLoc.id, batchNo: null }]);

// another single-location product
ensureLink(single.id, abLoc.id, 3, null);
retainOnlyLinks(single.id, [{ locationId: abLoc.id, batchNo: null }]);

// multi location same warehouse
ensureLink(multiLoc.id, zLoc.id, 1, "B1");
ensureLink(multiLoc.id, abZ2.id, 4, "B1");
retainOnlyLinks(multiLoc.id, [
  { locationId: zLoc.id, batchNo: "B1" },
  { locationId: abZ2.id, batchNo: "B1" },
]);

// cross warehouse
ensureLink(crossWh.id, aaLoc.id, 2, null);
ensureLink(crossWh.id, wh2Loc.id, 7, "CW-1");
retainOnlyLinks(crossWh.id, [
  { locationId: aaLoc.id, batchNo: null },
  { locationId: wh2Loc.id, batchNo: "CW-1" },
]);

// multi batch same location
ensureLink(multiBatch.id, abLoc.id, 3, "BATCH-1");
ensureLink(multiBatch.id, abLoc.id, 4, "BATCH-2");
retainOnlyLinks(multiBatch.id, [
  { locationId: abLoc.id, batchNo: "BATCH-1" },
  { locationId: abLoc.id, batchNo: "BATCH-2" },
]);

// unassigned: ensure no location rows
for (const row of productLocations.listByProduct(unassigned.id)) {
  productLocations.deleteById(row.id);
}

// zero stock relation
ensureLink(zeroStock.id, zeroLoc.id, 0, null);
retainOnlyLinks(zeroStock.id, [{ locationId: zeroLoc.id, batchNo: null }]);

// Code 128 alphanumeric barcode → single location
ensureLink(code128.id, aaLoc.id, 2, null);
retainOnlyLinks(code128.id, [{ locationId: aaLoc.id, batchNo: null }]);

// blocked exception sample — keep stock on blocked cell for Stage 7 audit
const blockedLoc = locations.findByCoordinates(warehouse.id, "Z", 1, 3, 4);
if (blockedLoc) {
  if (blockedLoc.status !== "blocked") {
    locations.update(blockedLoc.id, { status: "blocked" });
  }
  const blockedStock = ensureProduct(
    "905080",
    "封锁位库存灯",
    "8053630050080",
  );
  ensureLink(blockedStock.id, blockedLoc.id, 2, null);
  retainOnlyLinks(blockedStock.id, [
    { locationId: blockedLoc.id, batchNo: null },
  ]);
}

// Stage 7: intentional location_code mismatch (unique still holds)
const mismatchLoc = locations.findByCoordinates(warehouse.id, "AB", 1, 2, 3);
if (mismatchLoc && mismatchLoc.location_code !== "MISMATCH-AB") {
  db.prepare("UPDATE locations SET location_code = ? WHERE id = ?").run(
    "MISMATCH-AB",
    mismatchLoc.id,
  );
}

// Stage 7: non-normalized batch via raw insert (bypass repository)
const padProduct = ensureProduct("905090", "空格批次灯", "8053630050090");
const padLoc = locations.findByCoordinates(warehouse.id, "Z", 1, 2, 2)!;
const existingPad = db
  .prepare(
    `SELECT id FROM product_locations
     WHERE product_id = ? AND location_id = ? AND batch_no = ?`,
  )
  .get(padProduct.id, padLoc.id, "  LOT-PAD  ") as { id: number } | undefined;
if (!existingPad) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO product_locations
       (product_id, location_id, quantity, batch_no, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(padProduct.id, padLoc.id, 1, "  LOT-PAD  ", now, now);
}

void emptyWh;

console.log(`seed-demo: OK → ${dbPath}`);
console.log(
  `warehouses=DEMO-WH,DEMO-WH2,DEMO-EMPTY locations≈${locations.listByWarehouse(warehouse.id).length + locations.listByWarehouse(warehouse2.id).length}`,
);
console.log(
  "Stage6 barcodes: 8053630050015(single) 8053630050020(multi) 8053630050030(cross) 8053630050050(unassigned) 8053630050060(zero) ABC905001XYZ(code128) 9999999999999(missing)",
);
console.log(
  "Stage7 audit: DEMO-EMPTY, blocked+stock@Z-01-03-04, MISMATCH-AB location_code, padded batch LOT-PAD",
);
db.close();
