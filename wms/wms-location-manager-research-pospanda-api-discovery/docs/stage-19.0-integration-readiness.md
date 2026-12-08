# Stage 19.0 Integration Readiness Report

**Branch:** `feature/erp-integration-19.0`  
**Base HEAD:** `417eabba41b529e3c2875f7f7f805bdb9ad969f8`  
**Date:** 2026-07-26

## Verdict

Ready to build Folder CSV execution on top of Stage 18.2 integration tables. **Do not recreate** jobs / links / events / writebacks. Migration **025 is production-safe** (schema-only). Staging outbound is a **new** model distinct from formal `outbound_orders`.

| # | Check | Finding | Action |
|---|--------|---------|--------|
| 1 | Integration tables (024) | `integration_sources`, `jobs`, `external_entity_links`, `events`, `writebacks`, sequences | Reuse |
| 2 | Migration 024 role | Advanced audit + integration schema + keyset indexes | Keep unchanged |
| 3 | Migration 025 role | Creates `integration_fixture_orders` only — **no INSERT of mock ERP/orders** | Keep; mark production-safe |
| 4 | Outbound model | `outbound_orders` / items exist (Stage formal outbound) | **Do not** promote into them in 19.0 |
| 5 | Sales order model | None | Add `staging_outbound_orders` + lines |
| 6 | Product master | `reference`, `barcode`, `is_active`, `archived_*` | Exact match only; reject archived |
| 7 | Customer model | None | Snapshot columns on staging order |
| 8 | Warehouse model | `warehouses` + codes | Exact code match + source default |
| 9 | Inventory service | `InventoryService` is sole stock writer | **Never call decrease in 19.0** |
| 10 | File import | Product / inventory import via dialog + Main | Pattern for CSV; new folder watcher |
| 11 | CSV parsing | Custom `parseCsv.ts` (line-based, loads full string) | Add streaming/`csv-parse` for large files; reuse quote rules |
| 12 | Main/Renderer/IPC | Established whitelist channels | New integration sync IPC only |
| 13 | Folder Adapter | None | Implement `FolderCsvSalesOrderAdapter` |
| 14 | Import Job Service | `IntegrationService` jobs exist | Extend; add file ingest orchestration |
| 15 | Duplicate models | Mock fixture sync is test-only | Keep; production path uses staging |
| 16 | Transactions | `db.transaction()` (better-sqlite3) | Per-order transactions |
| 17 | Logging / errors | Integration events + ValidationError | Standard error codes |
| 18 | Test fixtures | Memory DB + migrate | Extend; no production seeds |
| 19 | i18n | zh-CN / it-IT catalogs | Add ERP sync keys |
| 20 | Permissions | Light / role immature | Read + limited review IPC |

## Migration 025 production safety

```text
Migration 025: PRODUCTION SAFE
- Creates empty table integration_fixture_orders
- No seed/INSERT of ERP/test/perf data
- No remediation required beyond documenting intent
```

## Non-goals confirmed

- No InventoryService.decrease
- No formal outbound promotion
- No picking tasks / allocation / path planning
