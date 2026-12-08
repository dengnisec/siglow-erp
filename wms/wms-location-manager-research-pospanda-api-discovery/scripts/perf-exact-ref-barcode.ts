/** Quick exact Reference/Barcode timing after product_id resolve fix. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { InventoryAuditService } from "../src/services/inventoryAudit/index.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-ref-"));
const db = openDatabase(path.join(dir, "t.sqlite"));
migrate(db);
const ts = new Date().toISOString();
const wh = Number(
  db
    .prepare(
      `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
       VALUES ('A','A',NULL,?,?)`,
    )
    .run(ts, ts).lastInsertRowid,
);
const loc = Number(
  db
    .prepare(
      `INSERT INTO locations (
         warehouse_id, aisle, zone, level, position, location_code,
         status, remark, created_at, updated_at
       ) VALUES (?, 'A', 1, 1, 1, 'A-01-01-01', 'active', NULL, ?, ?)`,
    )
    .run(wh, ts, ts).lastInsertRowid,
);
const products: number[] = [];
db.transaction(() => {
  const ins = db.prepare(
    `INSERT INTO products (reference, name, barcode, created_at, updated_at)
     VALUES (?,?,?,?,?)`,
  );
  for (let i = 0; i < 100_000; i += 1) {
    products.push(
      Number(
        ins.run(
          `P${String(i).padStart(6, "0")}`,
          `n${i}`,
          `805${String(i).padStart(10, "0")}`,
          ts,
          ts,
        ).lastInsertRowid,
      ),
    );
  }
})();
const ins = db.prepare(
  `INSERT INTO inventory_transactions (
     product_id, location_id, batch_no, quantity_delta, quantity_after,
     source_type, source_ref, remark, created_at, transaction_no, transaction_type,
     warehouse_id, quantity_before, revision_before, revision_after,
     source_id, source_line_id, correlation_id, operator_id, operator_name_snapshot,
     device_ref, reason
   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
);
db.transaction(() => {
  for (let i = 0; i < 1_000_000; i += 1) {
    const before = 10;
    const delta = 1;
    ins.run(
      products[i % products.length]!,
      loc,
      null,
      delta,
      before + delta,
      "inbound_order",
      `S${i}`,
      null,
      "2026-01-01T00:00:00.000Z",
      `INVTX-${i}`,
      "inbound",
      wh,
      before,
      1,
      2,
      null,
      null,
      `c${i}`,
      "op",
      "Op",
      "D",
      null,
    );
  }
})();

const audit = new InventoryAuditService(db);
function timed(label: string, fn: () => void) {
  const samples: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(Number((performance.now() - t0).toFixed(2)));
  }
  samples.sort((a, b) => a - b);
  console.log(label, { p50: samples[2], p95: samples[4], samples });
}

timed("ref", () => {
  audit.listTransactionsPage(
    { allTime: true, productReference: "P000001" },
    undefined,
    100,
    { field: "created_at", direction: "desc" },
    { paginationMode: "keyset" },
  );
});
timed("barcode", () => {
  audit.listTransactionsPage(
    { allTime: true, barcode: "8050000000001" },
    undefined,
    100,
    { field: "created_at", direction: "desc" },
    { paginationMode: "keyset" },
  );
});
console.log(
  "explain",
  db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT t.id FROM inventory_transactions t
       WHERE t.product_id = ?
       ORDER BY t.created_at DESC, t.id DESC LIMIT 100`,
    )
    .all(products[1]),
);
db.close();
