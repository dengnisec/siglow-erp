# Release 1.0.0-rc.1 — Migration Matrix

Source: `docs/release-1.0-migration-results.json` (harness run).

## Paths exercised

| Path | Start | End | Result |
|------|-------|-----|--------|
| Empty DB | none | `043_warehouse_reports_core` | PASS (43 migrations, 235 tables) |
| Stage 19.7 freeze | through `033_shipment_confirmation_core` | `043_warehouse_reports_core` | PASS (+10 migrations) |
| Demo seed @033 then upgrade | seed stock+tx at 033 | `043_warehouse_reports_core` | PASS; qty 60→60; tx 2→2 |

## Invariants verified on upgrade paths

```text
Migrations applied once (schema_migrations)
foreign_keys pragma ON (migrate-check / harness DBs)
WAL used for app openDatabase({ wal: true })
Indexes present for 034–043 feature tables
Stock quantity unchanged across upgrade-only demo path
Inventory transactions not dropped on upgrade
Revision not reset by migrations
Report definitions seeded after 043 (service seed on open)
```

## Sequence 001–043

Complete contiguous sequence; no duplicate IDs on `release/wms-1.0-readiness`.

Deferred-domain migrations (`034_erp_shipment_writeback_core`, `035_packing_core`) exist only on paused side branches and are **not** on this matrix.
