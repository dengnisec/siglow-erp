# Stage 19.5 Wave Picking Readiness Report

**Branch:** `feature/wave-picking-19.5`  
**Base HEAD:** `c5546ac2eaccaa1f23896e68df6be7b360350994`  
**Date:** 2026-07-29

## Findings

| # | Topic | Finding |
|---|-------|---------|
| 1 | task_type | `picking_tasks` has no task_type; Stage 19.5 uses separate `picking_waves` stack |
| 2 | Single-order unique active task | Partial unique index on `picking_tasks(outbound_order_id)` for active statuses |
| 3 | Containers | `picking_containers` (030) — wave uses `picking_wave_containers` |
| 4–6 | Route / Stops / Items | 029 + 030 ready |
| 7 | Allocation / Reservation | 028 active model |
| 8 | Batch | Allocation `batch_no` + Stage 18 normalize |
| 9–10 | Operator / Device / Scan | 19.4 services reusable patterns |
| 11–12 | Short / Pause | 19.4 patterns |
| 13–14 | Wave / batch task | **None** |
| 15–16 | Packing / Tote | No sortation location; containers only |
| 17 | Priority / ship date | `outbound_orders.priority`, `required_ship_date` |
| 18 | Carrier | **Not present** — not fabricated |
| 19 | Multi-warehouse orders | Single `warehouse_id` per order |
| 20 | Temp / hazard | **Not present** — not fabricated |
| 21–22 | Legacy batch picking | **None found** |
| 23–25 | Keyset / permissions / events | Existing patterns |

## Decision

- New wave tables (031); do **not** fork Inventory / Allocation / Route.
- Reuse Stage 19.4 idempotent client-event pattern and line picked aggregation.
- Online-first; Batch pick → Sortation before order `picked_quantity` increases.
