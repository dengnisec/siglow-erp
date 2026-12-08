# Legacy Outbound Completion Audit (Stage 19.2)

**Branch:** `feature/allocation-engine-19.2`  
**Base:** `5c2c741ef041dc71460c789d6911a53fda9fa452`

## Summary

`OutboundService.complete` (Stage 15) still decreases on-hand via `InventoryService.decreaseInventory` when status is `picking` and all lines have `location_id`. Stage 19.1 already rejects null locations (`ITEM_MISSING_LOCATION`). Stage 19.2 must additionally **block new formal orders** (staging-promoted / `OUT-*` / core lifecycle) from this path.

| # | Item | Finding |
|---|------|---------|
| 1 | Service file | `src/services/outbound/OutboundService.ts` → `complete()` |
| 2 | Callers | IPC `outboundHandlers`, tests `outbound.test.ts`, `stocktake.test.ts` (legacy fixtures) |
| 3 | UI | `src/ui/OutboundPage.tsx` — Complete button when status=`picking` |
| 4 | IPC | `wms:outbound:complete` (`IpcChannels.OUTBOUND_COMPLETE`) |
| 5 | Auto tests | `tests/outbound.test.ts` (primary); stocktake regression creates OB+location lines |
| 6 | New formal orders? | Promotion creates lines **without** location → already blocked by `ITEM_MISSING_LOCATION`; still need identity guard |
| 7 | Bypass Allocation? | Yes if someone forces `picking` + locations on a formal order |
| 8 | Bypass Picking? | Completing jumps draft→picking→completed without allocation engine |
| 9 | Inventory Transaction? | **Yes** — creates outbound transactions |
| 10 | Production menu? | Legacy **出库** / OutboundPage still exposes Complete |

## Required protections (Stage 19.2)

1. Rename `complete` → `legacyComplete` (keep alias for tests) **or** guard inside `complete`.
2. Reject when any of:
   - `staging_order_id IS NOT NULL`
   - `source_type = 'staging_outbound_order'`
   - `order_type = 'sales'` (ERP-promoted)
   - `order_no` starts with `OUT-`
   - status not in legacy-only path without allocations
   Error code: `LEGACY_COMPLETE_FORBIDDEN` / anomaly `legacy_complete_bypass_attempt`
3. UI: hide Complete on OutboundPage for non-legacy orders; OutboundOrderCorePage must never call complete.
4. IPC: same Main-side guard (UI hide ≠ security).
5. Tests: label legacy suite; assert new formal orders cannot complete via this IPC/service.

## Allowed residual

- Legacy `OB…` draft→picking→complete with location lines remains for Stage 15 regression only.
