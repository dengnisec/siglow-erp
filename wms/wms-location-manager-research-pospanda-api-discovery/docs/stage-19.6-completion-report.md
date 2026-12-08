# Stage 19.6 Completion Report — Dynamic Reallocation & Exception Recovery

## Identity

| # | Item | Value |
|---|------|-------|
| 1 | Project path | `D:\CursorProjects\wms-location-manager` |
| 2 | Branch | `feature/dynamic-reallocation-19.6` |
| 3 | Start commit | `5efadd4d72ce1395ac23409d64aca9166fb2bdb1` |
| 4 | Feature commit | `8c03b924a3434bbbfbd552172a56616fec5cc79e` |
| 5 | Final HEAD | `8c03b924a3434bbbfbd552172a56616fec5cc79e` |
| 6 | Workspace | clean after hash record commit |

## Audits

| # | Item | Result |
|---|------|--------|
| 7 | Readiness | `docs/stage-19.6-dynamic-reallocation-readiness.md` |
| 8 | Legacy audit | `docs/stage-19.6-legacy-reallocation-audit.md` — order-level `reallocate` kept; not mid-pick path |

## Schema

| # | Item | Result |
|---|------|--------|
| 9 | Migration | `032_dynamic_reallocation_core` |
| 10–16 | Models | requests / runs / candidates / decisions / links / events / execution_patch_sets+items |
| 17 | Numbering | `REALLOC-YYYYMMDD-######` |
| 18 | Triggers | short_pick (+ location_empty / damaged / batch_mismatch / manual / wave_shortage / …) |

## Core rules

| # | Item | Result |
|---|------|--------|
| 19 | Recovery qty | Main aggregates from item short−recovered (−existing replacements) |
| 20 | Reservation | Partial via `active_quantity`; historical `quantity` unchanged |
| 21 | Allocation immutable | New replacement rows; `lifecycle_status` on original |
| 22–24 | Candidates / strategies / batch | Reuses AvailabilityService + rankAndAllocate; SAME_BATCH_FIRST default; cross-batch gated |
| 25–27 | Preview / Decision / Commit | Preview writes run/candidates only; apply IMMEDIATE txn |
| 28 | Concurrency | Re-check available per selection; active reserved ≤ on_hand |
| 29–31 | Task / Wave / Route patch | Append recovery stops/items + route stop; completed stops unchanged |
| 32 | Short recovery | `recovered_quantity` additive; short history kept |
| 33 | Permanent shortage | Supervisor + reason; ordered qty unchanged |

## UI / IPC / Security

| # | Item | Result |
|---|------|--------|
| 35–36 | UI | `DynamicReallocationPage` — 动态重新分配 / Riallocazione dinamica; PDA hint only |
| 37 | IPC | `wms:reallocation:*` |
| 38–39 | Permissions / Electron | Main `assertReallocationPermission`; legacy bypass guard |
| 40 | i18n | zh-CN + it-IT |

## Gates

| # | Item | Result |
|---|------|--------|
| 41–44 | Perf | `docs/stage-19.6-reallocation-perf.json` — preview p95 ~1ms; commit ~2ms; detail ~0.3ms; heap ~11MB; rss ~90MB |
| 45 | Concurrency tests | dual apply cannot oversell relation |
| 46 | Tests | **782** passed / **85** files |
| 47–50 | typecheck / lint / migrate:check / build | PASS |
| 51 | Manual | checklist in stage brief — critical paths covered by automated tests |

## Inventory boundaries

| # | Question | Answer |
|---|----------|--------|
| 54 | Modified on_hand? | **No** |
| 55 | Modified inventory revision? | **No** |
| 56 | Generated inventory transaction? | **No** |
| 57 | Increased shipped_quantity? | **No** |
| 58 | Completed Shipment? | **No** |
| 59 | Next stage (Shipment) started? | **No** |

## Known limitations

- `NEAREST_ROUTE` degrades to COMPOSITE with explanation (no distance graph in apply path).
- PROPORTIONAL short / multi-device cooperative waves not in scope.
- Order-level `AllocationService.prePickingReallocate` (alias `reallocate`) is **pre-picking only**; in-execution recovery is blocked with `legacy_reallocation_bypass_attempt` + audit anomaly.

## Services

- `DynamicReallocationService`
- `ReallocationDecisionService` (+ `ExecutionPatchService`)
- `legacyReallocationGuard` / `reallocationPermissions`
