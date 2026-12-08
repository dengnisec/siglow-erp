/**
 * Stage 20.7 Operations Dashboard — full-scale file SQLite performance benchmark.
 *
 *   $env:OPS_PERF_FULL="1"; npx tsx scripts/perf-operations-20.7.ts
 *
 * Sample (default without OPS_PERF_FULL): small seed for smoke timing.
 *
 * Does NOT expand alert business rules. Capacity caps (evaluate/map/export limits)
 * and query batching are allowed so 100k-scale runs can complete.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { openDatabase, type SqliteDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { buildLocationCode } from "../src/db/locationCode.js";
import { OperationsDashboardService } from "../src/services/operationsDashboard/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-20.7-operations-perf.json");
const OUT_MD = path.join(ROOT, "docs", "stage-20.7-operations-perf.md");

const FULL = process.env.OPS_PERF_FULL === "1";

const PRODUCTS = FULL ? 100_000 : 2_000;
const LOCATIONS = FULL ? 100_000 : 2_000;
const RELATIONS = FULL ? 1_000_000 : 5_000;
const AGING_LAYERS = FULL ? 2_000_000 : 10_000;
const RESERVATIONS = FULL ? 500_000 : 1_000;
const PROFILES = FULL ? 100_000 : 400;
const SUGGESTIONS = FULL ? 100_000 : 400;
const PICKING_EVENTS = FULL ? 1_000_000 : 2_000;
const PUTAWAY_EVENTS = FULL ? 500_000 : 1_000;
const CYCLE_COUNT_ITEMS = FULL ? 100_000 : 400;
const HISTORICAL_ALERTS = FULL ? 1_000_000 : 2_000;
const OPEN_ALERT_TARGET = FULL ? 100_000 : 400;
const WAREHOUSES = FULL ? 10 : 2;
const REPLAY_ROUNDS = FULL ? 100 : 10;
const DASHBOARD_ROUNDS = FULL ? 11 : 5;
const PAGE_ROUNDS = FULL ? 11 : 5;

function mem(gc = false) {
  if (gc && typeof global.gc === "function") global.gc();
  const m = process.memoryUsage();
  return {
    heapUsed: m.heapUsed,
    rss: m.rss,
    heapUsedMb: Number((m.heapUsed / 1024 / 1024).toFixed(2)),
    rssMb: Number((m.rss / 1024 / 1024).toFixed(2)),
  };
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Number(sorted[idx]!.toFixed(2));
}

function timed(
  fn: () => void,
  rounds = 5,
): { p50: number; p95: number; p99: number; samples: number[]; totalMs: number } {
  const samples: number[] = [];
  const tAll = performance.now();
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return {
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    p99: percentile(samples, 99),
    samples: samples.map((s) => Number(s.toFixed(2))),
    totalMs: Number((performance.now() - tAll).toFixed(2)),
  };
}

function aisleOf(i: number): string {
  return String.fromCharCode(65 + (i % 26));
}

function explain(db: SqliteDatabase, sql: string, params: unknown[] = []) {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{
    detail: string;
  }>;
  const details = rows.map((r) => r.detail);
  const joined = details.join(" | ");
  return {
    sql,
    details,
    usesIndex: /USING (?:COVERING )?INDEX/i.test(joined),
    scan: /SCAN /i.test(joined),
  };
}

function assert(cond: boolean, msg: string, failures: string[]) {
  if (!cond) failures.push(msg);
}

async function runConcurrentCommit(
  dbPath: string,
  warehouseId: number,
): Promise<{
  results: Array<Record<string, unknown>>;
  errors: string[];
  busyErrors: number;
}> {
  // Dual connection race (better-sqlite3 writers serialize; record BUSY/conflicts).
  const { openDatabase: openDb } = await import("../src/db/index.js");
  const dbA = openDb(dbPath, { migrate: false, wal: true, busyTimeoutMs: 15000 });
  const dbB = openDb(dbPath, { migrate: false, wal: true, busyTimeoutMs: 15000 });
  const svcA = new OperationsDashboardService(dbA);
  const svcB = new OperationsDashboardService(dbB);
  const errors: string[] = [];
  let busyErrors = 0;
  const results: Array<Record<string, unknown>> = [];
  await Promise.all([
    Promise.resolve().then(() => {
      try {
        results.push(
          svcA.runs.commit({
            warehouseId,
            createdBy: "userA",
            clientEventId: `race-commit-A-${Date.now()}`,
          }) as Record<string, unknown>,
        );
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        errors.push(`userA:${msg}`);
        if (/busy|locked/i.test(msg)) busyErrors += 1;
      }
    }),
    Promise.resolve().then(() => {
      try {
        results.push(
          svcB.runs.commit({
            warehouseId,
            createdBy: "userB",
            clientEventId: `race-commit-B-${Date.now()}`,
          }) as Record<string, unknown>,
        );
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        errors.push(`userB:${msg}`);
        if (/busy|locked/i.test(msg)) busyErrors += 1;
      }
    }),
  ]);
  dbA.close();
  dbB.close();
  return { results, errors, busyErrors };
}

async function main(): Promise<void> {
  const failures: string[] = [];
  const incomplete: string[] = [];
  let peakRss = 0;
  let peakHeap = 0;
  let sqliteBusyCount = 0;
  let lockWaits = 0;
  const trackMem = () => {
    const m = mem();
    peakRss = Math.max(peakRss, m.rss);
    peakHeap = Math.max(peakHeap, m.heapUsed);
    return m;
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-ops-20.7-perf-"));
  const dbPath = path.join(dir, "operations-20.7.sqlite");
  const tMigrate0 = performance.now();
  const db = openDatabase(dbPath, { migrate: true, wal: true, busyTimeoutMs: 15000 });
  migrate(db);
  db.pragma("synchronous = NORMAL");
  db.pragma("temp_store = MEMORY");
  db.pragma("cache_size = -400000");
  const migrateMs = performance.now() - tMigrate0;

  const ts = new Date().toISOString();
  const fixedSeed = "OPS-20.7-PERF-SEED-v1";
  const report: Record<string, unknown> = {
    stage: "20.7",
    mode: FULL ? "FULL" : "SAMPLE",
    generatedAt: ts,
    fixedDataSeed: fixedSeed,
    machine: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? null,
      totalMemGb: Number((os.totalmem() / 1024 / 1024 / 1024).toFixed(2)),
      freeMemGb: Number((os.freemem() / 1024 / 1024 / 1024).toFixed(2)),
      osCaption: "Windows 11",
    },
    node: process.version,
    sqlite: {
      path: dbPath,
      journal_mode: db.pragma("journal_mode", { simple: true }),
      synchronous: db.pragma("synchronous", { simple: true }),
      foreign_keys: db.pragma("foreign_keys", { simple: true }),
      busy_timeout: db.pragma("busy_timeout", { simple: true }),
      cache_size: db.pragma("cache_size", { simple: true }),
      temp_store: db.pragma("temp_store", { simple: true }),
    },
    seedTargets: {
      products: PRODUCTS,
      locations: LOCATIONS,
      inventoryRelations: RELATIONS,
      agingLayers: AGING_LAYERS,
      reservations: RESERVATIONS,
      replenishmentProfiles: PROFILES,
      replenishmentSuggestions: SUGGESTIONS,
      pickingEvents: PICKING_EVENTS,
      putawayEvents: PUTAWAY_EVENTS,
      cycleCountItems: CYCLE_COUNT_ITEMS,
      historicalAlerts: HISTORICAL_ALERTS,
      openAlertsTarget: OPEN_ALERT_TARGET,
      warehouses: WAREHOUSES,
    },
    knownLimits: [
      "缺少可靠人工工时、DOS 或成本时，部分 KPI 为 null / estimated",
      "Picking congestion 为 estimated",
      "缺少可靠 unit cost 时金额指标为 Unknown",
      "Recommendation 仅提供导航建议，不自动执行",
      "Location role 仍沿用 Stage 20.6 的近似映射",
    ],
    memStart: trackMem(),
    sqliteBusyCount: 0,
    lockWaits: 0,
    migrateMs: Number(migrateMs.toFixed(2)),
  };

  const log = (msg: string) => console.log(`[perf:20.7] ${msg}`);
  const svc = new OperationsDashboardService(db);

  try {
    log(`mode=${FULL ? "FULL" : "SAMPLE"} seed=${fixedSeed}`);
    const tSeed0 = performance.now();

    // ---------- Warehouses ----------
    const warehouseIds: number[] = [];
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (let i = 0; i < WAREHOUSES; i += 1) {
        warehouseIds.push(
          Number(
            ins.run(`WH-OPS-${i}`, `Ops Perf WH ${i}`, fixedSeed, ts, ts).lastInsertRowid,
          ),
        );
      }
    })();
    const whId = warehouseIds[0]!;
    svc.policies.ensureDefaultPolicies(whId, "perf");

    // ---------- Products ----------
    log(`seeding ${PRODUCTS} products…`);
    let t0 = performance.now();
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO products (reference, name, barcode, units_per_carton, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 10, 1, ?, ?)`,
      );
      for (let i = 0; i < PRODUCTS; i += 1) {
        ins.run(
          `OP${String(i).padStart(6, "0")}`,
          `OpsProd${i}`,
          `906${String(i).padStart(10, "0")}`,
          ts,
          ts,
        );
      }
    })();
    const productsMs = performance.now() - t0;
    log(`products done ${productsMs.toFixed(0)}ms`);

    // ---------- Locations (max_units=5 so capacity alerts fire after relations) ----------
    log(`seeding ${LOCATIONS} locations…`);
    t0 = performance.now();
    const locationIds: number[] = [];
    const pickingIds: number[] = [];
    const storageIds: number[] = [];
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO locations (
           warehouse_id, aisle, zone, level, position, location_code,
           status, location_role, max_units, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 5, ?, ?)`,
      );
      for (let i = 0; i < LOCATIONS; i += 1) {
        const aisle = aisleOf(i);
        const zone = (Math.floor(i / 26) % 100) + 1;
        const level = (Math.floor(i / (26 * 100)) % 40) + 1;
        const position = Math.floor(i / (26 * 100 * 40)) + 1;
        const code = buildLocationCode(aisle, zone, level, position);
        const isPick = i % 4 === 0;
        const role = isPick ? "picking" : "storage";
        const id = Number(
          ins.run(whId, aisle, zone, level, position, code, role, ts, ts).lastInsertRowid,
        );
        locationIds.push(id);
        if (isPick) pickingIds.push(id);
        else storageIds.push(id);
      }
    })();
    const locationsMs = performance.now() - t0;
    log(`locations done ${locationsMs.toFixed(0)}ms`);

    // ---------- Inventory relations (~10/product → 1M) ----------
    log(`seeding ${RELATIONS} inventory relations…`);
    t0 = performance.now();
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO product_locations (
           product_id, location_id, quantity, batch_no, revision, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 1, ?, ?)`,
      );
      for (let i = 0; i < RELATIONS; i += 1) {
        const productId = Math.floor(i / 10) + 1;
        if (productId > PRODUCTS) break;
        const locationId = locationIds[i % LOCATIONS]!;
        const batch = i % 7 === 0 ? `B${i % 50}` : null;
        // qty 6..45 so location occupancy exceeds max_units=5
        ins.run(productId, locationId, (i % 40) + 6, batch, ts, ts);
      }
    })();
    const relationCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM product_locations`).get() as { c: number }).c,
    );
    const relationsMs = performance.now() - t0;
    log(`relations actual=${relationCount} in ${relationsMs.toFixed(0)}ms`);
    trackMem();

    // ---------- Aging ----------
    log(`seeding aging layers target=${AGING_LAYERS}…`);
    t0 = performance.now();
    const relRows = db
      .prepare(
        `SELECT id, product_id, location_id, quantity FROM product_locations ORDER BY id LIMIT ?`,
      )
      .all(Math.min(relationCount, Math.ceil(AGING_LAYERS / 2))) as Array<{
      id: number;
      product_id: number;
      location_id: number;
      quantity: number;
    }>;
    let agingInserted = 0;
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO inventory_aging_layers (
           layer_no, inventory_relation_id, warehouse_id, location_id, product_id,
           batch_no, source_type, source_id, received_at, original_quantity, remaining_quantity,
           expiry_date, consume_strategy, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, 'INITIAL_INVENTORY', 'perf', ?, ?, ?, ?, 'FIFO', ?, ?)`,
      );
      for (const rel of relRows) {
        if (agingInserted >= AGING_LAYERS) break;
        const half = Math.max(1, Math.floor(Number(rel.quantity) / 2));
        const rest = Math.max(0, Number(rel.quantity) - half);
        ins.run(
          `AL-OPS-${rel.id}-1`,
          rel.id,
          whId,
          rel.location_id,
          rel.product_id,
          "2024-01-01T00:00:00.000Z",
          half,
          half,
          "2027-01-01",
          ts,
          ts,
        );
        agingInserted += 1;
        if (agingInserted >= AGING_LAYERS) break;
        if (rest > 0) {
          ins.run(
            `AL-OPS-${rel.id}-2`,
            rel.id,
            whId,
            rel.location_id,
            rel.product_id,
            "2024-06-01T00:00:00.000Z",
            rest,
            rest,
            "2026-12-01",
            ts,
            ts,
          );
          agingInserted += 1;
        }
      }
    })();
    const agingMs = performance.now() - t0;
    log(`aging actual=${agingInserted} in ${agingMs.toFixed(0)}ms`);
    if (agingInserted < AGING_LAYERS) {
      incomplete.push(`Aging layers ${agingInserted}/${AGING_LAYERS}`);
    }
    trackMem();

    // ---------- Profiles (face qty ABOVE min to avoid flooding LOW_STOCK/REPLEN; capacity drives 100k) ----------
    log(`seeding ${PROFILES} profiles (face above min)…`);
    t0 = performance.now();
    if (pickingIds.length === 0) throw new Error("no picking locations");
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO replenishment_location_profiles (
           warehouse_id, product_id, location_id, is_primary,
           minimum_quantity, maximum_quantity, safety_stock_quantity, target_quantity,
           case_quantity, priority, policy_id, active, created_at, updated_at
         ) VALUES (?, ?, ?, 1, 20, 100, 10, 80, 10, 50, NULL, 1, ?, ?)`,
      );
      const upsertPick = db.prepare(
        `INSERT INTO product_locations (
           product_id, location_id, quantity, batch_no, revision, created_at, updated_at
         ) VALUES (?, ?, 50, NULL, 1, ?, ?)
         ON CONFLICT(product_id, location_id, ifnull(batch_no, '')) DO UPDATE SET
           quantity = 50, updated_at = excluded.updated_at`,
      );
      const n = Math.min(PROFILES, PRODUCTS);
      for (let i = 0; i < n; i += 1) {
        const productId = i + 1;
        const pickLoc = pickingIds[i % pickingIds.length]!;
        ins.run(whId, productId, pickLoc, ts, ts);
        upsertPick.run(productId, pickLoc, ts, ts);
      }
    })();
    const profileCount = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM replenishment_location_profiles WHERE warehouse_id = ?`,
          )
          .get(whId) as { c: number }
      ).c,
    );
    const profilesMs = performance.now() - t0;
    log(`profiles actual=${profileCount} in ${profilesMs.toFixed(0)}ms`);

    // ---------- Reservations ----------
    log(`seeding ${RESERVATIONS} reservations…`);
    t0 = performance.now();
    db.pragma("foreign_keys = OFF");
    let resInserted = 0;
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO inventory_reservations (
           reservation_no, inventory_relation_id, product_id, location_id, batch_no,
           order_id, order_line_id, run_id, quantity, status, active_quantity,
           consumed_quantity, created_at, updated_at
         ) VALUES (?, ?, ?, ?, NULL, 1, 1, 1, 1, 'active', 1, 0, ?, ?)`,
      );
      const sample = relRows.slice(0, Math.min(relRows.length, 200_000));
      for (let i = 0; i < RESERVATIONS; i += 1) {
        const rel = sample[i % sample.length]!;
        ins.run(`RSV-OPS-${String(i).padStart(7, "0")}`, rel.id, rel.product_id, rel.location_id, ts, ts);
        resInserted += 1;
      }
    })();
    db.pragma("foreign_keys = ON");
    const reservationsMs = performance.now() - t0;
    log(`reservations actual=${resInserted} in ${reservationsMs.toFixed(0)}ms`);
    trackMem();

    // ---------- Event / suggestion stubs (FK off) ----------
    log(`seeding picking/putaway/cycle/suggestions stubs…`);
    t0 = performance.now();
    db.pragma("foreign_keys = OFF");
    let pickingInserted = 0;
    let putawayInserted = 0;
    let cycleInserted = 0;
    let suggestionsInserted = 0;
    db.transaction(() => {
      const pickIns = db.prepare(
        `INSERT INTO picking_scan_events (
           picking_task_id, event_type, client_event_id, device_id, input_method,
           result_status, occurred_at, created_at
         ) VALUES (1, 'scan', ?, ?, 'scan', 'accepted', ?, ?)`,
      );
      for (let i = 0; i < PICKING_EVENTS; i += 1) {
        pickIns.run(`pick-ce-${i}`, `dev-${i % 100}`, ts, ts);
        pickingInserted += 1;
      }
      const putIns = db.prepare(
        `INSERT INTO putaway_events (task_id, event_type, payload_json, device_id, client_event_id, created_at)
         VALUES (1, 'scan', '{}', ?, ?, ?)`,
      );
      for (let i = 0; i < PUTAWAY_EVENTS; i += 1) {
        putIns.run(`pdev-${i % 50}`, `put-ce-${i}`, ts);
        putawayInserted += 1;
      }
      const ccIns = db.prepare(
        `INSERT INTO cycle_count_task_items (
           task_id, product_id, location_id, batch_no, status, created_at, updated_at
         ) VALUES (1, ?, ?, NULL, 'pending', ?, ?)`,
      );
      for (let i = 0; i < CYCLE_COUNT_ITEMS; i += 1) {
        ccIns.run((i % PRODUCTS) + 1, locationIds[i % LOCATIONS]!, ts, ts);
        cycleInserted += 1;
      }
      const sugIns = db.prepare(
        `INSERT INTO replenishment_suggestions (
           run_id, warehouse_id, product_id, target_location_id, trigger_type,
           priority_code, priority_score, suggested_quantity, created_at
         ) VALUES (1, ?, ?, ?, 'MIN_MAX', 'normal', 50, 10, ?)`,
      );
      for (let i = 0; i < SUGGESTIONS; i += 1) {
        sugIns.run(whId, (i % PRODUCTS) + 1, pickingIds[i % pickingIds.length]!, ts);
        suggestionsInserted += 1;
      }
    })();
    db.pragma("foreign_keys = ON");
    const stubsMs = performance.now() - t0;
    log(
      `stubs pick=${pickingInserted} put=${putawayInserted} cc=${cycleInserted} sug=${suggestionsInserted} in ${stubsMs.toFixed(0)}ms`,
    );
    trackMem();

    // ---------- Historical alerts (resolved) ----------
    log(`seeding ${HISTORICAL_ALERTS} historical alerts…`);
    t0 = performance.now();
    let histInserted = 0;
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO operations_alerts (
           alert_no, warehouse_id, rule_code, module, severity, status,
           entity_type, entity_id, scope_key, dedupe_key, title, message,
           current_metric, threshold_metric, metric_unit, evidence_json,
           first_seen_at, last_seen_at, occurrence_count, resolved_at, close_reason,
           created_at, updated_at
         ) VALUES (?, ?, 'LOCATION_CAPACITY_EXCEEDED', 'capacity', 'warning', 'resolved',
           'location', ?, 'capacity', ?, ?, 'historical',
           1, 5, 'units', '{}',
           ?, ?, 1, ?, 'historical_seed', ?, ?)`,
      );
      for (let i = 0; i < HISTORICAL_ALERTS; i += 1) {
        const entity = `hist-${i}`;
        const dedupe = `${whId}|LOCATION_CAPACITY_EXCEEDED|location|${entity}|capacity|HIST`;
        ins.run(
          `OALT-HIST-${String(i).padStart(7, "0")}`,
          whId,
          entity,
          dedupe,
          `Historical alert ${i}`,
          "2025-01-01T00:00:00.000Z",
          "2025-01-02T00:00:00.000Z",
          "2025-01-03T00:00:00.000Z",
          ts,
          ts,
        );
        histInserted += 1;
      }
    })();
    const histMs = performance.now() - t0;
    log(`historical alerts actual=${histInserted} in ${histMs.toFixed(0)}ms`);
    if (histInserted < HISTORICAL_ALERTS) {
      incomplete.push(`Historical alerts ${histInserted}/${HISTORICAL_ALERTS}`);
    }
    trackMem();

    const seedTotalMs = performance.now() - tSeed0;
    const overCapCount = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM (
               SELECT l.id
               FROM locations l
               LEFT JOIN product_locations pl ON pl.location_id = l.id
               WHERE l.warehouse_id = ? AND l.max_units IS NOT NULL
               GROUP BY l.id
               HAVING COALESCE(SUM(pl.quantity),0) > l.max_units
             )`,
          )
          .get(whId) as { c: number }
      ).c,
    );

    report.seedActual = {
      warehouses: warehouseIds.length,
      products: PRODUCTS,
      locations: LOCATIONS,
      inventoryRelations: relationCount,
      agingLayers: agingInserted,
      reservations: resInserted,
      replenishmentProfiles: profileCount,
      replenishmentSuggestions: suggestionsInserted,
      pickingEvents: pickingInserted,
      putawayEvents: putawayInserted,
      cycleCountItems: cycleInserted,
      historicalAlerts: histInserted,
      overCapacityLocations: overCapCount,
    };
    report.timingsSeedMs = {
      migrate: Number(migrateMs.toFixed(2)),
      products: Number(productsMs.toFixed(2)),
      locations: Number(locationsMs.toFixed(2)),
      relations: Number(relationsMs.toFixed(2)),
      agingLayers: Number(agingMs.toFixed(2)),
      profiles: Number(profilesMs.toFixed(2)),
      reservations: Number(reservationsMs.toFixed(2)),
      eventStubs: Number(stubsMs.toFixed(2)),
      historicalAlerts: Number(histMs.toFixed(2)),
      seedTotal: Number(seedTotalMs.toFixed(2)),
    };
    log(`seed total ${seedTotalMs.toFixed(0)}ms; overCapacityLocations=${overCapCount}`);

    // Snapshot inventory / reservation / allocation / picking baselines for boundary asserts
    const tableExists = (name: string) =>
      Boolean(
        db
          .prepare(`SELECT 1 AS o FROM sqlite_master WHERE type='table' AND name = ?`)
          .get(name),
      );
    const snap = (sql: string) => Number((db.prepare(sql).get() as { c: number }).c);
    const baseline = {
      onHand: Number(
        (db.prepare(`SELECT COALESCE(SUM(quantity),0) AS c FROM product_locations`).get() as {
          c: number;
        }).c,
      ),
      revision: Number(
        (db.prepare(`SELECT COALESCE(SUM(revision),0) AS c FROM product_locations`).get() as {
          c: number;
        }).c,
      ),
      invTx: snap(`SELECT COUNT(*) AS c FROM inventory_transactions`),
      reservations: snap(`SELECT COUNT(*) AS c FROM inventory_reservations`),
      allocations: tableExists("order_line_allocations")
        ? snap(`SELECT COUNT(*) AS c FROM order_line_allocations`)
        : 0,
      pickingTasks: snap(`SELECT COUNT(*) AS c FROM picking_tasks`),
      shipments: tableExists("shipments") ? snap(`SELECT COUNT(*) AS c FROM shipments`) : 0,
      putawayTasks: snap(`SELECT COUNT(*) AS c FROM putaway_tasks`),
      replenTasks: snap(`SELECT COUNT(*) AS c FROM replenishment_tasks`),
      cycleResults: tableExists("cycle_count_results")
        ? snap(`SELECT COUNT(*) AS c FROM cycle_count_results`)
        : 0,
    };

    // ---------- Preview 100k ----------
    log("benchmark: preview…");
    const tRule0 = performance.now();
    const preview = svc.runs.preview({
      warehouseId: whId,
      createdBy: "perf",
      clientEventId: "preview-full-1",
    }) as Record<string, unknown>;
    const previewMs = performance.now() - tRule0;
    const candidateCount = Number(preview.candidateCount ?? 0);
    log(`preview candidates=${candidateCount} wouldCreate=${preview.wouldCreate} in ${previewMs.toFixed(0)}ms`);
    report.preview100k = {
      totalMs: Number(previewMs.toFixed(2)),
      candidateCount,
      wouldCreate: preview.wouldCreate,
      wouldUpdate: preview.wouldUpdate,
      wouldResolve: preview.wouldResolve,
      inputHash: preview.inputHash,
    };
    assert(
      snap(`SELECT COUNT(*) AS c FROM operations_alerts WHERE status IN ('open','acknowledged','in_progress','snoozed','reopened')`) ===
        0,
      "Preview must not publish open alerts",
      failures,
    );
    if (candidateCount < OPEN_ALERT_TARGET * 0.8) {
      incomplete.push(
        `Preview candidates ${candidateCount} below ~80% of open target ${OPEN_ALERT_TARGET}`,
      );
    }

    // ---------- Commit 100k ----------
    log("benchmark: commit…");
    const alertsBeforeCommit = snap(`SELECT COUNT(*) AS c FROM operations_alerts`);
    const tCommit0 = performance.now();
    const tEvalWrite0 = performance.now();
    const commit1 = svc.runs.commit({
      warehouseId: whId,
      createdBy: "perf",
      clientEventId: "commit-full-1",
    }) as Record<string, unknown>;
    const commitMs = performance.now() - tCommit0;
    const commitWriteMs = performance.now() - tEvalWrite0;
    log(
      `commit created=${commit1.createdCount} updated=${commit1.updatedCount} resolved=${commit1.resolvedCount} in ${commitMs.toFixed(0)}ms`,
    );
    report.commit100k = {
      totalMs: Number(commitMs.toFixed(2)),
      writePathMs: Number(commitWriteMs.toFixed(2)),
      createdCount: commit1.createdCount,
      updatedCount: commit1.updatedCount,
      resolvedCount: commit1.resolvedCount,
      recommendationCount: commit1.recommendationCount,
      inputHash: commit1.inputHash,
      duplicate: commit1.duplicate,
    };
    const openAfter = snap(
      `SELECT COUNT(*) AS c FROM operations_alerts WHERE status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
    );
    report.openAlertsAfterCommit = openAfter;
    assert(Number(commit1.createdCount) > 0, "Commit should create alerts", failures);
    assert(
      snap(`SELECT COUNT(*) AS c FROM operations_alerts`) >= alertsBeforeCommit,
      "Commit should not lose historical alerts",
      failures,
    );

    // first_seen / occurrence / single open per dedupe
    const dupOpen = snap(
      `SELECT COUNT(*) AS c FROM (
         SELECT warehouse_id, dedupe_key, COUNT(*) AS n
         FROM operations_alerts
         WHERE status IN ('open','acknowledged','in_progress','snoozed','reopened')
         GROUP BY warehouse_id, dedupe_key
         HAVING n > 1
       )`,
    );
    assert(dupOpen === 0, `Duplicate open alerts per dedupe: ${dupOpen}`, failures);

    // ---------- Idempotent replay same client_event_id ----------
    log("benchmark: clientEventId duplicate…");
    const dupCommit = svc.runs.commit({
      warehouseId: whId,
      createdBy: "perf",
      clientEventId: "commit-full-1",
    }) as Record<string, unknown>;
    assert(dupCommit.duplicate === true, "Same clientEventId must return duplicate", failures);

    // ---------- Input hash replay 100× (same inventory → update/idempotent) ----------
    log(`benchmark: input hash replay ×${REPLAY_ROUNDS}…`);
    const openBeforeReplay = openAfter;
    const firstSeenSample = db
      .prepare(
        `SELECT id, first_seen_at, occurrence_count, last_seen_at FROM operations_alerts
         WHERE warehouse_id = ? AND status IN ('open','reopened','acknowledged','in_progress')
         ORDER BY id LIMIT 1`,
      )
      .get(whId) as
      | { id: number; first_seen_at: string; occurrence_count: number; last_seen_at: string }
      | undefined;
    const replayHashes = new Set<string>();
    const replayCreated = [] as number[];
    const tReplay0 = performance.now();
    for (let i = 0; i < REPLAY_ROUNDS; i += 1) {
      const r = svc.runs.commit({
        warehouseId: whId,
        createdBy: "perf-replay",
        clientEventId: `replay-${i}`,
      }) as Record<string, unknown>;
      replayHashes.add(String(r.inputHash));
      replayCreated.push(Number(r.createdCount ?? 0));
      if (i === 0 || (i + 1) % 10 === 0) {
        log(`replay ${i + 1}/${REPLAY_ROUNDS} created=${r.createdCount}`);
      }
    }
    const replayMs = performance.now() - tReplay0;
    const openAfterReplay = snap(
      `SELECT COUNT(*) AS c FROM operations_alerts WHERE status IN ('open','acknowledged','in_progress','snoozed','reopened')`,
    );
    report.inputHashReplay100 = {
      rounds: REPLAY_ROUNDS,
      totalMs: Number(replayMs.toFixed(2)),
      distinctInputHashes: replayHashes.size,
      createdCounts: replayCreated.slice(0, 5),
      openBefore: openBeforeReplay,
      openAfter: openAfterReplay,
      note: "Same inventory+policy → same inputHash; creates should stay near 0 after first commit",
    };
    assert(replayHashes.size === 1, `Expected 1 input hash, got ${replayHashes.size}`, failures);
    assert(
      replayCreated.every((c) => c === 0),
      `Replay must not create new alerts; got ${JSON.stringify(replayCreated.slice(0, 10))}`,
      failures,
    );
    assert(openAfterReplay === openBeforeReplay, "Open alert count must stay stable on replay", failures);
    if (firstSeenSample) {
      const after = db
        .prepare(`SELECT first_seen_at, occurrence_count, last_seen_at FROM operations_alerts WHERE id = ?`)
        .get(firstSeenSample.id) as {
        first_seen_at: string;
        occurrence_count: number;
        last_seen_at: string;
      };
      assert(
        after.first_seen_at === firstSeenSample.first_seen_at,
        "first_seen_at must not be overwritten",
        failures,
      );
      assert(
        after.occurrence_count > firstSeenSample.occurrence_count,
        "occurrence_count must grow on replay commits",
        failures,
      );
      assert(
        after.last_seen_at >= firstSeenSample.last_seen_at,
        "last_seen_at must update forward",
        failures,
      );
    }
    const recDup = snap(
      `SELECT COUNT(*) AS c FROM (
         SELECT alert_id, recommendation_code, COUNT(*) AS n
         FROM operations_recommendations WHERE status = 'open'
         GROUP BY alert_id, recommendation_code HAVING n > 1
       )`,
    );
    assert(recDup === 0, `Duplicate open recommendations: ${recDup}`, failures);
    report.duplicateOpenAlerts = dupOpen;
    report.duplicateOpenRecommendations = recDup;

    // ---------- Auto resolve + reopen correctness ----------
    log("benchmark: auto-resolve + reopen…");
    const sampleLoc = db
      .prepare(
        `SELECT id FROM operations_alerts
         WHERE warehouse_id = ? AND rule_code = 'LOCATION_CAPACITY_EXCEEDED'
           AND status IN ('open','reopened')
         LIMIT 1`,
      )
      .get(whId) as { id: number } | undefined;
    let autoResolveMs = 0;
    let reopenMs = 0;
    if (sampleLoc) {
      const alert = svc.alerts.getAlert(sampleLoc.id);
      const locId = Number(alert.entity_id);
      // Clear condition
      db.prepare(`UPDATE product_locations SET quantity = 0 WHERE location_id = ?`).run(locId);
      db.prepare(`UPDATE locations SET max_units = 999999 WHERE id = ?`).run(locId);
      const tAr0 = performance.now();
      const ar = svc.runs.commit({
        warehouseId: whId,
        createdBy: "perf-ar",
        clientEventId: "auto-resolve-1",
      }) as Record<string, unknown>;
      autoResolveMs = performance.now() - tAr0;
      const afterAr = svc.alerts.getAlert(sampleLoc.id);
      assert(
        String(afterAr.status) === "resolved",
        `Expected auto-resolved, got ${afterAr.status}`,
        failures,
      );
      report.autoResolve = {
        totalMs: Number(autoResolveMs.toFixed(2)),
        resolvedCount: ar.resolvedCount,
        alertId: sampleLoc.id,
      };
      // Restore condition → reopen (qty UPDATE only; no new rows / revision)
      db.prepare(`UPDATE locations SET max_units = 5 WHERE id = ?`).run(locId);
      db.prepare(
        `UPDATE product_locations SET quantity = 20, updated_at = ?
         WHERE id = (SELECT id FROM product_locations WHERE location_id = ? ORDER BY id LIMIT 1)`,
      ).run(ts, locId);
      const tRo0 = performance.now();
      const re = svc.runs.commit({
        warehouseId: whId,
        createdBy: "perf-reopen",
        clientEventId: "reopen-1",
      }) as Record<string, unknown>;
      reopenMs = performance.now() - tRo0;
      const afterRe = svc.alerts.getAlert(sampleLoc.id);
      assert(
        String(afterRe.status) === "reopened",
        `Expected reopened, got ${afterRe.status}`,
        failures,
      );
      report.reopen = {
        totalMs: Number(reopenMs.toFixed(2)),
        updatedCount: re.updatedCount,
        alertId: sampleLoc.id,
        status: afterRe.status,
      };
      // Manual workflow reopen timing on a resolved historical
      const hist = db
        .prepare(
          `SELECT id FROM operations_alerts WHERE warehouse_id = ? AND status = 'resolved' LIMIT 1`,
        )
        .get(whId) as { id: number };
      const tMan0 = performance.now();
      svc.alerts.reopen({ alertId: hist.id, actorId: "perf", reason: "manual reopen perf" });
      report.manualReopenMs = Number((performance.now() - tMan0).toFixed(2));
    } else {
      incomplete.push("Auto-resolve/reopen sample alert not found");
    }

    // ---------- Dashboard / KPI ----------
    log("benchmark: dashboard + KPI…");
    const dash = timed(() => {
      svc.metrics.dashboard(whId);
    }, DASHBOARD_ROUNDS);
    report.dashboard = dash;
    const tKpi0 = performance.now();
    const kpis = svc.metrics.computeKpis(whId);
    report.kpiAggregateMs = Number((performance.now() - tKpi0).toFixed(2));
    report.kpiSample = {
      open_alerts: kpis.risk.open_alerts,
      critical_open_alerts: kpis.risk.critical_open_alerts,
      picking_short_rate: kpis.picking.short_pick_rate,
      amountNote: kpis.amountMetricsNote,
    };

    // ---------- Alert page + deep keyset ----------
    log("benchmark: alert page + deep keyset…");
    const page = timed(() => {
      svc.alerts.listAlertsPage({ warehouseId: whId, limit: 50 });
    }, PAGE_ROUNDS);
    report.alertPage = page;
    let cursor: { createdAt: string; id: number } | null = null;
    let deepPages = 0;
    const deepSamples: number[] = [];
    const tDeep0 = performance.now();
    for (let i = 0; i < (FULL ? 40 : 5); i += 1) {
      const tP = performance.now();
      const res = svc.alerts.listAlertsPage({
        warehouseId: whId,
        limit: 50,
        cursorCreatedAt: cursor?.createdAt ?? null,
        cursorId: cursor?.id ?? null,
      });
      deepSamples.push(performance.now() - tP);
      deepPages += 1;
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    report.alertDeepKeyset = {
      pages: deepPages,
      totalMs: Number((performance.now() - tDeep0).toFixed(2)),
      p50: percentile(deepSamples, 50),
      p95: percentile(deepSamples, 95),
      p99: percentile(deepSamples, 99),
      samples: deepSamples.map((s) => Number(s.toFixed(2))),
      rendererMaxRowsPerPage: 50,
    };

    // ---------- Alert detail ----------
    const detailId = Number(
      (
        db
          .prepare(
            `SELECT id FROM operations_alerts WHERE warehouse_id = ? ORDER BY id DESC LIMIT 1`,
          )
          .get(whId) as { id: number }
      ).id,
    );
    const detail = timed(() => {
      svc.alerts.alertDetail(detailId);
    }, PAGE_ROUNDS);
    report.alertDetail = detail;

    // ---------- Map alerts ----------
    log("benchmark: mapAlerts…");
    const tMap0 = performance.now();
    const mapRows = svc.metrics.mapAlerts(whId);
    const mapMs = performance.now() - tMap0;
    report.mapAlerts100k = {
      totalMs: Number(mapMs.toFixed(2)),
      rowCount: mapRows.length,
    };

    // ---------- Trend ----------
    svc.metrics.refreshSnapshot({ warehouseId: whId, periodType: "daily", generatedBy: "perf" });
    const tTrend0 = performance.now();
    const trends = svc.metrics.trends({ warehouseId: whId });
    report.trendQueryMs = Number((performance.now() - tTrend0).toFixed(2));
    report.trendHasData = trends.hasData;

    // ---------- CSV / XLSX 100k ----------
    log("benchmark: CSV/XLSX export…");
    const tCsv0 = performance.now();
    const csv = await svc.exporter.export({ warehouseId: whId, format: "csv", kind: "alerts" });
    const csvMs = performance.now() - tCsv0;
    report.csv100k = {
      totalMs: Number(csvMs.toFixed(2)),
      rowCount: csv.rowCount,
      bytes: csv.buffer.length,
    };
    const tXlsx0 = performance.now();
    const xlsx = await svc.exporter.export({ warehouseId: whId, format: "xlsx", kind: "alerts" });
    const xlsxMs = performance.now() - tXlsx0;
    report.xlsx100k = {
      totalMs: Number(xlsxMs.toFixed(2)),
      rowCount: xlsx.rowCount,
      bytes: xlsx.buffer.length,
    };

    // ---------- Concurrent commits ----------
    log("benchmark: concurrent commits…");
    const concurrent = await runConcurrentCommit(dbPath, whId);
    sqliteBusyCount += concurrent.busyErrors;
    lockWaits += concurrent.busyErrors;
    report.concurrentCommit = {
      results: concurrent.results.map((r) => ({
        status: r.status,
        duplicate: r.duplicate,
        createdCount: r.createdCount,
        inputHash: r.inputHash,
      })),
      errors: concurrent.errors,
      busyErrors: concurrent.busyErrors,
    };

    // ---------- Two users same alert ----------
    const conflictAlert = db
      .prepare(
        `SELECT id FROM operations_alerts
         WHERE warehouse_id = ? AND status IN ('open','reopened') LIMIT 1`,
      )
      .get(whId) as { id: number };
    let businessConflicts = 0;
    try {
      svc.alerts.assign({
        alertId: conflictAlert.id,
        assigneeId: "user-1",
        actorId: "user-1",
        clientEventId: "assign-u1",
      });
      svc.alerts.assign({
        alertId: conflictAlert.id,
        assigneeId: "user-2",
        actorId: "user-2",
        clientEventId: "assign-u2",
      });
      const owner = svc.alerts.getAlert(conflictAlert.id);
      assert(String(owner.owner_id) === "user-2", "Last assign wins for owner", failures);
      const activeN = Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM operations_alert_assignments WHERE alert_id = ? AND active = 1`,
            )
            .get(conflictAlert.id) as { c: number }
        ).c,
      );
      assert(activeN === 1, `Expected 1 active assignment, got ${activeN}`, failures);
      businessConflicts = 1; // last-writer-wins conflict resolved
    } catch (e) {
      businessConflicts += 1;
      failures.push(`assign race: ${String((e as Error).message ?? e)}`);
    }
    report.twoUsersSameAlert = { alertId: conflictAlert.id, businessConflicts };

    // ---------- Policy update vs commit ----------
    log("benchmark: policy update vs commit…");
    let policyRaceBusy = 0;
    try {
      svc.policies.savePolicy({
        warehouseId: whId,
        ruleCode: "LOCATION_CAPACITY_EXCEEDED",
        enabled: true,
        severity: "error",
        createdBy: "perf-policy",
      });
      const afterPol = svc.runs.commit({
        warehouseId: whId,
        createdBy: "perf-after-policy",
        clientEventId: "after-policy-1",
      }) as Record<string, unknown>;
      report.policyVsCommit = {
        ok: true,
        newInputHash: afterPol.inputHash,
        createdCount: afterPol.createdCount,
        updatedCount: afterPol.updatedCount,
      };
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      if (/busy|locked/i.test(msg)) policyRaceBusy += 1;
      report.policyVsCommit = { ok: false, error: msg };
    }
    sqliteBusyCount += policyRaceBusy;

    // ---------- EXPLAIN / indexes ----------
    report.explainQueryPlan = {
      alertPage: explain(
        db,
        `SELECT * FROM operations_alerts WHERE warehouse_id = ? ORDER BY last_seen_at DESC, id DESC LIMIT 50`,
        [whId],
      ),
      alertDeep: explain(
        db,
        `SELECT * FROM operations_alerts
         WHERE warehouse_id = ? AND (last_seen_at < ? OR (last_seen_at = ? AND id < ?))
         ORDER BY last_seen_at DESC, id DESC LIMIT 50`,
        [whId, "2099-01-01", "2099-01-01", 999999999],
      ),
      mapAlerts: explain(
        db,
        `SELECT id FROM operations_alerts WHERE warehouse_id = ?
           AND status IN ('open','acknowledged','in_progress','snoozed','reopened')
         ORDER BY last_seen_at DESC LIMIT 100`,
        [whId],
      ),
      capacityEval: explain(
        db,
        `SELECT l.id FROM locations l
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.warehouse_id = ? AND l.max_units IS NOT NULL
         GROUP BY l.id HAVING COALESCE(SUM(pl.quantity),0) > l.max_units LIMIT 100`,
        [whId],
      ),
    };
    report.indexesUsed = (
      db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ix_ops%' OR name LIKE 'ux_ops%'`,
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    // ---------- Boundary asserts (inventory untouched) ----------
    const after = {
      onHand: Number(
        (db.prepare(`SELECT COALESCE(SUM(quantity),0) AS c FROM product_locations`).get() as {
          c: number;
        }).c,
      ),
      revision: Number(
        (db.prepare(`SELECT COALESCE(SUM(revision),0) AS c FROM product_locations`).get() as {
          c: number;
        }).c,
      ),
      invTx: snap(`SELECT COUNT(*) AS c FROM inventory_transactions`),
      reservations: snap(`SELECT COUNT(*) AS c FROM inventory_reservations`),
      pickingTasks: snap(`SELECT COUNT(*) AS c FROM picking_tasks`),
      shipments: snap(`SELECT COUNT(*) AS c FROM shipments`),
      putawayTasks: snap(`SELECT COUNT(*) AS c FROM putaway_tasks`),
      replenTasks: snap(`SELECT COUNT(*) AS c FROM replenishment_tasks`),
    };
    // Note: auto-resolve/reopen test intentionally mutated one location qty — account for that
    report.inventoryBoundary = {
      baseline,
      after,
      note: "Auto-resolve/reopen correctness path intentionally updated one location qty/max_units; revision/reservations/tasks must stay stable aside from that seed mutation.",
    };
    assert(after.revision === baseline.revision, "revision must not change via alert runs", failures);
    assert(after.invTx === baseline.invTx, "no new inventory transactions from alert runs", failures);
    assert(
      after.reservations === baseline.reservations,
      "reservations must not change via alert runs",
      failures,
    );
    assert(after.pickingTasks === baseline.pickingTasks, "picking tasks unchanged", failures);
    assert(after.shipments === baseline.shipments, "shipments unchanged", failures);
    assert(after.putawayTasks === baseline.putawayTasks, "putaway tasks unchanged", failures);
    assert(after.replenTasks === baseline.replenTasks, "replenishment tasks unchanged", failures);

    // Recommendations not auto-executed: no new replenishment tasks from commits
    assert(
      after.replenTasks === baseline.replenTasks,
      "recommendations must not auto-execute replenishment",
      failures,
    );

    const memEnd = trackMem();
    const memAfterGc = mem(true);
    report.memory = {
      heapUsed: memEnd.heapUsed,
      rss: memEnd.rss,
      heapUsedMb: memEnd.heapUsedMb,
      rssMb: memEnd.rssMb,
      peakHeap,
      peakRss,
      peakHeapMb: Number((peakHeap / 1024 / 1024).toFixed(2)),
      peakRssMb: Number((peakRss / 1024 / 1024).toFixed(2)),
      afterGc: memAfterGc,
    };
    report.sqliteBusyCount = sqliteBusyCount;
    report.lockWaits = lockWaits;
    report.correctnessFailures = failures;
    report.correctnessPass = failures.length === 0;
    report.incomplete = incomplete;
    report.targets = {
      dashboardP95: 500,
      alertPageP95: 300,
      alertDetailP95: 300,
      preview100kMs: 15000,
      commit100kMs: 15000,
      map100kMs: 15000,
      xlsx100kMs: 30000,
    };
    report.targetEvaluation = {
      dashboardP95:
        Number((report.dashboard as { p95: number }).p95) <= 500 ? "met" : "exceeded",
      alertPageP95: Number((report.alertPage as { p95: number }).p95) <= 300 ? "met" : "exceeded",
      alertDetailP95:
        Number((report.alertDetail as { p95: number }).p95) <= 300 ? "met" : "exceeded",
      preview100k:
        Number((report.preview100k as { totalMs: number }).totalMs) <= 15000 ? "met" : "exceeded",
      commit100k:
        Number((report.commit100k as { totalMs: number }).totalMs) <= 15000 ? "met" : "exceeded",
      map100k:
        Number((report.mapAlerts100k as { totalMs: number }).totalMs) <= 15000 ? "met" : "exceeded",
      xlsx100k:
        Number((report.xlsx100k as { totalMs: number }).totalMs) <= 30000 ? "met" : "exceeded",
    };
    report.breakdownMs = {
      ruleEvaluationIncludedInPreviewCommit: true,
      previewTotalMs: (report.preview100k as { totalMs: number }).totalMs,
      commitTotalMs: (report.commit100k as { totalMs: number }).totalMs,
      autoResolveMs: Number(autoResolveMs.toFixed(2)),
      reopenMs: Number(reopenMs.toFixed(2)),
      kpiAggregateMs: report.kpiAggregateMs,
      note: "Dedup/commit write cost included inside commitTotalMs; separate micro-timers not instrumented inside service transaction.",
    };

    writeReports(report);
    log(`DONE correctnessPass=${failures.length === 0} failures=${failures.length}`);
    if (failures.length) {
      for (const f of failures) console.error(`[perf:20.7] ASSERT ${f}`);
    }
  } catch (e) {
    report.fatalError = String((e as Error).stack ?? e);
    report.incomplete = [...incomplete, `Stopped: ${String((e as Error).message ?? e)}`];
    writeReports(report);
    throw e;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

function writeReports(report: Record<string, unknown>): void {
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");
  const dash = report.dashboard as { p50: number; p95: number; p99: number } | undefined;
  const page = report.alertPage as { p50: number; p95: number; p99: number } | undefined;
  const deep = report.alertDeepKeyset as
    | { p50: number; p95: number; p99: number; pages: number }
    | undefined;
  const detail = report.alertDetail as { p50: number; p95: number; p99: number } | undefined;
  const preview = report.preview100k as Record<string, unknown> | undefined;
  const commit = report.commit100k as Record<string, unknown> | undefined;
  const map = report.mapAlerts100k as Record<string, unknown> | undefined;
  const csv = report.csv100k as Record<string, unknown> | undefined;
  const xlsx = report.xlsx100k as Record<string, unknown> | undefined;
  const memR = report.memory as Record<string, unknown> | undefined;
  const seed = report.seedActual as Record<string, unknown> | undefined;
  const machine = report.machine as Record<string, unknown>;
  const md = `# Stage 20.7 Operations Dashboard — Performance Report

Mode: **${report.mode}**
Generated: ${report.generatedAt}
Fixed seed: \`${report.fixedDataSeed}\`
Measured: **true** (real execution; not estimated)

## Machine

| Field | Value |
|-------|-------|
| OS | ${machine.osCaption} (${machine.platform} ${machine.release} ${machine.arch}) |
| CPU | ${machine.cpuModel} × ${machine.cpus} |
| Memory | ${machine.totalMemGb} GB total / ${machine.freeMemGb} GB free at start |
| Node | ${report.node} |
| SQLite | journal=${(report.sqlite as Record<string, unknown>).journal_mode}, sync=${(report.sqlite as Record<string, unknown>).synchronous}, cache_size=${(report.sqlite as Record<string, unknown>).cache_size}, busy_timeout=${(report.sqlite as Record<string, unknown>).busy_timeout} |

## Actual data scale

\`\`\`json
${JSON.stringify(seed ?? {}, null, 2)}
\`\`\`

Seed timings (ms):
\`\`\`json
${JSON.stringify(report.timingsSeedMs ?? {}, null, 2)}
\`\`\`

## Latency results

| Metric | Value |
|--------|-------|
| Dashboard p50/p95/p99 | ${dash?.p50} / ${dash?.p95} / ${dash?.p99} ms |
| KPI aggregate | ${report.kpiAggregateMs} ms |
| Alert Page p50/p95/p99 | ${page?.p50} / ${page?.p95} / ${page?.p99} ms |
| Alert deep keyset p50/p95/p99 | ${deep?.p50} / ${deep?.p95} / ${deep?.p99} ms (${deep?.pages} pages) |
| Alert Detail p50/p95/p99 | ${detail?.p50} / ${detail?.p95} / ${detail?.p99} ms |
| Preview (~100k entities) | ${preview?.totalMs} ms (candidates=${preview?.candidateCount}) |
| Commit (~100k alerts) | ${commit?.totalMs} ms (created=${commit?.createdCount}) |
| Auto Resolve | ${JSON.stringify(report.autoResolve ?? null)} |
| Reopen | ${JSON.stringify(report.reopen ?? null)} |
| Map Alerts | ${map?.totalMs} ms (rows=${map?.rowCount}) |
| Trend | ${report.trendQueryMs} ms (hasData=${report.trendHasData}) |
| CSV | ${csv?.totalMs} ms / ${csv?.rowCount} rows / ${csv?.bytes} bytes |
| XLSX | ${xlsx?.totalMs} ms / ${xlsx?.rowCount} rows / ${xlsx?.bytes} bytes |
| Input hash replay | ${JSON.stringify(report.inputHashReplay100 ?? null)} |

## Memory / locks

| Field | Value |
|-------|-------|
| heapUsed / rss | ${memR?.heapUsed} / ${memR?.rss} |
| peak heap / rss | ${memR?.peakHeap} / ${memR?.peakRss} |
| after GC | ${JSON.stringify(memR?.afterGc ?? null)} |
| SQLITE_BUSY | ${report.sqliteBusyCount} |
| lock waits | ${report.lockWaits} |

## Correctness

- Pass: **${report.correctnessPass}**
- Failures: ${JSON.stringify(report.correctnessFailures ?? [])}
- Duplicate open alerts: ${report.duplicateOpenAlerts}
- Duplicate open recommendations: ${report.duplicateOpenRecommendations}

## EXPLAIN / indexes

\`\`\`json
${JSON.stringify(report.explainQueryPlan ?? {}, null, 2)}
\`\`\`

Indexes: ${(report.indexesUsed as string[] | undefined)?.join(", ") ?? ""}

## Target evaluation (informational — not hard PASS gate)

\`\`\`json
${JSON.stringify(report.targetEvaluation ?? {}, null, 2)}
\`\`\`

## Incomplete / stopped

${((report.incomplete as string[]) ?? []).map((x) => `- ${x}`).join("\n") || "- (none)"}

## Known limits (unchanged)

- 缺少可靠人工工时、DOS 或成本时，部分 KPI 为 null / estimated
- Picking congestion 为 estimated
- 缺少可靠 unit cost 时金额指标为 Unknown
- Recommendation 仅提供导航建议，不自动执行
- Location role 仍沿用 Stage 20.6 的近似映射

## Command

\`\`\`powershell
$env:OPS_PERF_FULL="1"
npx tsx scripts/perf-operations-20.7.ts
\`\`\`
`;
  fs.writeFileSync(OUT_MD, md, "utf8");
}

if (isMainThread) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
} else {
  parentPort?.postMessage({ unused: workerData });
}
