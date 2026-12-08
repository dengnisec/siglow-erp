# Stage 19.2 Completion Report — Allocation / Reservation Engine

**Branch:** `feature/allocation-engine-19.2`  
**Base / Start HEAD:** `5c2c741ef041dc71460c789d6911a53fda9fa452`  
**Feature / Final HEAD:** `a54a163091f54c7df1b5a0d438b9fa3ef208aeb7`  
**Date:** 2026-07-28

## §43 quick answers

1. Path: `D:\CursorProjects\wms-location-manager`
2. Branch: `feature/allocation-engine-19.2`
3. Start: `5c2c741ef041dc71460c789d6911a53fda9fa452`
4–5. Feature/Final: `a54a163091f54c7df1b5a0d438b9fa3ef208aeb7`
6. Workspace: clean after commit
7–8. Readiness + Legacy audit docs present
11. Migration: `028_allocation_engine_core`
57. Tests: **738 passed** (80 files)
58–61. typecheck / lint / migrate:check / build: **PASS**
65–67. on_hand / revision / inventory_transactions: **unchanged** by allocation flows
68–69. Picking Task / path planning: **NOT implemented**
70. Stage 19.3: **NOT STARTED**


## Verdict

Stage 19.2 delivers an explainable allocation/reservation engine on top of existing `product_locations` and Stage 19.1 formal outbound orders. Allocation creates `inventory_reservations` only — never decreases on-hand or writes inventory transactions.

## Delivered

| Area | Status | Notes |
|------|--------|-------|
| Migration 028 | ✅ | `inventory_reservations`, allocation runs/candidates/allocations/events; nullable FIFO/FEFO columns on `product_locations`; `location_role` / `picking_priority` on `locations` |
| `AllocationService` | ✅ | preview (read-only), commit, release, reallocate, recalculate, manual overrides; IMMEDIATE transactions; line aggregates + order status transitions |
| `AvailabilityService` + `AllocationEngine` | ✅ | `available = on_hand - active reservations`; pure ranking (FIFO/FEFO/MIN_SPLIT/LOCATION_PRIORITY/COMPOSITE) |
| `src/services/allocation/index.ts` | ✅ | Public exports |
| Legacy complete guard | ✅ | `OutboundService.complete` rejects formal orders (`OUT-*`, promoted/ERP, `staging_order_id`); UI hides Complete on non-`OB` orders |
| IPC | ✅ | 6 channels: preview, commit, release, reallocate, recalculate, get-detail — wired through preload + `wmsApiClient` + `handlers.ts` |
| UI | ✅ | Allocation section on `OutboundOrderCorePage` (preview/commit/release/recalculate); zh-CN + it-IT i18n |
| Tests | ✅ | `allocationAvailability`, `allocationEngine`, `allocationConcurrency`, `legacyCompleteGuard`; updated `migrate.test.ts` + `ipcChannels.test.ts` |
| Perf harness | ✅ | `npm run test:perf:allocation` → `docs/stage-19.2-allocation-perf.json` |

## Hard constraints verified

```text
available = on_hand - SUM(active reservations)
No InventoryService calls from allocation path
No inventory_transactions on allocate/release
product_locations.quantity and revision unchanged on allocate
IMMEDIATE txn prevents oversell under concurrent commits
```

## Key files

- `src/services/allocation/*`
- `src/services/outbound/legacyCompleteGuard.ts`
- `electron/ipc/allocationHandlers.ts`
- `src/ui/OutboundOrderCorePage.tsx`
- `src/db/migrations/028_allocation_engine_core.ts`

## Verification

```bash
npx vitest run          # 738 passed
npx tsc --noEmit        # clean
npm run lint            # clean
npm run migrate:check   # OK (028 applied)
```

## Residual / next stage

- Picking tasks and path planning remain Stage 19.3+
- Legacy `OB…` draft→picking→complete path retained for Stage 15 regression only
- `MANUAL` strategy UI (per-line relation picker) deferred — IPC/service support present, desktop UI uses automated strategies only
