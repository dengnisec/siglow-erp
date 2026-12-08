# Stage 21.0 Completion Report - Warehouse Reports & Management Analytics

## Git

| Field | Value |
|-------|-------|
| Project path | `D:\CursorProjects\wms-location-manager` |
| Branch | `feature/warehouse-reports-21.0` |
| Start Commit | `701c9ffd4a21f9e7fc35838863c94f5ec68321ca` |
| Scope Commit | `e561ed3009a9c7d9b0536035999ac2b7fb35ec51` |
| Feature Commit | `c80634bc66c78ceea7ca4f79a7b4c3cdd93c2130` |
| Final HEAD | `ace263283f456fe31f457ca25216d3db3feafa8f` |
| Workspace | clean |

## Stage Scope Check

**PASS** (accepted) - `docs/STAGE_21_0_SCOPE_CHECK.md`

Mandatory scope held:

```text
只做 WMS 仓库报表与管理分析
复用现有正式模块和指标快照
不重建库存、库龄、ABC、拣货、盘点、补货业务计算
不修改正式库存
不自动执行任何业务动作
无 ERP / Carrier / Packing 扩展 / 财务会计 / 采购 / 销售
不开始 Stage 21.1
```

## Warehouse Reports Readiness Report

`docs/STAGE_21_0_WAREHOUSE_REPORTS_READINESS.md` - **READY** (36 checks).

## Legacy Reports Audit

`docs/STAGE_21_0_LEGACY_REPORTS_AUDIT.md` - reuse CSV/XLSX/PDF IO; no duplicate engines.

## Migration

`043_warehouse_reports_core`:

- `report_definitions` / `report_definition_versions` (whitelist + versioned)
- `report_saved_filters`
- `report_runs` / `report_run_checkpoints` / `report_run_sequences`
- `report_snapshots` / `report_snapshot_sequences`
- `report_exports` / `report_export_files` / `report_export_sequences`
- `report_events` / `report_exceptions`
- `report_dashboard_layouts` / `report_user_preferences`
- Index `ix_inv_tx_wh_created_id` for ledger keyset

## Report Registry

- Codes: **55** (`ALL_REPORT_CODES`)
- Seeded into `report_definitions` on service construct
- Categories: inventory, aging, abc, space, inbound/putaway, picking, cycle, replenishment, operations

## Report Definition / Version

- Whitelisted dimensions / measures / filters / columns / sort
- `dataset_version` default `"1"`; versions table for history
- Unknown columns / SQL-like saved queries rejected

## Unified ReportQuery

Main-parsed `ReportQuery`: warehouseIds, date presets/ranges, product/location filters, cursor, pageSize, includeCost / includeBlindCountSnapshot flags.

Renderer-stripped: `sql`, `filePath`, `dataQuality`, `rowCount`, `datasetVersion`, `permissionResult`.

## Report Types

Inventory balance/by-wh/location/product/batch/available; ledger; adjustments; daily/monthly; aging family; ABC/XYZ/turnover/DOS; space/heatmap; inbound/putaway; picking/wave/short/realloc; cycle count family; replenishment; ops KPI/alerts; warehouse daily/monthly summary.

## Data Source Mapping

| Report family | Source |
|---------------|--------|
| Inventory | `product_locations` + reservations |
| Ledger | `inventory_transactions` (keyset) |
| Daily reconcile | transaction deltas by period |
| Aging | `inventory_aging_layers` |
| ABC / turnover | `abc_classification_results` + `abc_product_metrics` |
| Space / heatmap | locations + `warehouse_heatmap_*` |
| Putaway / pick / count / replen | formal task/event/metric tables |
| Ops | `OperationsMetricsService` + alerts |

## Data Quality

`ok` / `partial` / `estimated` / `unavailable` / `unknown` surfaced on datasets; category/brand/supplier marked Unknown; amount metrics Unknown when absent.

## Inventory Daily Reconciliation

`INVENTORY_DAILY`: opening + inbound + transfer_in - transfer_out - outbound + adjustments = closing; `reconciliation_difference` asserted 0 in tests.

## Inventory Monthly

`INVENTORY_MONTHLY` - period rollup / estimated MoM notes when snapshots absent.

## Inventory Ledger Keyset

`INVENTORY_TRANSACTION_LEDGER` - `(created_at, id)` keyset; EXPLAIN uses covering index `ix_inv_tx_wh_created_id`.

## Aging Reports

Reuse aging layers / buckets / slow-moving / dead / expiry - no rebuild engine.

## ABC / XYZ / Turnover Reports

Reuse classification results + product metrics columns (`abc_xyz`, `inventory_turnover`, DIO, DOS).

## Space / Location Reports

