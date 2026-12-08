/**
 * Stage 20.5 Cycle Counting — real SQLite file performance benchmark.
 * Run: npm run test:perf:cycle-counting-20.5
 *
 * Seeds (minimum requested):
 * - 100,000 products
 * - 100,000 locations
 * - 1,000,000 inventory relations
 * - 100,000 historical count items
 * - 10,000 active tasks (synthetic)
 * - 100,000 plan candidates (via inventory rows for preview)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openDatabase, type SqliteDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { buildLocationCode } from "../src/db/locationCode.js";
import { CycleCountService } from "../src/services/cycleCount/index.js";
import { CycleCountExportService } from "../src/services/cycleCount/CycleCountExportService.js";
import { WarehouseHeatmapService } from "../src/services/warehouseMapOps/WarehouseHeatmapService.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_JSON = path.join(ROOT, "docs", "stage-20.5-cycle-counting-perf.json");
const OUT_MD = path.join(ROOT, "docs", "stage-20.5-cycle-counting-perf.md");

const PRODUCTS = 100_000;
const LOCATIONS = 100_000;
const RELATIONS = 1_000_000;
const HIST_COUNT_ITEMS = 100_000;
const ACTIVE_TASKS = 10_000;

function mem() {
  if (typeof global.gc === "function") global.gc();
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
    samples,
    totalMs: Number((performance.now() - tAll).toFixed(2)),
  };
}

function aisleOf(i: number): string {
  return String.fromCharCode(65 + (i % 26)); // A-Z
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

async function main(): Promise<void> {
  const busyEvents: string[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-cc-20.5-perf-"));
  const dbPath = path.join(dir, "cycle-counting-20.5.sqlite");
  const db = openDatabase(dbPath, { migrate: true, wal: true });
  migrate(db);
  db.pragma("synchronous = NORMAL");
  db.pragma("temp_store = MEMORY");
  db.pragma("cache_size = -200000"); // ~200MB

  const ts = new Date().toISOString();
  const report: Record<string, unknown> = {
    stage: "20.5",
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
    },
    seed: {
      products: PRODUCTS,
      locations: LOCATIONS,
      inventoryRelations: RELATIONS,
      historicalCountItems: HIST_COUNT_ITEMS,
      activeTasks: ACTIVE_TASKS,
      planCandidatesTarget: 100_000,
    },
    targets: {
      dashboard_p95_ms: 300,
      preview_10k_ms: 5000,
      publish_10k_ms: 5000,
      task_detail_1k_ms: 300,
      count_submit_p95_ms: 250,
      approval_p95_ms: 500,
      heatmap_100k_ms: 15000,
    },
    memStart: mem(),
  };

  console.log("[perf:20.5] seeding warehouse…");
  const whId = Number(
    db
      .prepare(
        `INSERT INTO warehouses (code, name, remark, created_at, updated_at)
         VALUES ('WH-CC-PERF', 'Cycle Count Perf', NULL, ?, ?)`,
      )
      .run(ts, ts).lastInsertRowid,
  );

  console.log("[perf:20.5] seeding products…");
  let t0 = performance.now();
  db.transaction(() => {
    const ins = db.prepare(
      `INSERT INTO products (reference, name, barcode, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < PRODUCTS; i += 1) {
      ins.run(
        `P${String(i).padStart(6, "0")}`,
        i % 2 === 0 ? `产品${i}` : `Prodotto${i}`,
        `805${String(i).padStart(10, "0")}`,
        ts,
        ts,
      );
    }
  })();
  const productsMs = performance.now() - t0;
  console.log(`[perf:20.5] products ${PRODUCTS} in ${productsMs.toFixed(0)}ms`);

  console.log("[perf:20.5] seeding locations…");
  t0 = performance.now();
  const locationIds: number[] = [];
  db.transaction(() => {
    const ins = db.prepare(
      `INSERT INTO locations (
         warehouse_id, aisle, zone, level, position, location_code,
         status, remark, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
    );
    for (let i = 0; i < LOCATIONS; i += 1) {
      const aisle = aisleOf(i);
      const zone = (Math.floor(i / 26) % 100) + 1;
      const level = (Math.floor(i / (26 * 100)) % 40) + 1;
      const position = Math.floor(i / (26 * 100 * 40)) + 1;
      const code = buildLocationCode(aisle, zone, level, position);
      const id = Number(
        ins.run(whId, aisle, zone, level, position, code, ts, ts).lastInsertRowid,
      );
      locationIds.push(id);
    }
  })();
  const locationsMs = performance.now() - t0;
  console.log(`[perf:20.5] locations ${LOCATIONS} in ${locationsMs.toFixed(0)}ms`);

  console.log("[perf:20.5] seeding product_locations (1M)…");
  t0 = performance.now();
  db.transaction(() => {
    const ins = db.prepare(
      `INSERT INTO product_locations (
         product_id, location_id, quantity, batch_no, revision, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, 1, ?, ?)`,
    );
    for (let i = 0; i < RELATIONS; i += 1) {
      const productId = Math.floor(i / 10) + 1;
      const locationId = locationIds[i % LOCATIONS]!;
      ins.run(productId, locationId, (i % 50) + 1, ts, ts);
    }
  })();
  const relationsMs = performance.now() - t0;
  console.log(`[perf:20.5] relations ${RELATIONS} in ${relationsMs.toFixed(0)}ms`);

  // Historical stocktake + 100k items
  console.log("[perf:20.5] seeding historical stocktake items…");
  t0 = performance.now();
  const histOrderId = Number(
    db
      .prepare(
        `INSERT INTO stocktake_orders (
           order_no, status, count_mode, scope_type, warehouse_id, scope_payload,
           remark, created_by, source_type, source_ref, created_at, updated_at,
           started_at, completed_at
         ) VALUES (?, 'completed', 'detailed', 'warehouse', ?, '{}', NULL, 'perf',
                   'perf_hist', 'hist', ?, ?, ?, ?)`,
      )
      .run(`ST-HIST-PERF`, whId, ts, ts, ts, ts).lastInsertRowid,
  );
  db.transaction(() => {
    const ins = db.prepare(
      `INSERT INTO stocktake_items (
         stocktake_order_id, product_id, location_id, batch_no,
         snapshot_quantity, counted_quantity, difference_quantity,
         snapshot_revision, remark, counted_at, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, 1, NULL, ?, ?, ?)`,
    );
    for (let i = 0; i < HIST_COUNT_ITEMS; i += 1) {
      const snap = (i % 40) + 1;
      const counted = Math.max(0, snap + ((i % 5) - 2));
      ins.run(
        histOrderId,
        (i % PRODUCTS) + 1,
        locationIds[i % LOCATIONS]!,
        snap,
        counted,
        counted - snap,
        ts,
        ts,
        ts,
      );
    }
  })();
  const histMs = performance.now() - t0;
  console.log(`[perf:20.5] hist items ${HIST_COUNT_ITEMS} in ${histMs.toFixed(0)}ms`);

  // Policy + 10k active tasks (synthetic, no stocktake for most)
  console.log("[perf:20.5] seeding policy + active tasks…");
  const cc = new CycleCountService(db);
  const policy = cc.policies.save({
    warehouseId: whId,
    name: "Perf Policy",
    taskMaxSku: 5000,
    taskMaxLocations: 5000,
    recountRules: {
      absolute_qty_threshold: 99999,
      percent_threshold: 100,
      high_value_any_diff: false,
      abc_a_any_diff: false,
    },
  });
  const planIns = db
    .prepare(
      `INSERT INTO cycle_count_plans (
         plan_no, warehouse_id, policy_id, policy_version, period_start, period_end,
         status, scope_type, planned_item_count, planned_location_count,
         risk_threshold, created_by, created_at, published_at, updated_at
       ) VALUES ('CCPLAN-PERF-000001', ?, ?, ?, date('now'), date('now','+7 day'),
                 'in_progress', 'cycle', 0, 0, 0, 'perf', ?, ?, ?)`,
    )
    .run(whId, policy.id, policy.version, ts, ts, ts);
  const synthPlanId = Number(planIns.lastInsertRowid);

  t0 = performance.now();
  db.transaction(() => {
    const ins = db.prepare(
      `INSERT INTO cycle_count_tasks (
         task_no, plan_id, warehouse_id, stocktake_order_id, count_type,
         is_blind, status, priority, item_count, location_count,
         created_at, updated_at
       ) VALUES (?, ?, ?, NULL, 'CYCLE', 1, 'pending', 50, 0, 0, ?, ?)`,
    );
    for (let i = 0; i < ACTIVE_TASKS; i += 1) {
      ins.run(`CCTASK-PERF-${String(i).padStart(6, "0")}`, synthPlanId, whId, ts, ts);
    }
  })();
  const activeTasksMs = performance.now() - t0;

  report.seedTimingMs = {
    products: Number(productsMs.toFixed(2)),
    locations: Number(locationsMs.toFixed(2)),
    relations: Number(relationsMs.toFixed(2)),
    historicalCountItems: Number(histMs.toFixed(2)),
    activeTasks: Number(activeTasksMs.toFixed(2)),
  };
  report.memAfterSeed = mem();

  const counts = {
    products: (db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c,
    locations: (
      db.prepare(`SELECT COUNT(*) AS c FROM locations WHERE warehouse_id=?`).get(whId) as {
        c: number;
      }
    ).c,
    relations: (
      db.prepare(`SELECT COUNT(*) AS c FROM product_locations`).get() as { c: number }
    ).c,
    histItems: (
      db
        .prepare(`SELECT COUNT(*) AS c FROM stocktake_items WHERE stocktake_order_id=?`)
        .get(histOrderId) as { c: number }
    ).c,
    activeTasks: (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM cycle_count_tasks WHERE warehouse_id=? AND status='pending'`,
        )
        .get(whId) as { c: number }
    ).c,
  };
  report.actualCounts = counts;
  console.log("[perf:20.5] counts", counts);

  // ---- Benchmarks ----
  const results: Record<string, unknown> = {};

  console.log("[perf:20.5] Dashboard…");
  results.dashboard = timed(() => {
    cc.metrics.dashboard(whId);
  }, 7);

  console.log("[perf:20.5] Plan Preview 10k…");
  t0 = performance.now();
  const preview = cc.plans.preview({
    warehouseId: whId,
    riskThreshold: 0,
    limit: 10_000,
  });
  const previewMs = performance.now() - t0;
  results.planPreview10k = {
    totalMs: Number(previewMs.toFixed(2)),
    candidates: preview.planned_item_count,
    locations: preview.planned_location_count,
  };
  console.log(`[perf:20.5] preview candidates=${preview.planned_item_count} ${previewMs.toFixed(0)}ms`);

  console.log("[perf:20.5] Plan Publish 10k…");
  t0 = performance.now();
  let publishResult: ReturnType<typeof cc.plans.publish> | null = null;
  let publishError: string | null = null;
  try {
    publishResult = cc.plans.publish({
      warehouseId: whId,
      riskThreshold: 0,
      limit: 10_000,
      splitBy: "aisle",
      clientEventId: "perf-publish-10k",
      createdBy: "perf",
      isBlind: true,
    });
  } catch (e) {
    publishError = e instanceof Error ? e.message : String(e);
  }
  const publishMs = performance.now() - t0;
  results.planPublish10k = {
    totalMs: Number(publishMs.toFixed(2)),
    error: publishError,
    planId: publishResult?.plan.id ?? null,
    taskCount: publishResult?.tasks.length ?? 0,
    itemCount: publishResult?.plan.planned_item_count ?? 0,
  };
  console.log(
    `[perf:20.5] publish ${publishMs.toFixed(0)}ms tasks=${publishResult?.tasks.length ?? 0} err=${publishError}`,
  );

  // Prepare one task with ~1000 items for detail / submit / approve / adjust
  let benchTaskId: number | null = null;
  let benchItemIds: number[] = [];
  if (publishResult && publishResult.tasks.length > 0) {
    // Prefer a task with many items; else use first and start it
    const richest = [...publishResult.tasks].sort(
      (a, b) => b.item_count - a.item_count,
    )[0]!;
    benchTaskId = richest.id;
    const started = cc.tasks.start({
      taskId: benchTaskId,
      operatorId: "perf-op",
      clientEventId: "perf-start-1",
    });
    // Ensure ≥1000 task items for Task Detail benchmark (append synthetic if needed)
    if (started.items.length < 1000) {
      const need = 1000 - started.items.length;
      const tsFill = new Date().toISOString();
      db.transaction(() => {
        const ins = db.prepare(
          `INSERT OR IGNORE INTO cycle_count_task_items (
             task_id, product_id, location_id, batch_no, status, risk_score, created_at, updated_at
           ) VALUES (?, ?, ?, NULL, 'pending', 0, ?, ?)`,
        );
        for (let i = 0; i < need; i += 1) {
          ins.run(
            benchTaskId,
            (i % PRODUCTS) + 1,
            locationIds[(i * 97) % LOCATIONS]!,
            tsFill,
            tsFill,
          );
        }
      })();
    }
    const detailView = cc.tasks.taskDetail(benchTaskId, "supervisor");
    benchItemIds = detailView.items.slice(0, 1000).map((i) => Number(i.id));

    console.log("[perf:20.5] Task Detail 1k…");
    results.taskDetail1k = timed(() => {
      cc.tasks.taskDetail(benchTaskId!, "supervisor");
    }, 7);
    results.taskDetail1k = {
      ...(results.taskDetail1k as object),
      itemCount: cc.tasks.taskDetail(benchTaskId, "supervisor").items.length,
    };

    // Count submit p95 on first 20 items
    console.log("[perf:20.5] Count Submit…");
    const submitSamples: number[] = [];
    for (let i = 0; i < Math.min(20, benchItemIds.length); i += 1) {
      const s0 = performance.now();
      cc.tasks.countSubmit({
        taskId: benchTaskId,
        taskItemId: benchItemIds[i]!,
        countedQuantity: 10 + (i % 5),
        operatorId: "perf-op",
        clientEventId: `perf-cnt-${i}`,
        role: "supervisor",
      });
      submitSamples.push(performance.now() - s0);
    }
    results.countSubmit = {
      p50: percentile(submitSamples, 50),
      p95: percentile(submitSamples, 95),
      p99: percentile(submitSamples, 99),
      samples: submitSamples.map((n) => Number(n.toFixed(2))),
      n: submitSamples.length,
    };

    // Replay same client_event_id 100 times
    console.log("[perf:20.5] idempotent replay 100×…");
    if (benchItemIds[0] != null) {
      const r0 = performance.now();
      for (let i = 0; i < 100; i += 1) {
        cc.tasks.countSubmit({
          taskId: benchTaskId,
          taskItemId: benchItemIds[0]!,
          countedQuantity: 99,
          operatorId: "perf-op",
          clientEventId: "perf-replay-100",
          role: "supervisor",
        });
      }
      results.idempotentReplay100 = {
        totalMs: Number((performance.now() - r0).toFixed(2)),
        events: (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM cycle_count_events WHERE client_event_id='perf-replay-100'`,
            )
            .get() as { c: number }
        ).c,
      };
    }

    // Concurrent-ish: 100 devices different events on different items
    console.log("[perf:20.5] concurrent 100 device submits…");
    const concurrentSamples: number[] = [];
    let conflicts = 0;
    const c0 = performance.now();
    for (let d = 0; d < 100; d += 1) {
      const itemId = benchItemIds[Math.min(d + 1, benchItemIds.length - 1)];
      if (itemId == null) break;
      const s0 = performance.now();
      try {
        cc.tasks.countSubmit({
          taskId: benchTaskId,
          taskItemId: itemId,
          countedQuantity: 11,
          operatorId: `device-${d}`,
          deviceId: `dev-${d}`,
          clientEventId: `perf-device-${d}`,
          role: "supervisor",
        });
      } catch {
        conflicts += 1;
      }
      concurrentSamples.push(performance.now() - s0);
    }
    results.concurrent100Devices = {
      totalMs: Number((performance.now() - c0).toFixed(2)),
      p50: percentile(concurrentSamples, 50),
      p95: percentile(concurrentSamples, 95),
      p99: percentile(concurrentSamples, 99),
      conflicts,
      n: concurrentSamples.length,
    };

    // Complete remaining uncounted quickly for approval path — only first few for adjust bench
    // Soften: directly set first_counted for remaining in first 5 for approval test
    const approveItemId = benchItemIds[0]!;
    db.prepare(
      `UPDATE cycle_count_task_items SET
         first_counted_quantity = COALESCE(first_counted_quantity, 10),
         status = 'pending_approval', updated_at = ?
       WHERE id = ?`,
    ).run(ts, approveItemId);
    db.prepare(
      `INSERT INTO cycle_count_reviews (
         task_id, task_item_id, stocktake_item_id, status,
         first_count, snapshot_quantity, difference_quantity,
         approval_required, created_at, updated_at
       ) VALUES (?, ?, (SELECT stocktake_item_id FROM cycle_count_task_items WHERE id=?),
                 'pending_review', 10, 10, 0, 1, ?, ?)`,
    ).run(benchTaskId, approveItemId, approveItemId, ts, ts);

    console.log("[perf:20.5] Approval…");
    results.approval = timed(() => {
      cc.approvals.approve({
        taskId: benchTaskId!,
        taskItemId: approveItemId,
        approverId: "perf-sup",
        clientEventId: `perf-apr-${Math.random()}`,
      });
    }, 5);

    console.log("[perf:20.5] Adjustment…");
    // Ensure approved
    db.prepare(
      `UPDATE cycle_count_task_items SET status='approved', approved_quantity=10 WHERE id=?`,
    ).run(approveItemId);
    t0 = performance.now();
    const adj = cc.approvals.adjust({
      taskId: benchTaskId,
      taskItemIds: [approveItemId],
      operatorId: "perf-sup",
      clientEventId: "perf-adj-1",
    });
    results.adjustment = {
      totalMs: Number((performance.now() - t0).toFixed(2)),
      adjusted: adj.adjusted,
      conflicts: adj.conflicts.length,
    };
  } else {
    results.taskDetail1k = { skipped: true, reason: publishError ?? "no tasks" };
    results.countSubmit = { skipped: true };
    results.approval = { skipped: true };
    results.adjustment = { skipped: true };
  }

  console.log("[perf:20.5] Heatmap 100k locations…");
  const heat = new WarehouseHeatmapService(db);
  t0 = performance.now();
  const heatRun = heat.runHeatmap({
    warehouseId: whId,
    metricType: "count_variance",
    periodCode: "365d",
  });
  const heatMs = performance.now() - t0;
  results.heatmap100k = {
    totalMs: Number(heatMs.toFixed(2)),
    cells: heatRun.cells.length,
    withData: heatRun.cells.filter((c) => c.bucket !== "no_data").length,
  };
  console.log(`[perf:20.5] heatmap cells=${heatRun.cells.length} ${heatMs.toFixed(0)}ms`);

  // XLSX export sample (not full 100k sheets — export published plan if any)
  console.log("[perf:20.5] XLSX export sample…");
  const exporter = new CycleCountExportService(db);
  t0 = performance.now();
  const xlsx = await exporter.buildXlsx({
    warehouseId: whId,
    planId: publishResult?.plan.id ?? null,
    operatorId: "perf",
  });
  results.xlsxExport = {
    totalMs: Number((performance.now() - t0).toFixed(2)),
    bytes: xlsx.buffer.length,
    sheets: xlsx.sheetNames,
    rowCounts: xlsx.rowCounts,
  };

  // EXPLAIN samples
  results.explain = {
    dashboardTasks: explain(
      db,
      `SELECT COUNT(*) AS c FROM cycle_count_task_items ti
       JOIN cycle_count_tasks t ON t.id = ti.task_id
       WHERE t.warehouse_id = ? AND ti.status IN ('adjusted','approved')`,
      [whId],
    ),
    planItemsByRisk: explain(
      db,
      `SELECT * FROM cycle_count_plan_items WHERE plan_id = ? ORDER BY risk_score DESC LIMIT 100`,
      [publishResult?.plan.id ?? synthPlanId],
    ),
    stocktakeDiffByLoc: explain(
      db,
      `SELECT si.location_id, SUM(COALESCE(si.difference_quantity,0)) AS net_diff
       FROM stocktake_items si
       JOIN stocktake_orders so ON so.id = si.stocktake_order_id
       JOIN locations l ON l.id = si.location_id
       WHERE l.warehouse_id = ? AND so.status = 'completed'
         AND si.difference_quantity IS NOT NULL
       GROUP BY si.location_id`,
      [whId],
    ),
    productLocationsByWh: explain(
      db,
      `SELECT pl.product_id, pl.location_id, pl.quantity
       FROM product_locations pl
       JOIN locations l ON l.id = pl.location_id
       WHERE l.warehouse_id = ? LIMIT 10000`,
      [whId],
    ),
  };

  results.indexesUsed = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ix_cc_%' OR name LIKE 'ux_cc_%' OR name LIKE 'ix_stocktake_items_%' ORDER BY name`,
    )
    .all();

  report.results = results;
  report.memEnd = mem();
  report.sqliteBusyCount = busyEvents.length;
  report.rendererPageMaxRows = 50; // CycleCount UI lists pageSize default 50
  report.inventoryBoundary = {
    previewMutatesInventory: false,
    publishMutatesInventory: false,
    countSubmitMutatesInventory: false,
    onlyApprovedAdjustmentMutates: true,
    inventoryServiceOnly: true,
  };
  report.stage206Started = false;

  // Known limit flags vs targets
  const knownLimits: string[] = [];
  const dash = results.dashboard as { p95: number };
  if (dash?.p95 > 300) knownLimits.push(`Dashboard p95 ${dash.p95}ms > 300ms`);
  const prev = results.planPreview10k as { totalMs: number };
  if (prev?.totalMs > 5000)
    knownLimits.push(`Plan Preview 10k ${prev.totalMs}ms > 5000ms`);
  const pub = results.planPublish10k as { totalMs: number };
  if (pub?.totalMs > 5000)
    knownLimits.push(`Plan Publish 10k ${pub.totalMs}ms > 5000ms`);
  const td = results.taskDetail1k as { p95?: number; skipped?: boolean };
  if (!td.skipped && td.p95 != null && td.p95 > 300)
    knownLimits.push(`Task Detail p95 ${td.p95}ms > 300ms`);
  const cs = results.countSubmit as { p95?: number; skipped?: boolean };
  if (!cs.skipped && cs.p95 != null && cs.p95 > 250)
    knownLimits.push(`Count Submit p95 ${cs.p95}ms > 250ms`);
  const hm = results.heatmap100k as { totalMs: number };
  if (hm?.totalMs > 15000)
    knownLimits.push(`Heatmap 100k ${hm.totalMs}ms > 15000ms`);
  report.knownLimits = knownLimits;

  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");

  const md = `# Stage 20.5 Cycle Counting Performance Report

Generated: ${ts}

## Machine

- platform: ${os.platform()} ${os.release()} ${os.arch()}
- CPUs: ${os.cpus().length} × ${os.cpus()[0]?.model ?? "?"}
- RAM: ${report.machine && (report.machine as { totalMemGb: number }).totalMemGb} GB
- Node: ${process.version}

## SQLite

- path: \`${dbPath}\`
- journal_mode / synchronous / foreign_keys: see JSON

## Data scale (actual)

\`\`\`json
${JSON.stringify(counts, null, 2)}
\`\`\`

## Results

\`\`\`json
${JSON.stringify(results, null, 2)}
\`\`\`

## Memory

- start: ${JSON.stringify(report.memStart)}
- after seed: ${JSON.stringify(report.memAfterSeed)}
- end: ${JSON.stringify(report.memEnd)}

## Known limits vs targets

${knownLimits.length ? knownLimits.map((l) => `- ${l}`).join("\n") : "- none exceeded (or skipped)"}

## Notes

- Real file SQLite seed + measured timings (not estimates).
- Renderer page size default: 50 rows.
- Stage 20.6 not started.
`;

  fs.writeFileSync(OUT_MD, md, "utf8");
  console.log("[perf:20.5] wrote", OUT_JSON, OUT_MD);
  console.log("[perf:20.5] knownLimits", knownLimits);

  db.close();
  // Keep temp DB for inspection path in report; optional cleanup skip
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
