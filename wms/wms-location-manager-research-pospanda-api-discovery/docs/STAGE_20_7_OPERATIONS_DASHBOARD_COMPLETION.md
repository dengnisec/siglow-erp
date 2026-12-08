# Stage 20.7 Completion Report - Inventory Alerts & Warehouse Operations Dashboard

## Git

| Field | Value |
|-------|-------|
| Project path | `D:\CursorProjects\wms-location-manager` |
| Branch | `feature/warehouse-operations-dashboard-20.7` |
| Start Commit | `a934423bad3df297d52a554fdaf470b589ccee67` |
| Feature Commit | `2417031641059b2c24715a18a457674b906917d0` |
| Perf / index Commit | `06e2cc369116dfacc060b0c476988be3581a31e9` |
| Report Commit | `97297ef46be1eb8936630aa2c917fc1ada035e52` |
| Final HEAD | `fcd49bb47c22f1a6a1aecb918628a88d76af600e` |
| Workspace | clean |

## Stage Scope Check

PASS - see `docs/STAGE_20_7_SCOPE_CHECK.md`.

## Readiness / Legacy Audit

- `docs/STAGE_20_7_OPERATIONS_DASHBOARD_READINESS.md`
- `docs/STAGE_20_7_LEGACY_ALERTS_DASHBOARD_AUDIT.md`

## Migration

- `041_warehouse_operations_dashboard` - policies, runs, alerts, events, assignments, snoozes, metric snapshots, dashboard configs/widgets, recommendations, checkpoints.
- `042_operations_alert_dedupe_index` - necessary indexes for 100k Alert Run Commit / map / page (no business-rule change).

## Core behavior

| Area | Implementation |
|------|----------------|
| Alert Policy | Versioned per warehouse; savePolicy deactivates prior version |
| Alert Run | Preview does not publish alerts; Commit transactional dedupe/update/auto-resolve |
| Dedup | warehouse/rule/entity_type/entity_id/scope; keep first_seen; bump last_seen/occurrence |
| Severity | critical/error/warning/info - distinct from Audit Anomaly |
| Status | open, acknowledged, in_progress, snoozed, resolved, closed, reopened, obsolete + events |
| Recommendations | Navigation strings only; never auto-execute replenish/count/transfer |
| KPI / Trends | Reuse formal tables; Trends show No Data without snapshots; amounts Unknown |
| Map | mapAlerts by severity with location_id when resolvable |
| Export | Main ExcelJS real XLSX + CSV; formula-injection guard; alerts export up to 150k rows |
| Permissions | Main assertOperationsPermission; operator cannot policy-manage/commit |
| IPC | wms:operations:*; ignores renderer-trusted severity/metric/KPI |
| UI | Warehouse Ops Center / Centro operativo del magazzino |
| i18n | zh-CN + it-IT |

## Full-scale performance

Executed: **YES** ??see `docs/stage-20.7-operations-perf.md` / `.json` (mode FULL, seed `OPS-20.7-PERF-SEED-v1`).

| Metric | Measured |
|--------|----------|
| Dashboard p95 | 3707 ms (target 500 ??exceeded, recorded) |
| Alert Page p95 | 0.52 ms |
| Alert Detail p95 | 0.49 ms |
| Preview 100003 entities | 6790 ms |
| Commit 100003 alerts | 17035 ms (target 15s ??exceeded, recorded) |
| Map Alerts 100016 | 395 ms |
| XLSX 150000 rows | 8413 ms |
| Input hash ?100 | 1 distinct hash; 0 creates; open count stable |
| Correctness | PASS |

## Gates

| Check | Result |
|-------|--------|
| Tests | 96 files / 927 tests |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS |
| build | PASS |

## Boundaries

| Question | Answer |
|----------|--------|
| Mutate on_hand | No (ops path; perf correctness harness only mutated one location for auto-resolve/reopen assert) |
| Mutate revision | No |
| New Inventory Transaction | No (ops path) |
| Mutate Reservation/Allocation/Picking/Shipment | No |
| Auto execute replenishment | No |
| Auto cycle-count adjust | No |
| ERP / Carrier / Packing | No |
| Stage 21.0 started | No |
| Alert business rules expanded | No (capacity limits / commit batching / indexes / export row cap only) |

## Known limits

1. ?????????DOS ????????KPI ??null / estimated
2. Picking congestion ??estimated
3. ???? unit cost ?????? Unknown
4. Recommendation ??????????????5. Location role ????Stage 20.6 ??????6. Dashboard p95 and Commit 100k exceeded aspirational targets on this machine (recorded, not forged)

