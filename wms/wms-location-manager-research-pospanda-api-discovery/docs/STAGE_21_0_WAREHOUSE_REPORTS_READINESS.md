# Stage 21.0 Warehouse Reports Readiness Report

## Baseline

| Field | Value |
|-------|-------|
| Branch | `feature/warehouse-reports-21.0` |
| Start Commit | `701c9ffd4a21f9e7fc35838863c94f5ec68321ca` |
| Scope Commit | `e561ed3009a9c7d9b0536035999ac2b7fb35ec51` |

## Readiness matrix (35 checks)

| # | Area | Status | Notes |
|---|------|--------|-------|
| 1 | Inventory Relation | READY | `product_locations` |
| 2 | Inventory Transaction | READY | Audit columns + keyset indexes (023/024) |
| 3 | Inventory Audit | READY | `InventoryAuditService` streaming CSV + keyset |
| 4 | Aging Layer | READY | Stage 20.0 formal layers |
| 5 | ABC / XYZ Result | READY | Stage 20.1 classification results |
| 6 | Turnover Snapshot | READY | `turnover_snapshots` / ABC metrics |
| 7 | Putaway Task / Event | READY | Stage 20.2 |
| 8 | Picking Task / Event | READY | Stage 19.x / 20.3 |
| 9 | Wave Picking | READY | Wave tables |
| 10 | Short Pick | READY | Picking exceptions / short_quantity |
| 11 | Reallocation | READY | Stage 19.x reallocation |
| 12 | Cycle Count | READY | Stage 20.5 + export |
| 13 | Replenishment | READY | Stage 20.6 |
| 14 | Warehouse Map / Heatmap | READY | Stage 20.4 + CSV |
| 15 | Operations Alerts | READY | Stage 20.7 |
| 16 | Metric Snapshots | READY | `operations_metric_snapshots` |
| 17 | Existing CSV | READY | `escapeCsvField` + BOM patterns |
| 18 | Existing XLSX | READY | ExcelJS + `escapeExcelText` |
| 19 | Existing PDF engine | READY | Chromium `printToPDF` via `labelPrintIo` |
| 20 | Existing printing | READY | Controlled Electron print dialog |
| 21 | Label PDF renderer | REUSE IO ONLY | Not label layout for tabular reports |
| 22 | Pagination | READY | Offset where small; keyset for ledgers |
| 23 | Keyset Pagination | READY | Inventory audit / ops alerts patterns |
| 24 | Saved filters | GAP → NEW | Persist in `043` |
| 25 | Date range | READY | `abcTime.toZonedDateKey` / Europe/Rome |
| 26 | Warehouse permissions | READY | Clone ops/abc Main assert pattern |
| 27 | Product category / brand | LIMITED | Columns absent → Unknown / filter N/A |
| 28 | Supplier fields | LIMITED | Absent → Unknown |
| 29 | Cost fields | LIMITED | Aging/ABC `unit_cost` only; permission-gated |
| 30 | Data quality flags | READY | Ops/ABC/aging conventions |
| 31 | Report-like pages | READY | Ops/ABC/Aging/Cycle/Audit — hub NEW |
| 32 | Dashboard exports | READY | Ops / Cycle / ABC |
| 33 | Temp file handling | READY | Atomic rename patterns |
| 34 | Electron print security | READY | Main-only printToPDF |
| 35 | Formula injection | READY | Reuse escape helpers |
| 36 | Performance indexes | READY | Extend as EXPLAIN requires |

## Principle

Reports are **read-only** consumers of formal modules. No second business engines. Suggestions are navigation links only.

## Verdict

**READY to implement** under accepted Scope Check.
