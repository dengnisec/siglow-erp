# Stage 19.6 Dynamic Reallocation Readiness Report

**Branch:** `feature/dynamic-reallocation-19.6`  
**Base HEAD:** `5efadd4d72ce1395ac23409d64aca9166fb2bdb1`  
**Date:** 2026-07-29

## Findings

| # | Topic | Finding |
|---|-------|---------|
| 1 | Allocation / Reservation | 028: runs, allocations, reservations, candidates, events |
| 2 | Release | Line/order scoped full-row release only — **no qty-partial** yet |
| 3 | Short Pick | Task/wave items + exceptions; order line aggregates |
| 4–5 | Exceptions | `picking_exceptions`, `picking_wave_exceptions` |
| 6–7 | Qty models | `required / picked / short` with CHECK; no `recovered_quantity` yet |
| 8–9 | Route / Task stale | Allocation change → route/task/wave stale or conflict |
| 10 | Partial pick agg | Main recomputes line picked/short from items |
| 11–12 | FEFO / Eligibility | AvailabilityService + AllocationEngine (reuse) |
| 13 | Reservation concurrency | IMMEDIATE txn + re-read available; **no revision check on reserve** |
| 14–18 | Events / Audit | Append-only domain events; Audit Anomaly not wired to short/realloc |
| 19 | Legacy reallocate | `AllocationService.reallocate` = full-order release+commit (not mid-pick) |
| 20 | Auto-release risk | Full-order reallocate/recalculate — must not be mid-pick path |
| 21 | In-place location mutate | **None** |
| 22 | Overwrite route stops | **None** — stale + insert new route |
| 23 | Supervisor perms | Wave-style Main gate pattern |
| 24–25 | Pagination / UI | Keyset patterns + App page/i18n structure ready |

## Decision

- New tables (`032_dynamic_reallocation_core`); extend reservation with `active_quantity` for partial release without rewriting history quantity.
- Replacement = new Allocation + new Reservation; never mutate old location/batch/qty.
- Reuse AvailabilityService for candidates.
- Patch Task/Wave via Execution Patch (append stops/items); never rewrite completed stops or scan history.
- Guard full-order `reallocate` as non-dynamic path (`legacy_reallocation_bypass`).
