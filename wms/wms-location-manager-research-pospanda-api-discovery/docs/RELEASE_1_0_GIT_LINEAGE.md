# Release Git Lineage Report — WMS 1.0 RC

## Baseline

| Field | Value |
|-------|-------|
| Project path | `D:\CursorProjects\wms-location-manager` |
| Release branch | `release/wms-1.0-readiness` |
| Start / Stage 21.0 final HEAD | `2f423cec078600e0700b92910e2e2ddb879fc87e` |
| Stage 19.7 formal baseline | `cb4f206a95aa5064d8f699958007092df2a34e24` |
| Workspace at branch create | clean |

## Ancestor checks

| Commit | Role | Ancestor of release tip? |
|--------|------|--------------------------|
| `cb4f206…` | Stage 19.7 | YES |
| `4c5791f…` | Stage 20.0 feature | YES |
| `64b8bf8…` | Stage 20.1 feature | YES |
| `e422864…` | Stage 20.2 feature | YES |
| `5f174fb…` | Stage 20.3 feature | YES |
| `e6a0086…` | Stage 20.4 feature | YES |
| `ec3e977…` | Stage 20.5 feature | YES |
| `10a300d…` | Stage 20.6 feature | YES |
| `2417031…` | Stage 20.7 feature | YES |
| `701c9ff…` | Stage 21.0 start | YES |
| `c80634b…` | Stage 21.0 feature | YES |
| `2f423ce…` | Stage 21.0 final | YES (branch tip at create) |

## Migrations 034–043

| Id | File | Stage |
|----|------|-------|
| 034 | `034_inventory_aging_core.ts` | 20.0 |
| 035 | `035_abc_turnover_core.ts` | 20.1 |
| 036 | `036_smart_putaway_core.ts` | 20.2 |
| 037 | `037_smart_picking_optimization.ts` | 20.3 |
| 038 | `038_warehouse_map_heatmaps.ts` | 20.4 |
| 039 | `039_cycle_counting_core.ts` | 20.5 |
| 040 | `040_replenishment_core.ts` | 20.6 |
| 041 | `041_warehouse_operations_dashboard.ts` | 20.7 |
| 042 | `042_operations_alert_dedupe_index.ts` | 20.7 |
| 043 | `043_warehouse_reports_core.ts` | 21.0 |

- Order complete in `migrate.ts`
- No duplicate migration numbers on this branch
- Historical migrations not rewritten

## Deferred domains (not merged)

| Domain | Verdict | Notes |
|--------|---------|-------|
| ERP Shipment Writeback (19.8) | ABSENT from ancestry | Side branch `feature/erp-shipment-writeback-19.8` only |
| Packing expansion (19.9) | ABSENT from ancestry | Side branch `feature/packing-handover-19.9` only |
| Carrier (19.10) | ABSENT | No branch / commits |

Allowed prior leftovers (not 19.8/19.9/19.10 features):

- `026_erp_folder_csv_staging_outbound` — Stage 19.0 folder CSV staging
- Mock `integration_writebacks` — Stage 18.x audit integration outbox
- Routing stop type `'packing'` label only

## Git hygiene

| Check | Result |
|-------|--------|
| Uncommitted files at branch create | none |
| Roadmap tracked | `docs/SIGLOW_WMS_ROADMAP.md`, `.cursor/rules/siglow-wms-roadmap.mdc` |
| `.env` / credentials in tree | none found |
| Large blobs (>5MB) in tip tree | none found |
| Sample CSVs in repo | `samples/*-import-demo.csv` (demo samples only) |
| Wrong merge of paused branches | not detected |

## Release branch start

```text
git checkout -b release/wms-1.0-readiness 2f423cec078600e0700b92910e2e2ddb879fc87e
```

Confirmed correct.
