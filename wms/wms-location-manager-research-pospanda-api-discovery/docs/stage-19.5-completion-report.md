# Stage 19.5 Completion Report — Wave Picking & Multi-Order Execution

## Identity

| # | Item | Value |
|---|------|-------|
| 1 | Project path | `D:\CursorProjects\wms-location-manager` |
| 2 | Branch | `feature/wave-picking-19.5` |
| 3 | Start commit | `c5546ac2eaccaa1f23896e68df6be7b360350994` |
| 4 | Feature commit | `9c9eff590fa2956cbeb2e00d027e8a6574bc9b9c` |
| 5 | Final HEAD | `9c9eff590fa2956cbeb2e00d027e8a6574bc9b9c` |
| 6 | Workspace | clean after hash record commit |

## Audits

| # | Item | Result |
|---|------|--------|
| 7 | Wave Picking Readiness Report | `docs/stage-19.5-wave-picking-readiness.md` |
| 8 | Legacy Batch Picking Audit | `docs/stage-19.5-legacy-batch-picking-audit.md` — no legacy batch engine |

## Schema / Models

| # | Item | Result |
|---|------|--------|
| 9 | Migration | `031_wave_picking_core` |
| 10 | Wave model | `picking_waves` |
| 11 | Wave order relation | `picking_wave_orders` (unique active membership) |
| 12 | Wave stops | `picking_wave_stops` (location-merged) |
| 13 | Wave task items | `picking_wave_task_items` (order/allocation/reservation/batch) |
| 14 | Wave containers | `picking_wave_containers` |
| 15 | Picked pool | `picking_wave_picked_pools` (`sorted_total <= picked_total`) |
| 16 | Sortation events | `picking_sortation_events` |
| 17 | Numbering | `WAVE-YYYYMMDD-######` via `picking_wave_sequences` |
| 18 | Wave types | `batch`, `cluster`, `manual` (zone reserved, not enabled) |

## Planning / Compatibility

| # | Item | Result |
|---|------|--------|
| 19 | Admission | same WH, allocated, ready route, active reservation, no active single task, no other active wave |
| 20 | Compatibility | `WaveCompatibilityService` — hard vs soft; no fabricated carrier/temp/hazard |
| 21 | Preview | read-only; stop merge + score explanation + warnings |
| 22 | Commit | transactional re-validate; creates wave/orders/stops/items/(cluster containers) |
| 23 | Idempotency | same order set returns existing wave; unique index blocks concurrent double-occupy |
| 24 | Candidate strategies | MANUAL / SAME_ROUTE / SAME_ZONE / SAME_PRODUCT / EARLIEST_SHIP_DATE / PRIORITY |
| 25 | Score | location/product/zone overlap, ship date, priority, penalties |
| 26 | Route merge | same warehouse + same location → one wave stop |
| 27 | Order detail preserved | per-item allocation / reservation / route stop / batch / qty |

## Execution

| # | Item | Result |
|---|------|--------|
| 28 | Batch mode | pick → pool; order `picked_quantity` only after sortation |
| 29 | Cluster mode | per-order tote; pick into container increases that order only |
| 30 | Container rules | one active container ↔ one order; not inventory location |
| 31 | Sortation | scan pool product → container/item → qty; oversort rejected |
| 32 | Quantity invariants | item `picked+short <= required`; pool `sorted <= picked` |
| 33 | Client event idempotency | `(device_id, client_event_id)` on wave scan + sortation |
| 34 | Concurrency | one assigned device per wave by default |
| 35 | Short assignment | default MANUAL; PRIORITY_FIRST / EARLIEST_SHIP_FIRST available; no silent split |
| 36 | Stale rules | route/allocation/reservation/hold/cancel → stale; partial progress → conflict |
| 37 | Cancel | unstarted → cancelled + release membership; started with progress → conflict |
| 38 | Order status | wave start → `picking`; complete → `picked` / `partially_picked` only |
| 39 | Completion | stops + items + pool sortation; `completed` / `completed_with_shortage` |

## UI / IPC / Security

| # | Item | Result |
|---|------|--------|
| 40 | Desktop UI | `WavePickingPage` — 波次拣货 / Prelievo a ondate |
| 41 | PDA UI | `PdaWavePickingPage` — batch vs cluster hints |
| 42 | IPC | `wms:wave:*` channels (candidates…events-page) |
| 43 | Permissions | `assertWavePermission` — operator cannot create/cancel/supervise short |
| 44 | Electron security | Main validates; Renderer cannot trust totals/ownership |
| 45 | i18n | zh-CN + it-IT |

## Performance / Gates

| # | Item | Result |
|---|------|--------|
| 46–49 | Perf | `docs/stage-19.5-wave-picking-perf.json` — candidates p95 ~11ms; preview 100 ~24ms; commit 100 ~828ms; detail p95 ~0.5ms; scan p95 ~18ms; heap ~14MB; rss ~137MB |
| 50 | Tests | **774** passed / **84** files (+11 wave) |
| 51 | typecheck | PASS |
| 52 | lint | PASS |
| 53 | migrate:check | PASS (includes `031_wave_picking_core`) |
| 54 | build | PASS |
| 55 | Manual acceptance | checklist in stage brief §三十九 — automated coverage for critical paths |

## Inventory boundaries (must remain false / unchanged except noted)

| # | Question | Answer |
|---|----------|--------|
| 58 | Modified on_hand? | **No** |
| 59 | Modified inventory revision? | **No** |
| 60 | Generated inventory transaction? | **No** |
| 61 | Increased picked_quantity? | **Yes** — after cluster pick or batch sortation only |
| 62 | Increased shipped_quantity? | **No** |
| 63 | Consumed Reservation? | **No** (remain active) |
| 64 | Completed Shipment? | **No** |
| 65 | Dynamic Reallocation? | **No** |
| 66 | Stage 19.6 started? | **No** |

## Known limitations

- `zone` wave type reserved, not enabled.
- Cooperative multi-device waves not enabled (single assigned device).
- PROPORTIONAL short strategy not implemented.
- Carrier / temperature / hazard hard constraints not fabricated (fields absent).
- `manual` wave type executes like batch (pool + sortation).

## Services

- `WaveCompatibilityService`
- `WavePlanningService`
- `WaveTaskService`
- `WavePickingExecutionService`
- `legacyBatchPickingGuard` / `wavePermissions`
