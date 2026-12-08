# Legacy Batch Picking Audit (Stage 19.5)

## Summary

No production batch / bulk / group / multi-order picking engine exists prior to Stage 19.5.  
Stage 19.4 is single-order only. Label and list sorts that aggregate by product/location are **display-only** and do not create pick execution.

## Call sites

| Area | Behavior | Bypass Reservation? | Loses order detail? | Deducts stock? | Action |
|------|----------|---------------------|---------------------|----------------|--------|
| Stage 19.4 Picking* | Single-order PDA pick | No | No | No | Keep; wave is additive |
| Legacy Outbound complete | OB stock deduction | Yes (legacy) | N/A | Yes | Already guarded for formal orders |
| Label / print aggregations | Print grouping | No | Display only | No | Keep |

## Protection

1. Formal multi-order picking only via `WavePlanningService` / `WaveTaskService` / `WavePickingExecutionService`.
2. `legacyBatchPickingGuard` rejects bypass sources.
3. Wave never writes inventory transactions or changes on_hand.
4. Orders in an active wave cannot start a parallel single-order picking task (admission checks both sides).

## Conclusion

No legacy batch-picking path to migrate. Stage 19.5 is greenfield on top of 19.1–19.4 formal stack.
