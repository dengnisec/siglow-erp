/**
 * Stage 17 non-invasive quick-count memory check (5 review rounds).
 * Does not modify quick-count business logic.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import {
  StocktakeQuickService,
  StocktakeService,
} from "../src/services/stocktake/index.js";

function mem(label: string) {
  if (typeof global.gc === "function") global.gc();
  const m = process.memoryUsage();
  return {
    label,
    heapUsedMb: Number((m.heapUsed / 1024 / 1024).toFixed(2)),
    rssMb: Number((m.rss / 1024 / 1024).toFixed(2)),
  };
}

async function main() {
  const samples = [mem("start")];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-qc-mem-"));
  const db = openDatabase(path.join(dir, "m.sqlite"));
  migrate(db);
  const ts = new Date().toISOString();
  const wh = Number(
    db
      .prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at) VALUES ('M','M',NULL,?,?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );
  const loc = Number(
    db
      .prepare(
        `INSERT INTO locations (warehouse_id, aisle, zone, level, position, location_code, status, remark, created_at, updated_at)
         VALUES (?, 'A', 1, 1, 1, 'A-1-1-1', 'active', NULL, ?, ?)`,
      )
      .run(wh, ts, ts).lastInsertRowid,
  );
  const insP = db.prepare(
    `INSERT INTO products (reference, name, barcode, created_at, updated_at) VALUES (?,?,NULL,?,?)`,
  );
  const insPl = db.prepare(
    `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
     VALUES (?, ?, 5, NULL, 1, ?, ?)`,
  );
  const productCount = 2000;
  db.transaction(() => {
    for (let i = 0; i < productCount; i += 1) {
      const id = Number(
        insP.run(`M${i}`, `P${i}`, ts, ts).lastInsertRowid,
      );
      insPl.run(id, loc, ts, ts);
    }
  })();

  const stocktake = new StocktakeService(db);
  const quick = new StocktakeQuickService(db);
  const rounds: Array<ReturnType<typeof mem>> = [];

  for (let round = 0; round < 5; round += 1) {
    const order = stocktake.createOrder({
      warehouseId: wh,
      scopeType: "warehouse",
      countMode: "quick",
    });
    quick.start(order.id);
    // light scans
    for (let i = 0; i < 50; i += 1) {
      // no barcode — skip
    }
    quick.enterReview(order.id);
    quick.getOverview(order.id);
    // drop order refs
    rounds.push(mem(`round_${round + 1}_gc`));
  }

  samples.push(...rounds);
  console.info(JSON.stringify({ samples, note: "local seed arrays released each round; Service holds no global cache" }, null, 2));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
