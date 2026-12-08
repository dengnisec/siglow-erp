# Stage 20.5 Completion Report — Cycle Counting & Intelligent Count Planning

**Date:** 2026-08-01  
**Status:** Fix round for acceptance blockers (XLSX + full regression + real perf)

## Stage Scope Check

| Question | Answer |
|---|---|
| 属于 WMS 核心盘点 | Yes |
| 复用 Stage 16 精细盘点 | Yes — stocktake_orders / stocktake_items |
| 复用 Stage 16.2 粗盘 | Yes — StocktakeQuickService |
| 复用 Stage 20.0 Aging | Yes |
| 复用 Stage 20.1 ABC / XYZ | Yes |
| 复用 Stage 20.4 Warehouse Map / Heatmap | Yes — count_variance real data |
| 库存差异修正只走 InventoryService | Yes |
| 无 ERP / Carrier / Packing / 财务 / 采购 / 销售 | Yes |
| 不开始 Stage 20.6 | Yes |

## Identity

| Field | Value |
|---|---|
| 项目路径 | D:\\CursorProjects\\wms-location-manager |
| 分支 | feature/cycle-counting-20.5 |
| 起始 Commit | 6cd46738c554da7328e8ca04ff03fafbbe7de0f0 |
| 功能 Commit | ec3e97711e14fdd78878aa941bda94eabd968df9 |
| 修复前 HEAD | 2c2447288f3ad49acd66e11d107afd0a176bf268 (user baseline tip included 7bbc188931d2bc5bba7b47df009eec41d3d831c3) |
| 修复 Commit | 7d8472fb6dac08850a07d11485bdae6139049dfc |
| 最终 HEAD | d48b836dbe5e22fa91de2da84804db7308799f6a |
| Migration | 039_cycle_counting_core |
| 工作区 | clean |

## Fix round summary

### 1. Real XLSX export (方案 A)

- Implementation: `CycleCountExportService` + `exceljs` OOXML `.xlsx`
- Worksheets: meta, plans, tasks, first_count, recount, variance, approvals, adjustments, accuracy, exceptions
- Meta annotates warehouse / plan / period / generated_at / operator / data_quality / locale
- Numeric cells stored as numbers; formula injection escaped via leading apostrophe for `= + - @`
- Main writes file; IPC `wms:cycle-count:export` uses Save dialog; cancel → `{ cancelled: true }` (not an error)
- Extension / MIME match content (`.xlsx` + spreadsheetml)
- Tests: `tests/cycleCountXlsxExport.test.ts`

### 2. Full regression

| Gate | Result |
|---|---|
| npm test | 94 files / 900 tests / 0 failed / 0 skipped |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS |
| build | PASS |

Regression coverage confirmed via suite including stocktake, revision/ABA, quick count, aging, ABC, warehouse map ops, inventory, audit, ipcChannels, i18n locales.

### 3. Real performance (file SQLite)

See `docs/stage-20.5-cycle-counting-perf.json` / `.md`.

| Item | Value |
|---|---|
| Machine | Intel(R) Core(TM) i5-14600KF, 20 CPUs, 31.84 GB RAM, win32 10.0.26200 |
| Node | v22.22.0 |
| SQLite | journal=wal, sync=1, FK=1, busy_timeout=5000ms |
| Scale | products=100000, locations=100000, relations=1000000, histItems=100000, activeTasks=10000 |
| Dashboard p50/p95/p99 | 6.63 / 8.06 / 8.06 ms |
| Preview 10k | 815.65 ms (candidates=10000) |
| Publish 10k | 1265.15 ms (items=10000, tasks=26) |
| Task Detail | p95=14.97 ms (items=1000) |
| Count Submit p95 | 4.55 ms |
| Approval p95 | 0.78 ms |
| Adjustment | 3.09 ms (adjusted=1) |
| Heatmap 100k | 11788.59 ms (cells=100000) |
| Idempotent 100× | 335.2 ms (events=1) |
| Concurrent 100 devices | total=446.5 ms, p95=5.91 ms, conflicts=0 |
| heapUsed / rss (end) | 78.13 MB / 574.27 MB |
| SQLITE_BUSY | 0 |
| Renderer page max rows | 50 |

## Inventory boundary (reconfirmed)

| Check | Result |
|---|---|
| Preview modifies inventory | No |
| Plan Publish modifies inventory | No |
| Count Submit modifies inventory | No |
| Review modifies inventory | No |
| Only Approved Adjustment modifies inventory | Yes |
| InventoryService.adjustInventoryToQuantity only | Yes |
| ABA quantity + revision | Yes |
| Reservation / shipped_quantity / Allocation / Picking / Shipment | Unchanged |
| ERP / Carrier / Packing | No |
| Stage 20.6 started | No |

## Known limitations

- Performance targets met on this machine for measured scenarios.
- Soft/Hard freeze strategies remain schema-ready; runtime default CONFLICT_ON_CHANGE
- Product value in risk score only when aging layers have unit_cost
- Task Detail benchmark pads synthetic items when published task has fewer than 1000 cycle_count_task_items

## Docs

- docs/STAGE_20_5_CYCLE_COUNTING_READINESS.md
- docs/STAGE_20_5_LEGACY_CYCLE_COUNT_AUDIT.md
- docs/stage-20.5-cycle-counting-perf.json
- docs/stage-20.5-cycle-counting-perf.md
- This report
