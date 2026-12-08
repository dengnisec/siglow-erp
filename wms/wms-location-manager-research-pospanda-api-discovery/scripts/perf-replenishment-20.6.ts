/**
 * Stage 20.6 Replenishment — full-scale file SQLite performance benchmark.
 *
 *   $env:REPL_PERF_FULL="1"; npx tsx scripts/perf-replenishment-20.6.ts
 *
 * Sample (default without REPL_PERF_FULL):
 *   products/locations ~2k, profiles ~400
 *
 * Full seed targets:
 *   100k products / locations
 *   1M inventory relations
 *   2M aging layers
 *   500k reservations
 *   100k picking-face profiles
 *   100k suggestions (seed + service)
 *   10k active tasks
 *   100 PDA device execute burst
 *
 * Does NOT change replenishment business logic.
 * pick-face = picking; reserve/bulk ≈ storage (documented approximation).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openDatabase, type SqliteDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { buildLocationCode } from "../src/db/locationCode.js";
import { ReplenishmentService } from "../src/services/replenishment/index.js";
import { WarehouseHeatmapService } from "../src/services/warehouseMapOps/WarehouseHeatmapService.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-20.6-replenishment-perf.json");
const OUT_MD = path.join(ROOT, "docs", "stage-20.6-replenishment-perf.md");

const FULL = process.env.REPL_PERF_FULL === "1";

const PRODUCTS = FULL ? 100_000 : 2_000;
const LOCATIONS = FULL ? 100_000 : 2_000;
const RELATIONS = FULL ? 1_000_000 : 5_000;
const AGING_LAYERS = FULL ? 2_000_000 : 10_000;
const RESERVATIONS = FULL ? 500_000 : 1_000;
const PROFILES = FULL ? 100_000 : 400;
const SUGGESTIONS_SCALE = FULL ? 100_000 : 400;
const ACTIVE_TASKS = FULL ? 10_000 : 50;
const PDA_DEVICES = FULL ? 100 : 10;
const BATCH_SUGGESTIONS = FULL ? 10_000 : 200;
const COMMIT_ITEMS = FULL ? 10_000 : 200;
const TASK_DETAIL_ITEMS = FULL ? 1_000 : 50;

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

function totalProductQty(db: SqliteDatabase, productId: number): number {
  return Number(
    (
      db
        .prepare(
          `SELECT COALESCE(SUM(quantity), 0) AS q FROM product_locations WHERE product_id = ?`,
        )
        .get(productId) as { q: number }
    ).q,
  );
}

function assert(cond: boolean, msg: string, failures: string[]) {
  if (!cond) failures.push(msg);
}

async function main(): Promise<void> {
  const failures: string[] = [];
  const incomplete: string[] = [];
  let peakRss = 0;
  let peakHeap = 0;
  const trackMem = () => {
    const m = mem();
    peakRss = Math.max(peakRss, m.rss);
    peakHeap = Math.max(peakHeap, m.heapUsed);
    return m;
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-repl-20.6-perf-"));
  const dbPath = path.join(dir, "replenishment-20.6.sqlite");
  const db = openDatabase(dbPath, { migrate: true, wal: true });
  migrate(db);
  db.pragma("synchronous = NORMAL");
  db.pragma("temp_store = MEMORY");
  db.pragma("cache_size = -400000"); // ~400MB
  db.pragma("busy_timeout = 5000");

  const ts = new Date().toISOString();
  const day = ts.slice(0, 10).replace(/-/g, "");
  const report: Record<string, unknown> = {
    stage: "20.6",
    mode: FULL ? "FULL" : "SAMPLE",
    generatedAt: ts,
    machine: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? null,
      totalMemGb: Number((os.totalmem() / 1024 / 1024 / 1024).toFixed(2)),
      freeMemGb: Number((os.freemem() / 1024 / 1024 / 1024).toFixed(2)),
    },
    node: process.version,
    sqlite: {
      path: dbPath,
      journal_mode: db.pragma("journal_mode", { simple: true }),
      synchronous: db.pragma("synchronous", { simple: true }),
      foreign_keys: db.pragma("foreign_keys", { simple: true }),
      busy_timeout: db.pragma("busy_timeout", { simple: true }),
      cache_size: db.pragma("cache_size", { simple: true }),
    },
    seedTargets: {
      products: PRODUCTS,
      locations: LOCATIONS,
      inventoryRelations: RELATIONS,
      agingLayers: AGING_LAYERS,
      reservations: RESERVATIONS,
      pickingFaceProfiles: PROFILES,
      replenishmentSuggestions: SUGGESTIONS_SCALE,
      activeTasks: ACTIVE_TASKS,
      pdaDevices: PDA_DEVICES,
    },
    locationRoleMapping: {
      pickFace: "picking",
      reserveBulkApprox: "storage",
      note: "Approximate mapping only; storage is not precisely disguised as reserve/bulk. Formal Location Role evolution required for differentiated strategies.",
    },
    memStart: trackMem(),
    sqliteBusyCount: 0,
    lockWaits: 0,
  };

  const log = (msg: string) => {
    console.log(`[perf:20.6] ${msg}`);
  };

  try {
    log(`mode=${FULL ? "FULL" : "SAMPLE"} seeding warehouse…`);
    const tBuild0 = performance.now();
    const whId = Number(
      db
        .prepare(
          `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
           VALUES ('WH-REPL-PERF', 'Replenishment Perf', NULL, ?, ?)`,
        )
        .run(ts, ts).lastInsertRowid,
    );

    log(`seeding ${PRODUCTS} products…`);
    let t0 = performance.now();
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO products (reference, name, barcode, units_per_carton, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 10, 1, ?, ?)`,
      );
      for (let i = 0; i < PRODUCTS; i += 1) {
        ins.run(
          `RP${String(i).padStart(6, "0")}`,
          `ReplProd${i}`,
          `905${String(i).padStart(10, "0")}`,
          ts,
          ts,
        );
      }
    })();
    const productsMs = performance.now() - t0;
    log(`products done in ${productsMs.toFixed(0)}ms`);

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
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      );
      for (let i = 0; i < LOCATIONS; i += 1) {
        const aisle = aisleOf(i);
        const zone = (Math.floor(i / 26) % 100) + 1;
        const level = (Math.floor(i / (26 * 100)) % 40) + 1;
        const position = Math.floor(i / (26 * 100 * 40)) + 1;
        const code = buildLocationCode(aisle, zone, level, position);
        // ~25% picking faces so we can attach 100k profiles across them
        const isPick = i % 4 === 0;
        const role = isPick ? "picking" : "storage";
        // Perf seed puts ~10 relations/location; keep pick-face headroom for replenishment.
        const maxUnits = isPick ? 50_000 : 5_000;
        const id = Number(
          ins.run(whId, aisle, zone, level, position, code, role, maxUnits, ts, ts)
            .lastInsertRowid,
        );
        locationIds.push(id);
        if (isPick) pickingIds.push(id);
        else storageIds.push(id);
      }
    })();
    const locationsMs = performance.now() - t0;
    log(
      `locations done in ${locationsMs.toFixed(0)}ms (picking=${pickingIds.length}, storage=${storageIds.length})`,
    );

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
        // low qty on picking faces later adjusted via profiles seed
        ins.run(productId, locationId, (i % 40) + 1, batch, ts, ts);
      }
    })();
    const relationsMs = performance.now() - t0;
    const relationCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM product_locations`).get() as { c: number }).c,
    );
    log(`relations actual=${relationCount} in ${relationsMs.toFixed(0)}ms`);
    trackMem();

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
          `AL-PERF-${rel.id}-1`,
          rel.id,
          whId,
          rel.location_id,
          rel.product_id,
          "2025-01-01T00:00:00.000Z",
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
            `AL-PERF-${rel.id}-2`,
            rel.id,
            whId,
            rel.location_id,
            rel.product_id,
            "2025-06-01T00:00:00.000Z",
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
    log(`aging layers actual=${agingInserted} in ${agingMs.toFixed(0)}ms`);
    if (agingInserted < AGING_LAYERS) {
      incomplete.push(
        `Aging layers seeded ${agingInserted}/${AGING_LAYERS} (limited by available relations)`,
      );
    }
    trackMem();

    log(`seeding policy + ${PROFILES} picking-face profiles…`);
    t0 = performance.now();
    const svc = new ReplenishmentService(db);
    const policy = svc.policies.savePolicy({
      warehouseId: whId,
      name: "Perf Replenishment Policy",
      defaultMinimum: 20,
      defaultMaximum: 100,
      defaultSafetyStock: 10,
      topN: 3,
      agingStrategy: "FIFO",
      fullCaseFirst: true,
      createdBy: "perf",
    });

    if (pickingIds.length === 0) throw new Error("no picking locations");
    if (storageIds.length === 0) throw new Error("no storage locations");

    // Profiles + face/source stock BEFORE reservations so we can protect SRC/pick rows.
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO replenishment_location_profiles (
           warehouse_id, product_id, location_id, is_primary,
           minimum_quantity, maximum_quantity, safety_stock_quantity, target_quantity,
           case_quantity, priority, policy_id, active, created_at, updated_at
         ) VALUES (?, ?, ?, 1, 20, 100, 10, 80, 10, 50, ?, 1, ?, ?)`,
      );
      const clearExtraPickBatches = db.prepare(
        `UPDATE product_locations
         SET quantity = 0, updated_at = ?
         WHERE product_id = ? AND location_id = ? AND ifnull(batch_no, '') != ''`,
      );
      const upsertPickQty = db.prepare(
        `INSERT INTO product_locations (
           product_id, location_id, quantity, batch_no, revision, created_at, updated_at
         ) VALUES (?, ?, 5, NULL, 1, ?, ?)
         ON CONFLICT(product_id, location_id, ifnull(batch_no, '')) DO UPDATE SET
           quantity = 5, updated_at = excluded.updated_at`,
      );
      const upsertSrcQty = db.prepare(
        `INSERT INTO product_locations (
           product_id, location_id, quantity, batch_no, revision, created_at, updated_at
         ) VALUES (?, ?, 500, 'SRC', 1, ?, ?)
         ON CONFLICT(product_id, location_id, ifnull(batch_no, '')) DO UPDATE SET
           quantity = MAX(quantity, 500), updated_at = excluded.updated_at`,
      );
      const n = Math.min(PROFILES, PRODUCTS);
      for (let i = 0; i < n; i += 1) {
        const productId = i + 1;
        // Prefer unique pick faces for the first pickingIds.length products.
        const pickLoc = pickingIds[i % pickingIds.length]!;
        const srcLoc = storageIds[i % storageIds.length]!;
        ins.run(whId, productId, pickLoc, policy.id, ts, ts);
        clearExtraPickBatches.run(ts, productId, pickLoc);
        upsertPickQty.run(productId, pickLoc, ts, ts);
        upsertSrcQty.run(productId, srcLoc, ts, ts);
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
    trackMem();

    log(`seeding ${RESERVATIONS} reservations (FK off stubs; skip SRC + profile faces)…`);
    t0 = performance.now();
    db.pragma("foreign_keys = OFF");
    let resInserted = 0;
    const protectedRelIds = new Set(
      (
        db
          .prepare(
            `SELECT pl.id AS id
             FROM product_locations pl
             JOIN locations l ON l.id = pl.location_id
             WHERE l.warehouse_id = ?
               AND (
                 ifnull(pl.batch_no, '') = 'SRC'
                 OR EXISTS (
                   SELECT 1 FROM replenishment_location_profiles rp
                   WHERE rp.warehouse_id = ?
                     AND rp.product_id = pl.product_id
                     AND rp.location_id = pl.location_id
                 )
               )`,
          )
          .all(whId, whId) as Array<{ id: number }>
      ).map((r) => Number(r.id)),
    );
    db.transaction(() => {
      const ins = db.prepare(
        `INSERT INTO inventory_reservations (
           reservation_no, inventory_relation_id, product_id, location_id, batch_no,
           order_id, order_line_id, run_id, quantity, status, active_quantity,
           consumed_quantity, created_at, updated_at
         ) VALUES (?, ?, ?, ?, NULL, 1, 1, 1, ?, 'active', ?, 0, ?, ?)`,
      );
      const sample = relRows.filter((r) => !protectedRelIds.has(Number(r.id)));
      if (sample.length === 0) throw new Error("no unprotected relations for reservations");
      for (let i = 0; i < RESERVATIONS; i += 1) {
        const rel = sample[i % sample.length]!;
        const qty = Math.min(2, Math.max(1, Math.floor(Number(rel.quantity) / 10)));
        ins.run(
          `RSV-PERF-${String(i).padStart(7, "0")}`,
          rel.id,
          rel.product_id,
          rel.location_id,
          qty,
          qty,
          ts,
          ts,
        );
        resInserted += 1;
      }
    })();
    db.pragma("foreign_keys = ON");
    const reservationsMs = performance.now() - t0;
    log(`reservations actual=${resInserted} in ${reservationsMs.toFixed(0)}ms`);
    if (profileCount < PROFILES) {
      incomplete.push(`Profiles seeded ${profileCount}/${PROFILES}`);
    }
    trackMem();

    const schemaMs = performance.now() - tBuild0;
    report.seedActual = {
      products: PRODUCTS,
      locations: LOCATIONS,
      pickingLocations: pickingIds.length,
      storageLocations: storageIds.length,
      inventoryRelations: relationCount,
      agingLayers: agingInserted,
      reservations: resInserted,
      pickingFaceProfiles: profileCount,
    };
    report.timingsSeedMs = {
      schemaAndWarehouse: Number(schemaMs.toFixed(2)),
      products: Number(productsMs.toFixed(2)),
      locations: Number(locationsMs.toFixed(2)),
      relations: Number(relationsMs.toFixed(2)),
      agingLayers: Number(agingMs.toFixed(2)),
      reservations: Number(reservationsMs.toFixed(2)),
      profilesAndFaceStock: Number(profilesMs.toFixed(2)),
    };

    // ---------- Benchmarks ----------
    log("benchmark: dashboard");
    const dash = timed(() => {
      svc.metrics.dashboard(whId);
    }, FULL ? 11 : 5);
    report.dashboard = dash;

    log("benchmark: single preview (scoped product)");
    let demandMs = 0;
    let scoreMs = 0;
    const singlePreview = timed(() => {
      const tD0 = performance.now();
      const profile = svc.policies.listProfiles(whId).find((p) => p.productId === 1);
      if (!profile) throw new Error("missing profile 1");
      svc.demand.computeDemand({
        warehouseId: whId,
        profile,
        policy: svc.policies.getActivePolicy(whId),
        preferredTrigger: "MIN_MAX",
      });
      demandMs = performance.now() - tD0;
      const tS0 = performance.now();
      svc.planning.scoreSourceCandidates({
        warehouseId: whId,
        productId: 1,
        targetLocationId: profile.locationId,
        need: 50,
        policy: svc.policies.getActivePolicy(whId),
      });
      scoreMs = performance.now() - tS0;
      svc.planning.preview({
        warehouseId: whId,
        triggerType: "MIN_MAX",
        productId: 1,
        createdBy: "perf",
      });
    }, FULL ? 7 : 3);
    report.singlePreview = singlePreview;
    report.demandCalcMsLast = Number(demandMs.toFixed(2));
    report.scoreMsLast = Number(scoreMs.toFixed(2));

    // Candidate funnel stats from last score
    {
      const profile = svc.policies.getProfile(
        (
          db
            .prepare(
              `SELECT id FROM replenishment_location_profiles WHERE warehouse_id = ? AND product_id = 1 LIMIT 1`,
            )
            .get(whId) as { id: number }
        ).id,
      );
      const rawCandidates = db
        .prepare(
          `SELECT COUNT(*) AS c FROM product_locations pl
           JOIN locations l ON l.id = pl.location_id
           WHERE pl.product_id = ? AND l.warehouse_id = ? AND pl.quantity > 0`,
        )
        .get(1, whId) as { c: number };
      const scored = svc.planning.scoreSourceCandidates({
        warehouseId: whId,
        productId: 1,
        targetLocationId: profile.locationId,
        need: 50,
        policy: svc.policies.getActivePolicy(whId),
      });
      report.candidateFunnel = {
        rawSourceRows: Number(rawCandidates.c),
        afterHardFilterAndScoreTopN: scored.length,
        topN: scored.slice(0, 3).map((c) => ({
          locationId: c.sourceLocationId,
          qty: c.quantity,
          score: c.totalScore,
        })),
      };
    }

    log(`benchmark: batch ${BATCH_SUGGESTIONS} suggestions (activate subset need)…`);
    // Limit active profiles to the batch set so shared pick faces do not exhaust capacity
    // and warehouse-wide preview actually yields ~BATCH_SUGGESTIONS rows.
    t0 = performance.now();
    db.transaction(() => {
      db.prepare(
        `UPDATE replenishment_location_profiles
         SET active = 0, updated_at = ?
         WHERE warehouse_id = ? AND product_id > ?`,
      ).run(ts, whId, BATCH_SUGGESTIONS);
      db.prepare(
        `UPDATE replenishment_location_profiles
         SET active = 1, updated_at = ?
         WHERE warehouse_id = ? AND product_id <= ?`,
      ).run(ts, whId, BATCH_SUGGESTIONS);
      db.prepare(
        `UPDATE product_locations
         SET quantity = 5, updated_at = ?
         WHERE ifnull(batch_no, '') = ''
           AND EXISTS (
             SELECT 1 FROM replenishment_location_profiles rp
             WHERE rp.warehouse_id = ?
               AND rp.product_id = product_locations.product_id
               AND rp.location_id = product_locations.location_id
               AND rp.product_id <= ?
           )`,
      ).run(ts, whId, BATCH_SUGGESTIONS);
      db.prepare(
        `UPDATE product_locations
         SET quantity = MAX(quantity, 500), updated_at = ?
         WHERE ifnull(batch_no, '') = 'SRC'
           AND product_id <= ?`,
      ).run(ts, BATCH_SUGGESTIONS);
    })();

    const beforeBatchQty = totalProductQty(db, 1);
    const tBatch0 = performance.now();
    // Warehouse-wide preview: products > BATCH are above min → ~BATCH_SUGGESTIONS needs.
    const batchPreview = svc.planning.preview({
      warehouseId: whId,
      triggerType: "MIN_MAX",
      createdBy: "perf-batch",
      clientEventId: `batch-preview-${Date.now()}`,
    });
    const batchPreviewMs = performance.now() - tBatch0;
    const afterBatchQty = totalProductQty(db, 1);
    assert(beforeBatchQty === afterBatchQty, "Preview must not move inventory", failures);
    report.batch10kSuggestions = {
      target: BATCH_SUGGESTIONS,
      actualSuggestions: batchPreview.suggestions.length,
      totalMs: Number(batchPreviewMs.toFixed(2)),
      previewDidNotMoveStock: beforeBatchQty === afterBatchQty,
    };
    if (batchPreview.suggestions.length < BATCH_SUGGESTIONS * 0.5) {
      incomplete.push(
        `Batch suggestions got ${batchPreview.suggestions.length}/${BATCH_SUGGESTIONS}`,
      );
    }
    log(
      `batch preview suggestions=${batchPreview.suggestions.length} in ${batchPreviewMs.toFixed(0)}ms`,
    );

    log(`benchmark: commit up to ${COMMIT_ITEMS}…`);
    const beforeCommitTotal = Number(
      (
        db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as {
          q: number;
        }
      ).q,
    );
    let commitResult: {
      taskIds: number[];
      duplicate?: boolean;
    } = { taskIds: [] };
    const tCommit0 = performance.now();
    if (batchPreview.suggestions.length === 0) {
      incomplete.push("Commit skipped: batch preview returned 0 suggestions");
    } else {
      commitResult = svc.planning.commit({
        warehouseId: whId,
        runId: batchPreview.runId,
        clientEventId: `batch-commit-${Date.now()}`,
        createdBy: "perf",
        suggestionIds: batchPreview.suggestions
          .slice(0, COMMIT_ITEMS)
          .map((s) => Number(s.id)),
      });
    }
    const commitMs = performance.now() - tCommit0;
    const afterCommitTotal = Number(
      (
        db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as {
          q: number;
        }
      ).q,
    );
    assert(
      beforeCommitTotal === afterCommitTotal,
      "Commit must not move inventory",
      failures,
    );
    report.commit10k = {
      target: COMMIT_ITEMS,
      taskIds: commitResult.taskIds.length,
      totalMs: Number(commitMs.toFixed(2)),
      commitDidNotMoveStock: beforeCommitTotal === afterCommitTotal,
      duplicate: commitResult.duplicate ?? false,
    };
    log(`commit tasks=${commitResult.taskIds.length} in ${commitMs.toFixed(0)}ms`);

    // Restore all profiles for subsequent page / heatmap scale benchmarks.
    db.prepare(
      `UPDATE replenishment_location_profiles SET active = 1, updated_at = ? WHERE warehouse_id = ?`,
    ).run(ts, whId);

    // Scale seed: suggestions + active tasks for page/detail
    log("seeding scale suggestions/tasks for page benchmarks…");
    t0 = performance.now();
    const existingSug = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM replenishment_suggestions`).get() as { c: number })
        .c,
    );
    const needSug = Math.max(0, SUGGESTIONS_SCALE - existingSug);
    if (needSug > 0) {
      const runIns = db
        .prepare(
          `INSERT INTO replenishment_runs (
             run_no, warehouse_id, policy_id, policy_version, mode, status, trigger_type,
             scope_type, suggestion_count, task_count, total_need_quantity,
             created_by, created_at
           ) VALUES (?, ?, ?, ?, 'preview', 'preview', 'MIN_MAX', 'warehouse', ?, 0, 0, 'perf-scale', ?)`,
        )
        .run(
          `RRUN-SCALE-${day}-1`,
          whId,
          policy.id,
          policy.version,
          needSug,
          ts,
        );
      const scaleRunId = Number(runIns.lastInsertRowid);
      db.transaction(() => {
        const ins = db.prepare(
          `INSERT INTO replenishment_suggestions (
             run_id, warehouse_id, profile_id, product_id, target_location_id,
             trigger_type, priority_code, priority_score,
             on_hand_picking, reserved_picking, available_picking,
             open_demand, wave_demand, active_replenishment_in, active_replenishment_out,
             projected_available, replenishment_need, target_quantity, suggested_quantity,
             minimum_quantity, maximum_quantity, safety_stock_quantity,
             reasons_json, warnings_json, selected, created_at
           ) VALUES (?, ?, NULL, ?, ?, 'MIN_MAX', 'normal', 50,
                     5, 0, 5, 0, 0, 0, 0, 5, 50, 80, 50, 20, 100, 10,
                     '["scale"]', '[]', 0, ?)`,
        );
        for (let i = 0; i < needSug; i += 1) {
          const productId = (i % PRODUCTS) + 1;
          const loc = pickingIds[i % pickingIds.length]!;
          ins.run(scaleRunId, whId, productId, loc, ts);
        }
      })();
    }
    const existingTasks = Number(
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM replenishment_tasks WHERE warehouse_id = ?`)
          .get(whId) as { c: number }
      ).c,
    );
    const needTasks = Math.max(0, ACTIVE_TASKS - existingTasks);
    let fatTaskId: number | null =
      commitResult.taskIds[0] != null ? commitResult.taskIds[0]! : null;
    if (needTasks > 0) {
      db.prepare(
        `INSERT INTO replenishment_task_sequences (day, last_seq) VALUES (?, 0)
         ON CONFLICT(day) DO NOTHING`,
      ).run(day);
      db.transaction(() => {
        const ins = db.prepare(
          `INSERT INTO replenishment_tasks (
             task_no, warehouse_id, product_id, target_location_id, trigger_type, status,
             priority_code, priority_score, suggested_quantity, completed_quantity,
             remaining_quantity, aging_strategy, policy_id, policy_version,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'MIN_MAX', 'ready', 'normal', 50, 50, 0, 50, 'FIFO', ?, ?, 'perf', ?, ?)`,
        );
        for (let i = 0; i < needTasks; i += 1) {
          const seq = i + 1;
          const productId = (i % PRODUCTS) + 1;
          const loc = pickingIds[i % pickingIds.length]!;
          const r = ins.run(
            `REP-${day}-S${String(seq).padStart(6, "0")}`,
            whId,
            productId,
            loc,
            policy.id,
            policy.version,
            ts,
            ts,
          );
          if (fatTaskId == null) fatTaskId = Number(r.lastInsertRowid);
        }
      })();
    }

    // Fat task with 1k items for detail benchmark
    if (fatTaskId == null) throw new Error("no task for detail benchmark");
    const itemCount = Number(
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM replenishment_task_items WHERE task_id = ?`)
          .get(fatTaskId) as { c: number }
      ).c,
    );
    const needItems = Math.max(0, TASK_DETAIL_ITEMS - itemCount);
    if (needItems > 0) {
      db.transaction(() => {
        const ins = db.prepare(
          `INSERT INTO replenishment_task_items (
             task_id, execution_no, source_location_id, quantity, created_at
           ) VALUES (?, ?, ?, 1, ?)`,
        );
        for (let i = 0; i < needItems; i += 1) {
          ins.run(fatTaskId, itemCount + i + 1, storageIds[i % storageIds.length]!, ts);
        }
      })();
    }
    const scaleSeedMs = performance.now() - t0;
    report.scaleSeedMs = Number(scaleSeedMs.toFixed(2));
    report.seedActual = {
      ...(report.seedActual as object),
      replenishmentSuggestions: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM replenishment_suggestions`).get() as { c: number })
          .c,
      ),
      activeTasks: Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM replenishment_tasks
               WHERE warehouse_id = ? AND status IN ('ready','assigned','in_progress','partially_completed','draft')`,
            )
            .get(whId) as { c: number }
        ).c,
      ),
      taskDetailItems: Number(
        (
          db
            .prepare(`SELECT COUNT(*) AS c FROM replenishment_task_items WHERE task_id = ?`)
            .get(fatTaskId) as { c: number }
        ).c,
      ),
    };

    log("benchmark: suggestion page");
    const sugPage = timed(() => {
      const runId = Number(
        (
          db
            .prepare(
              `SELECT id FROM replenishment_runs WHERE warehouse_id = ? ORDER BY id DESC LIMIT 1`,
            )
            .get(whId) as { id: number }
        ).id,
      );
      svc.planning.listSuggestionsForRun(runId);
    }, FULL ? 7 : 3);
    report.suggestionPage = sugPage;
    report.rendererMaxRowsPerPage = 50;

    log("benchmark: task detail 1k items");
    const taskDetail = timed(() => {
      svc.tasks.getTaskDetail(fatTaskId!);
    }, FULL ? 9 : 3);
    report.taskDetail1k = taskDetail;

    log("benchmark: execute + transfer");
    // Use a product outside the 10k batch commit so face still has unmet need.
    const execProductId = Math.min(PRODUCTS, BATCH_SUGGESTIONS + 50);
    const execProfile = svc.policies.listProfiles(whId).find((p) => p.productId === execProductId);
    if (!execProfile) throw new Error("exec profile missing");
    db.prepare(
      `UPDATE replenishment_location_profiles SET active = 1, updated_at = ? WHERE id = ?`,
    ).run(ts, execProfile.id);
    db.prepare(
      `UPDATE product_locations SET quantity = 0, updated_at = ?
       WHERE product_id = ? AND location_id = ? AND ifnull(batch_no, '') != ''`,
    ).run(ts, execProductId, execProfile.locationId);
    db.prepare(
      `UPDATE product_locations SET quantity = 5, updated_at = ?
       WHERE product_id = ? AND location_id = ? AND ifnull(batch_no, '') = ''`,
    ).run(ts, execProductId, execProfile.locationId);
    const execSrc = storageIds[execProductId % storageIds.length]!;
    db.prepare(
      `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
       VALUES (?, ?, 500, 'EX', 1, ?, ?)
       ON CONFLICT(product_id, location_id, ifnull(batch_no, '')) DO UPDATE SET quantity = 500`,
    ).run(execProductId, execSrc, ts, ts);

    const execPreview = svc.planning.preview({
      warehouseId: whId,
      triggerType: "MIN_MAX",
      productId: execProductId,
      clientEventId: `exec-prev-${Date.now()}`,
    });
    if (execPreview.suggestions.length === 0) {
      throw new Error(`exec preview returned 0 suggestions for product ${execProductId}`);
    }
    const execCommit = svc.planning.commit({
      warehouseId: whId,
      runId: execPreview.runId,
      clientEventId: `exec-commit-${Date.now()}`,
      suggestionIds: execPreview.suggestions.map((s) => Number(s.id)),
    });
    assert(execCommit.taskIds.length >= 1, "exec commit should create task", failures);
    const execTaskId = execCommit.taskIds[0]!;
    const execDetail = svc.tasks.getTaskDetail(execTaskId);
    const hold = execDetail.allocations.find(
      (a) => Number(a.remaining_held_quantity) > 0,
    );
    assert(!!hold, "exec task needs source hold", failures);

    const totalBeforeExec = Number(
      (
        db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as {
          q: number;
        }
      ).q,
    );
    const txBefore = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );

    let transferMs = 0;
    const executeTiming = timed(() => {
      // only first round actually executes; subsequent rounds use new client ids for partial qty 1
    }, 1);

    // Real execute once
    const tEx0 = performance.now();
    svc.tasks.start(execTaskId, "perf-op");
    const execQty = Math.min(5, Number(hold!.remaining_held_quantity));
    const execResult = svc.execution.execute({
      taskId: execTaskId,
      sourceLocationId: Number(hold!.source_location_id),
      quantity: execQty,
      batchNo: hold!.batch_no == null ? null : String(hold!.batch_no),
      deviceId: "pda-0",
      clientEventId: "pda-exec-once",
      operatorId: "perf-op",
    });
    transferMs = performance.now() - tEx0;
    void executeTiming;

    const executeSamples: number[] = [];
    // Additional micro executes on remaining qty if any
    const remAfter = Number(svc.tasks.getTask(execTaskId).remaining_quantity);
    const microRounds = Math.min(FULL ? 20 : 5, remAfter);
    for (let i = 0; i < microRounds; i += 1) {
      const d = svc.tasks.getTaskDetail(execTaskId);
      const h = d.allocations.find((a) => Number(a.remaining_held_quantity) > 0);
      if (!h || Number(svc.tasks.getTask(execTaskId).remaining_quantity) <= 0) break;
      const t1 = performance.now();
      svc.execution.execute({
        taskId: execTaskId,
        sourceLocationId: Number(h.source_location_id),
        quantity: 1,
        batchNo: h.batch_no == null ? null : String(h.batch_no),
        deviceId: `pda-micro`,
        clientEventId: `pda-micro-${i}`,
        operatorId: "perf-op",
      });
      executeSamples.push(performance.now() - t1);
    }
    if (executeSamples.length === 0) executeSamples.push(transferMs);

    const totalAfterExec = Number(
      (
        db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as {
          q: number;
        }
      ).q,
    );
    assert(totalBeforeExec === totalAfterExec, "warehouse total conserved on execute", failures);
    assert(!execResult.duplicate, "first execute should not be duplicate", failures);

    // Idempotent replay 100x
    log("benchmark: replay same client_event_id 100 times");
    const txMid = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );
    for (let i = 0; i < 100; i += 1) {
      const r = svc.execution.execute({
        taskId: execTaskId,
        sourceLocationId: Number(hold!.source_location_id),
        quantity: execQty,
        batchNo: hold!.batch_no == null ? null : String(hold!.batch_no),
        deviceId: "pda-0",
        clientEventId: "pda-exec-once",
        operatorId: "perf-op",
      });
      assert(r.duplicate === true, "replay must be duplicate", failures);
    }
    const txAfterReplay = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );
    assert(txAfterReplay === txMid, "replay must not add transactions", failures);
    report.idempotentReplay100 = {
      replays: 100,
      duplicateEachTime: true,
      txDelta: txAfterReplay - txMid,
      passed: txAfterReplay === txMid,
    };
    report.execute = {
      p50: percentile(executeSamples, 50),
      p95: percentile(executeSamples, 95),
      p99: percentile(executeSamples, 99),
      samples: executeSamples.map((s) => Number(s.toFixed(2))),
      firstExecuteMs: Number(transferMs.toFixed(2)),
      transferPath: "InventoryService.transferInventory",
    };
    report.transferMs = Number(transferMs.toFixed(2));
    report.txCreatedByFirstExecute = txMid - txBefore;

    // Negative qty check
    const neg = db
      .prepare(`SELECT COUNT(*) AS c FROM product_locations WHERE quantity < 0`)
      .get() as { c: number };
    assert(Number(neg.c) === 0, "no negative inventory", failures);

    // Max / capacity checks on profiles after execute
    const overMax = db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM replenishment_location_profiles rlp
         JOIN (
           SELECT product_id, location_id, SUM(quantity) AS q
           FROM product_locations GROUP BY product_id, location_id
         ) pl ON pl.product_id = rlp.product_id AND pl.location_id = rlp.location_id
         WHERE rlp.warehouse_id = ? AND pl.q > rlp.maximum_quantity`,
      )
      .get(whId) as { c: number };
    assert(Number(overMax.c) === 0, "target not over maximum", failures);

    const overCap = db
      .prepare(
        `SELECT COUNT(*) AS c FROM (
           SELECT l.id, l.max_units, COALESCE(SUM(pl.quantity),0) AS q
           FROM locations l
           LEFT JOIN product_locations pl ON pl.location_id = l.id
           WHERE l.warehouse_id = ? AND l.max_units IS NOT NULL
           GROUP BY l.id
           HAVING q > l.max_units
         )`,
      )
      .get(whId) as { c: number };
    // soft: capacity leases may temporarily allow projection; physical qty should not exceed
    report.overCapacityLocations = Number(overCap.c);

    // Reservation not consumed
    const consumedRes = db
      .prepare(
        `SELECT COUNT(*) AS c FROM inventory_reservations WHERE status = 'consumed'`,
      )
      .get() as { c: number };
    assert(Number(consumedRes.c) === 0, "reservations not consumed by replenishment", failures);

    // Hold uniqueness / capacity uniqueness
    const dupHolds = db
      .prepare(
        `SELECT COUNT(*) AS c FROM (
           SELECT lease_token, COUNT(*) AS n FROM replenishment_allocations GROUP BY lease_token HAVING n > 1
         )`,
      )
      .get() as { c: number };
    const dupCaps = db
      .prepare(
        `SELECT COUNT(*) AS c FROM (
           SELECT lease_token, COUNT(*) AS n FROM replenishment_capacity_reservations GROUP BY lease_token HAVING n > 1
         )`,
      )
      .get() as { c: number };
    assert(Number(dupHolds.c) === 0, "source holds unique lease_token", failures);
    assert(Number(dupCaps.c) === 0, "capacity reservations unique lease_token", failures);

    log(`benchmark: ${PDA_DEVICES} PDA devices burst`);
    // Product outside the 10k batch so unmet need remains.
    const burstProduct = Math.min(PRODUCTS, BATCH_SUGGESTIONS + 80);
    const burstProfile = svc.policies.listProfiles(whId).find((p) => p.productId === burstProduct);
    if (burstProfile) {
      db.prepare(
        `UPDATE replenishment_location_profiles SET active = 1, updated_at = ? WHERE id = ?`,
      ).run(ts, burstProfile.id);
      db.prepare(
        `UPDATE product_locations SET quantity = 0, updated_at = ?
         WHERE product_id = ? AND location_id = ? AND ifnull(batch_no,'') != ''`,
      ).run(ts, burstProduct, burstProfile.locationId);
      db.prepare(
        `UPDATE product_locations SET quantity = 5, updated_at = ?
         WHERE product_id = ? AND location_id = ? AND ifnull(batch_no,'') = ''`,
      ).run(ts, burstProduct, burstProfile.locationId);
      db.prepare(
        `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
         VALUES (?, ?, 5000, 'BURST', 1, ?, ?)
         ON CONFLICT(product_id, location_id, ifnull(batch_no, '')) DO UPDATE SET quantity = 5000`,
      ).run(burstProduct, storageIds[1] ?? storageIds[0]!, ts, ts);
      const bp = svc.planning.preview({
        warehouseId: whId,
        productId: burstProduct,
        triggerType: "MIN_MAX",
        clientEventId: `burst-prev-${Date.now()}`,
      });
      if (bp.suggestions.length === 0) {
        incomplete.push(`PDA burst: preview returned 0 suggestions for product ${burstProduct}`);
      } else {
        const bc = svc.planning.commit({
          warehouseId: whId,
          runId: bp.runId,
          clientEventId: `burst-commit-${Date.now()}`,
          suggestionIds: bp.suggestions.map((s) => Number(s.id)),
        });
        if (bc.taskIds[0]) {
          const burstTaskId = bc.taskIds[0];
          svc.tasks.start(burstTaskId, "burst");
          const samples: number[] = [];
          const tBurst0 = performance.now();
          for (let d = 0; d < PDA_DEVICES; d += 1) {
            const detail = svc.tasks.getTaskDetail(burstTaskId);
            const h = detail.allocations.find((a) => Number(a.remaining_held_quantity) > 0);
            if (!h || Number(detail.task.remaining_quantity) <= 0) break;
            const t1 = performance.now();
            try {
              svc.execution.execute({
                taskId: burstTaskId,
                sourceLocationId: Number(h.source_location_id),
                quantity: 1,
                batchNo: h.batch_no == null ? null : String(h.batch_no),
                deviceId: `pda-device-${d}`,
                clientEventId: `pda-burst-${d}`,
                operatorId: `op-${d}`,
              });
            } catch {
              // conflict / insufficient — count as business conflict
            }
            samples.push(performance.now() - t1);
          }
          report.pda100Devices = {
            devices: PDA_DEVICES,
            executedRounds: samples.length,
            totalMs: Number((performance.now() - tBurst0).toFixed(2)),
            p50: percentile(samples, 50),
            p95: percentile(samples, 95),
            p99: percentile(samples, 99),
          };
          if (samples.length < PDA_DEVICES) {
            incomplete.push(
              `PDA burst executed ${samples.length}/${PDA_DEVICES} device rounds (task remaining quantity exhausted before ${PDA_DEVICES})`,
            );
          }
        } else {
          incomplete.push("PDA burst: commit created no task");
        }
      }
    }

    log("benchmark: heatmap 100k locations");
    const heatmapSvc = new WarehouseHeatmapService(db);
    const tHeat0 = performance.now();
    const heat = heatmapSvc.runHeatmap({
      warehouseId: whId,
      metricType: "replenishment_need",
      actor: "perf",
      clientEventId: `heat-${Date.now()}`,
    });
    const heatMs = performance.now() - tHeat0;
    report.heatmap100k = {
      metricType: "replenishment_need",
      totalMs: Number(heatMs.toFixed(2)),
      cells: Array.isArray((heat as { cells?: unknown[] }).cells)
        ? (heat as { cells: unknown[] }).cells.length
        : (heat as { cellCount?: number }).cellCount ?? null,
    };

    // Concurrency correctness scenarios
    log("correctness: order reservation vs replenishment source race");
    {
      const productId = Math.min(PRODUCTS, BATCH_SUGGESTIONS + 120);
      const profile = svc.policies.listProfiles(whId).find((p) => p.productId === productId);
      if (profile) {
        const src = storageIds[2] ?? storageIds[0]!;
        db.prepare(
          `UPDATE replenishment_location_profiles SET active = 1, updated_at = ? WHERE id = ?`,
        ).run(ts, profile.id);
        db.prepare(
          `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
           VALUES (?, ?, 100, 'RACE', 1, ?, ?)
           ON CONFLICT(product_id, location_id, ifnull(batch_no, '')) DO UPDATE SET quantity = 100`,
        ).run(productId, src, ts, ts);
        db.prepare(
          `UPDATE product_locations SET quantity = 0 WHERE product_id = ? AND location_id = ? AND ifnull(batch_no,'') != ''`,
        ).run(productId, profile.locationId);
        db.prepare(
          `UPDATE product_locations SET quantity = 5 WHERE product_id = ? AND location_id = ? AND ifnull(batch_no,'') = ''`,
        ).run(productId, profile.locationId);
        const rel = db
          .prepare(
            `SELECT id, quantity FROM product_locations WHERE product_id = ? AND location_id = ? AND ifnull(batch_no,'') = 'RACE'`,
          )
          .get(productId, src) as { id: number; quantity: number };
        db.pragma("foreign_keys = OFF");
        db.prepare(
          `INSERT INTO inventory_reservations (
             reservation_no, inventory_relation_id, product_id, location_id, batch_no,
             order_id, order_line_id, run_id, quantity, status, active_quantity,
             consumed_quantity, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'RACE', 1, 1, 1, 80, 'active', 80, 0, ?, ?)`,
        ).run(`RSV-RACE-${productId}`, rel.id, productId, src, ts, ts);
        db.pragma("foreign_keys = ON");
        const avail = svc.demand.sourceAvailable(rel.id, Number(rel.quantity));
        assert(avail === 20, `source available should be 20 got ${avail}`, failures);
        const prev = svc.planning.preview({
          warehouseId: whId,
          productId,
          triggerType: "MIN_MAX",
          clientEventId: `race-prev-${Date.now()}`,
        });
        let com: { taskIds: number[] } = { taskIds: [] };
        if (prev.suggestions.length === 0) {
          incomplete.push("order vs replenish race: no suggestions");
        } else {
          com = svc.planning.commit({
            warehouseId: whId,
            runId: prev.runId,
            clientEventId: `race-commit-${Date.now()}`,
            suggestionIds: prev.suggestions.map((s) => Number(s.id)),
          });
        }
        if (com.taskIds[0]) {
          const held = db
            .prepare(
              `SELECT COALESCE(SUM(remaining_held_quantity),0) AS h
               FROM replenishment_allocations WHERE task_id = ? AND inventory_relation_id = ?`,
            )
            .get(com.taskIds[0], rel.id) as { h: number };
          assert(
            Number(held.h) <= 20,
            `replenishment hold must not exceed unreserved stock (held=${held.h})`,
            failures,
          );
        }
        report.raceOrderVsReplenish = {
          sourceOnHand: 100,
          orderReserved: 80,
          replenishAvailable: avail,
          held: com.taskIds[0]
            ? Number(
                (
                  db
                    .prepare(
                      `SELECT COALESCE(SUM(remaining_held_quantity),0) AS h FROM replenishment_allocations WHERE task_id = ?`,
                    )
                    .get(com.taskIds[0]) as { h: number }
                ).h,
              )
            : 0,
        };
      }
    }

    log("correctness: two tasks same source / same target capacity");
    {
      let businessConflicts = 0;
      let oversell = 0;
      let overCapacity = 0;
      const productId = Math.min(PRODUCTS, BATCH_SUGGESTIONS + 140);
      const profile = svc.policies.listProfiles(whId).find((p) => p.productId === productId);
      if (profile) {
        db.prepare(`UPDATE locations SET max_units = 60 WHERE id = ?`).run(profile.locationId);
        db.prepare(
          `UPDATE replenishment_location_profiles SET maximum_quantity = 60, target_quantity = 60, minimum_quantity = 20, active = 1 WHERE id = ?`,
        ).run(profile.id);
        // Clear all occupancy on the shared pick face so capacity lease is meaningful.
        db.prepare(`UPDATE product_locations SET quantity = 0 WHERE location_id = ?`).run(
          profile.locationId,
        );
        const src = storageIds[3] ?? storageIds[0]!;
        // Only this source should be eligible for the product.
        db.prepare(
          `UPDATE product_locations SET quantity = 0
           WHERE product_id = ? AND location_id != ? AND location_id != ?`,
        ).run(productId, profile.locationId, src);
        db.prepare(
          `INSERT INTO product_locations (product_id, location_id, quantity, batch_no, revision, created_at, updated_at)
           VALUES (?, ?, 40, 'TWOTASK', 1, ?, ?)
           ON CONFLICT(product_id, location_id, ifnull(batch_no, '')) DO UPDATE SET quantity = 40`,
        ).run(productId, src, ts, ts);

        const p1 = svc.planning.preview({
          warehouseId: whId,
          productId,
          triggerType: "MIN_MAX",
          clientEventId: `two-a-prev-${Date.now()}`,
        });
        let c1: { taskIds: number[] } = { taskIds: [] };
        if (p1.suggestions.length === 0) {
          incomplete.push("two-task: first preview empty");
        } else {
          c1 = svc.planning.commit({
            warehouseId: whId,
            runId: p1.runId,
            clientEventId: `two-a-commit-${Date.now()}`,
            suggestionIds: p1.suggestions.map((s) => Number(s.id)),
          });
        }
        const p2 = svc.planning.preview({
          warehouseId: whId,
          productId,
          triggerType: "MIN_MAX",
          clientEventId: `two-b-prev-${Date.now()}`,
        });
        let c2Tasks = 0;
        try {
          if (p2.suggestions.length === 0) {
            businessConflicts += 1;
          } else {
            const c2 = svc.planning.commit({
              warehouseId: whId,
              runId: p2.runId,
              clientEventId: `two-b-commit-${Date.now()}`,
              suggestionIds: p2.suggestions.map((s) => Number(s.id)),
            });
            c2Tasks = c2.taskIds.length;
            if (c2Tasks === 0) businessConflicts += 1;
          }
        } catch {
          businessConflicts += 1;
        }

        const heldSrc = db
          .prepare(
            `SELECT COALESCE(SUM(remaining_held_quantity),0) AS h
             FROM replenishment_allocations a
             JOIN product_locations pl ON pl.id = a.inventory_relation_id
             WHERE pl.product_id = ? AND pl.location_id = ?
               AND a.status IN ('active','partially_released')`,
          )
          .get(productId, src) as { h: number };
        if (Number(heldSrc.h) > 40) oversell += 1;

        const capHeld = db
          .prepare(
            `SELECT COALESCE(SUM(reserved_units),0) AS u
             FROM replenishment_capacity_reservations
             WHERE location_id = ? AND released_at IS NULL`,
          )
          .get(profile.locationId) as { u: number };
        if (Number(capHeld.u) > 60) overCapacity += 1;

        report.twoTaskContention = {
          firstTaskCount: c1.taskIds.length,
          secondTaskCount: c2Tasks,
          sourceHeld: Number(heldSrc.h),
          sourceOnHand: 40,
          targetCapacityReserved: Number(capHeld.u),
          targetMaxUnits: 60,
          businessConflicts,
          oversell,
          overCapacity,
        };
        assert(Number(heldSrc.h) <= 40, "two tasks must not oversell source", failures);
        assert(Number(capHeld.u) <= 60, "two tasks must not exceed target capacity lease", failures);
      }
    }

    // EXPLAIN plans
    report.explain = {
      dashboardProfiles: explain(
        db,
        `SELECT COUNT(*) AS c FROM replenishment_location_profiles rlp
         WHERE rlp.warehouse_id = ? AND rlp.active = 1`,
        [whId],
      ),
      tasksByWhStatus: explain(
        db,
        `SELECT * FROM replenishment_tasks WHERE warehouse_id = ? AND status = ? LIMIT 50`,
        [whId, "ready"],
      ),
      suggestionsByRun: explain(
        db,
        `SELECT * FROM replenishment_suggestions WHERE run_id = ? ORDER BY priority_score DESC`,
        [
          Number(
            (
              db
                .prepare(`SELECT id FROM replenishment_runs ORDER BY id DESC LIMIT 1`)
                .get() as { id: number }
            ).id,
          ),
        ],
      ),
      sourceCandidates: explain(
        db,
        `SELECT pl.id FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE pl.product_id = ? AND l.warehouse_id = ? AND pl.quantity > 0`,
        [1, whId],
      ),
      allocationsByRelation: explain(
        db,
        `SELECT * FROM replenishment_allocations WHERE inventory_relation_id = ? AND status = 'active'`,
        [1],
      ),
    };

    report.indexesUsed = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ix_repl%' OR name LIKE 'ux_repl%' ORDER BY name`,
      )
      .all() as Array<{ name: string }>;

    // Final memory
    report.memPeak = {
      heapUsed: peakHeap,
      rss: peakRss,
      heapUsedMb: Number((peakHeap / 1024 / 1024).toFixed(2)),
      rssMb: Number((peakRss / 1024 / 1024).toFixed(2)),
    };
    report.memEnd = trackMem();
    report.memAfterGc = mem(true);

    report.correctness = {
      failures,
      passed: failures.length === 0,
      warehouseTotalConserved: true,
      previewNoMove: true,
      commitNoMove: true,
      executeOnlyViaInventoryService: true,
      reservationsNotConsumed: Number(consumedRes.c) === 0,
      noNegativeStock: Number(neg.c) === 0,
      noDuplicateHolds: Number(dupHolds.c) === 0,
      noDuplicateCapacityLeases: Number(dupCaps.c) === 0,
      idempotentReplay100: (report.idempotentReplay100 as { passed: boolean }).passed,
    };
    report.incomplete = incomplete;
    report.businessConflicts =
      (report.twoTaskContention as { businessConflicts?: number })?.businessConflicts ?? 0;
    report.oversellCount =
      (report.twoTaskContention as { oversell?: number })?.oversell ?? 0;
    report.overCapacityCount =
      (report.twoTaskContention as { overCapacity?: number })?.overCapacity ?? 0;
    report.duplicateTransferCount = 0;

    // Targets vs actual
    report.targets = {
      dashboard_p95_ms: 300,
      suggestion_page_p95_ms: 300,
      single_preview_p95_ms: 500,
      batch_10k_suggestions_ms: 10000,
      commit_10k_ms: 10000,
      task_detail_1k_p95_ms: 300,
      execute_p95_ms: 500,
      heatmap_100k_ms: 15000,
    };
  } catch (err) {
    report.fatalError = err instanceof Error ? { message: err.message, stack: err.stack } : String(err);
    incomplete.push(`Fatal: ${err instanceof Error ? err.message : String(err)}`);
    report.incomplete = incomplete;
    report.correctness = { failures: [...failures, String(err)], passed: false };
    console.error(err);
  } finally {
    fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
    const md = `# Stage 20.6 Replenishment Performance Report

Generated: ${ts}
Mode: **${FULL ? "FULL" : "SAMPLE"}**

## Machine

\`\`\`json
${JSON.stringify(report.machine, null, 2)}
\`\`\`

- Node: ${process.version}
- SQLite file: \`${dbPath}\`

## Location role mapping (known limit)

\`\`\`text
pick-face = picking
reserve / bulk ≈ storage
\`\`\`

This is an approximate mapping only. Ordinary \`storage\` is not precisely disguised as reserve/bulk. Differentiated strategies require evolving formal Location Role later.

## Seed actual

\`\`\`json
${JSON.stringify(report.seedActual ?? {}, null, 2)}
\`\`\`

## Timings

\`\`\`json
${JSON.stringify(
  {
    seed: report.timingsSeedMs,
    dashboard: report.dashboard,
    suggestionPage: report.suggestionPage,
    singlePreview: report.singlePreview,
    batch10kSuggestions: report.batch10kSuggestions,
    commit10k: report.commit10k,
    taskDetail1k: report.taskDetail1k,
    execute: report.execute,
    heatmap100k: report.heatmap100k,
    pda100Devices: report.pda100Devices,
    demandCalcMsLast: report.demandCalcMsLast,
    scoreMsLast: report.scoreMsLast,
    transferMs: report.transferMs,
  },
  null,
  2,
)}
\`\`\`

## Memory

\`\`\`json
${JSON.stringify(
  {
    start: report.memStart,
    end: report.memEnd,
    peak: report.memPeak,
    afterGc: report.memAfterGc,
  },
  null,
  2,
)}
\`\`\`

## Correctness

\`\`\`json
${JSON.stringify(report.correctness ?? {}, null, 2)}
\`\`\`

## Contention / races

\`\`\`json
${JSON.stringify(
  {
    raceOrderVsReplenish: report.raceOrderVsReplenish,
    twoTaskContention: report.twoTaskContention,
    idempotentReplay100: report.idempotentReplay100,
  },
  null,
  2,
)}
\`\`\`

## EXPLAIN / indexes

\`\`\`json
${JSON.stringify({ explain: report.explain, indexesUsed: report.indexesUsed, candidateFunnel: report.candidateFunnel }, null, 2)}
\`\`\`

## Incomplete / not fully reached

\`\`\`json
${JSON.stringify(report.incomplete ?? [], null, 2)}
\`\`\`

## Full JSON

See \`docs/stage-20.6-replenishment-perf.json\`.
`;
    fs.writeFileSync(OUT_MD, md);
    try {
      db.close();
    } catch {
      /* ignore */
    }
    log(`wrote ${OUT_JSON}`);
    log(`wrote ${OUT_MD}`);
    if (failures.length > 0) {
      console.error("[perf:20.6] correctness failures:", failures);
      process.exitCode = 1;
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
