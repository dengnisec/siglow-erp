# Legacy Picking Audit (Stage 19.4)

## Summary

Formal Stage 19.1+ outbound orders must **not** use Stage 15 pick+complete inventory deduction.  
Stage 19.4 introduces `PickingTaskService` / `PickingExecutionService` for execution records only (picked_quantity), without on_hand changes.

## Call sites

| File | Behavior | UI / IPC | Modifies stock? | Bypass Route/Reservation? | Formal order? | Action |
|------|----------|----------|-----------------|---------------------------|---------------|--------|
| `OutboundService.startPicking` | draft→picking | `wms:outbound:start-picking` / OutboundPage | No | N/A (legacy OB) | OB only | Keep for legacy |
| `OutboundService.complete` | picking→completed + inventory decrement | `wms:outbound:complete` | **Yes** | Yes (no allocation) | Blocked by `legacyCompleteGuard` for OUT-/promoted | Guard retained |
| Label/mobile location sorts | Display only | Various | No | No | N/A | Keep |
| Mobile count upload | Stocktake counts | Mobile HTTP | Via stocktake, not outbound pick | No | N/A | Keep |

## Protection (Stage 19.4)

1. Formal orders execute picks only via `PickingTaskService` / `PickingExecutionService`.
2. `legacyPickingGuard` rejects `legacy_picking_bypass_attempt` sources.
3. Legacy complete guard from 19.2 remains in force.
4. Picking execution never calls InventoryService or writes inventory_transactions.
5. Routing admission checks active picking tasks (blocks re-route while picking).

## Online / Offline

Stage 19.4 is **online-first**. Client events require `client_event_id` + `device_id` unique constraint for retry idempotency. Full offline queue replay is **not** claimed as complete.
