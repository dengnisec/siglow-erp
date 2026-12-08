# Legacy Reallocation Audit (Stage 19.6) — updated

## Summary

No mid-execution short-pick recovery engine existed prior to Stage 19.6.  
Order-level `AllocationService.prePickingReallocate` (deprecated alias: `reallocate`) is **pre-picking only**.

## Call sites

| Area | File | Production? | Role | Guard |
|------|------|-------------|------|-------|
| `AllocationService.prePickingReallocate` | `src/services/allocation/AllocationService.ts` | Yes | Pre-pick release+recommit | `assertPrePickingReallocateAllowed` |
| `AllocationService.reallocate` | same | Yes (alias) | Same as above | Same |
| `AllocationService.recalculate` | same | Yes | Calls `prePickingReallocate` | Same |
| IPC `wms:allocation:reallocate` | `electron/ipc/allocationHandlers.ts` | Yes | Pre-pick only | `assertNotLegacyReallocationBypass` + service guard |
| UI recalculate button | `OutboundOrderCorePage` | Yes | Calls `allocationRecalculate` | Status gate + Main guard |
| Wave / PDA short | `WavePickingExecutionService` / `PickingExecutionService` | Yes | Creates **Dynamic** reallocation request | Does **not** call order-level reallocate |

## Forbidden for in-execution recovery

Blocked when any of:

- Order in active wave
- Picking task started / completed / conflict / stale
- `picked_quantity` > 0
- Short pick / wave short present
- Scan events present

Bypass / forbidden sources write Stage 18.2 `audit_anomalies.anomaly_type = legacy_reallocation_bypass_attempt`.

## Formal mid-pick path

```text
DynamicReallocationService → ReallocationDecisionService → ExecutionPatchService
```

## Conclusion

Order-level reallocate ≠ Stage 19.6 dynamic recovery. Wave short auto-creates dynamic requests.
