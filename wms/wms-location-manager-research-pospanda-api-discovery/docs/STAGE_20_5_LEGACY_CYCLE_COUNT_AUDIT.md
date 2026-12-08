# Legacy Cycle Count Audit (Stage 20.5)

**Search terms:** cycle count, count plan, count schedule, blind count, recount, inventory count, stocktake, variance approval, count frequency, count accuracy

## Findings

| Term / area | Existing? | Location | Action |
|---|---|---|---|
| stocktake | Yes | `stocktake_orders`, `stocktake_items`, `StocktakeService` | **Reuse as SoR** |
| inventory count / quick count | Yes | Stage 16.2 `StocktakeQuickService` | Reuse; no direct inventory adjust |
| blind count | No | — | Add Main redaction for operators |
| recount | No dedicated | — | Add first_count retention + recount items |
| cycle count / count plan / schedule | No | — | Add `cycle_count_policies` / `plans` |
| variance approval | No | Stocktake `complete` adjusts immediately | Gate via approvals for cycle path |
| count frequency / accuracy | No formal metrics | — | Add `cycle_count_metrics` |
| count_variance heatmap | Stub | Stage 20.4 `WarehouseHeatmapService` | Wire to real stocktake diffs |
| InventoryService adjust | Yes | Used by `StocktakeService.complete` | Cycle path: approve → adjust only |

## Legacy bypass risk

- Direct `StocktakeService.complete` on cycle-linked orders must be blocked or redirected to approval+adjust.
- Renderer must not submit trusted difference / approved quantity / revision.
- Operators must not receive snapshot quantities under Blind mode (Main strip, not UI-only).

## Conclusion

No parallel cycle-count quantity ledger. Evolve with migration `039_cycle_counting_core` + services wrapping stocktake + InventoryService.