Occupancy, capacity, unmapped, over-capacity, heatmap cells (`metric_value`).

## Putaway Reports

Putaway performance / override / failure / receiving-to-putaway time from formal putaway tables.

## Picking Reports

Performance, task detail, wave, short pick, reallocation, route distance, full-case rate.

## Cycle Count Reports

Plan/result/variance/accuracy/recount/adjustment-from-count; Blind Count snapshot redacted for operator.

## Replenishment Reports

Tasks, performance, pick-face stockout, wave blocked by replenishment.

## Operations Summary Reports

Ops KPI, alerts (keyset-capable), alert resolution, warehouse daily/monthly summary.

## Preview

`ReportRunService.preview` - capped rows; does **not** write export files.

## Saved Reports

Private / warehouse_shared saved filters with whitelist validation.

## Report Run

Create (clientEventId idempotent) -> executeChunk -> status/events.

## Checkpoint

`report_run_checkpoints` for long runs.

## Cancel / Resume

Cancel sets `cancelled`; resume continues from checkpoint when applicable.

## CSV

UTF-8 BOM (`EF BB BF`) + `escapeCsvField` formula injection guard. Max 1,000,000 rows.

## Real XLSX

ExcelJS OOXML (`PK` signature) + `escapeExcelText`. Max 500,000 rows.

## PDF

HTML prepared in Main; Chromium `printToPDF` / Electron print via `labelPrintIo` (`exportHtmlToPdfFile` / `printHtmlDocument`). Max 5,000 rows.

## Print

Controlled Electron print dialog (Main-only).

## File Safety

Safe filename sanitize; temp `.partial` write + atomic `renameSync`; cancel cleans temp on failure.

## Permissions

Main `assertReportPermission`: view / export / save / supervise / cost / blind-count; operator cannot export cost or blind snapshots.

## IPC

`wms:reports:*` - definitions, preview, runs, saved, export csv/xlsx/pdf, print, events. No trusted metrics/SQL/paths from Renderer.

## i18n zh-CN / it-IT

`zh-CN` + `it-IT` nav + report catalog keys.

## Concurrency

Report metadata writes only; stock tables untouched. WAL + busy timeout in perf harness.

## Real Performance Results

Executed: **YES** - `REPORTS_PERF_FULL=1` -> `docs/stage-21.0-reports-perf.{md,json}`
Seed: `RPT-21.0-PERF-SEED-v1`

| Metric | Measured | Target | Result |
|--------|----------|--------|--------|
| Balance Preview p95 | 1375.05 ms | 500 ms | **exceeded** (recorded) |
| Ledger deep keyset p95 | 47.7 ms | 300 ms | met |
| Daily summary | 3546.79 ms | 5000 ms | met |
| Monthly summary | 3556.87 ms | 15000 ms | met |
| CSV 100k | 2005.77 ms | 10000 ms | met |
| XLSX 100k | 5187.77 ms | 30000 ms | met (OOXML=true) |
| PDF HTML prep | 510.62 ms | 10000 ms | met (printToPDF dialog skipped in script) |
| Scale | 100k products/locations, 1M relations/tx/alerts, **2M aging** | - | hit |

## EXPLAIN / Indexes

Ledger: `SEARCH inventory_transactions USING COVERING INDEX ix_inv_tx_wh_created_id (warehouse_id=?)`.

## Tests / Gates

| Check | Result |
|-------|--------|
| Test files | 97 |
| Test cases | 935 |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS |
| build | PASS |

## Known Limits

1. Inventory balance Preview p95 exceeds 500 ms aspirational target on FULL scale (ORDER BY + join over 1M relations) - recorded honestly.
2. Product category / brand / supplier columns absent -> Unknown / filter N/A.
3. Cost / inventory value only where aging/ABC `unit_cost` exists; permission-gated.
4. Monthly MoM trends estimated without historical report snapshots.
5. Inbound summary warehouse scope approximate when inbound tables lack warehouse_id.
6. Large exports materialize in Main memory (never shipped as full rowsets to Renderer); file dialog returns metadata only.
7. PDF path in perf script measures HTML preparation; live printToPDF uses Electron IO.

## Read-only Boundary Confirmation

| Boundary | Confirmed |
|----------|-----------|
| on_hand | not mutated |
| revision | not mutated |
| Inventory Transaction | not written by reports path |
| Reservation / Allocation | not mutated |
| Picking / Shipment / Putaway | not mutated |
| Cycle Count / Replenishment | not mutated |
| Operations Alert status | not mutated |
| Auto business actions | none |
| Second aging/ABC/pick/count/replen engines | none |

## Stage 21.1 started?

**No - Stage 21.1 was not started.**
