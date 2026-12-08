# Legacy Picking Optimization Audit

**Baseline:** `0d2495c059bba73eee3b152be04677f3c85aaf2b`

## Search results

| Term | Finding |
|------|---------|
| smart picking / pick strategy | Roadmap only — no SmartPicking* module |
| allocation strategy | `AllocationEngine` FIFO/FEFO/MIN_SPLIT/COMPOSITE |
| route optimization | `RoutingEngine` LOCATION_SEQUENCE / NN / SHORTEST_PATH |
| full case / whole carton | Docs only; `units_per_carton` unused in pick |
| fewest locations / batches | Not implemented as pick scoring |
| fragmentation | Putaway LOW_FRAGMENTATION only |
| congestion | Docs only |
| wave balance | Wave strategies SAME_ZONE / PRIORITY — not operator load model |
| short pick / reallocation | `AllocationService` + reallocation stage — relation grain |

## Formal reuse (do not duplicate)

- `AllocationService.preview` / `commit` / `release` / `reallocate`
- `AvailabilityService` (extend with layer candidates)
- `RoutingService` / `WavePlanningService` / `PickingTaskService` / `PickingExecutionService`
- `ShipmentConfirmationService` → `InventoryService.shipOutbound`
- `InventoryAgingLayerService.consumeLayers` (extend preferred layer)

## Conflicts to close

1. Relation-only allocation vs required layer-grain candidates  
2. Ship-time layer consume vs reserved layer identity  
3. No formal smart-picking Preview/Commit with snapshot hash  

## Guard

New formal path: `PickingOptimizationService` → Allocation/Reservation (with `aging_layer_id`) → existing Picking/Wave/Shipment. Bypass → `picking_legacy_bypass_attempt`.
