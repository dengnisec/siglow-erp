# Legacy Routing Audit (Stage 19.3)

## Summary

There is **no production outbound pick-routing engine** prior to Stage 19.3.  
Several modules sort locations by `location_code` / aisle for **display, labels, or list UX** only. None generate formal outbound Route Stops, and none modify Allocation / Reservation.

## Call sites

| File | Behavior | Callers / UI / IPC | Production? | Bypass risk for formal outbound? | Modifies Allocation? | Action |
|------|----------|--------------------|-------------|----------------------------------|----------------------|--------|
| `src/services/printing/LabelDataService.ts` | `sortLocations` by warehouse/aisle/zone/level/position | Label print | Yes (labels) | No — not outbound routing | No | Keep; not a route engine |
| `src/services/printing/ProductLocationLabelService.ts` | SQL `ORDER BY ... location_code` | Label jobs | Yes | No | No | Keep |
| `src/services/inbound/InboundService.ts` | Active locations `ORDER BY location_code` | Inbound UI | Yes | No | No | Keep |
| `src/services/transfer/TransferService.ts` | Same | Transfer UI | Yes | No | No | Keep |
| `src/services/outbound/OutboundService.ts` | Active locations list sort | Legacy outbound | Yes (legacy) | Locations list only; complete guarded in 19.2 | No | Keep list sort; formal routes via RoutingService |
| `src/services/stocktake/StocktakeService.ts` | Location list sort | Stocktake | Yes | No | No | Keep |
| `src/services/mobile/MobileCountJobService.ts` | Job lines by location_code | Mobile count | Yes | No | No | Keep |
| `src/services/mobile/MobileCatalogService.ts` | Catalog location order | Mobile catalog | Yes | No | No | Keep |
| `src/services/warehouseFloorMap/WarehouseFloorMapService.ts` | Overview location_code order | Floor map | Yes | No | No | Keep |
| `src/services/inventoryAudit/InventoryAuditService.ts` | Location enumeration order | Audit | Yes | No | No | Keep |
| `src/services/audit/auditRules.ts` | Report ordering | Audit rules | Yes | No | No | Keep |

## Protection measures (Stage 19.3)

1. Formal outbound pick sequences **must** go through `RoutingService`.
2. `legacyRoutingGuard` rejects attempts to treat location_code sorts as trusted pick routes for formal allocated orders.
3. No IPC channel exposes “sort allocations by location_code and save as route” without RoutingService snapshot validation.
4. UI pick-route panel uses only `wms:routing:*` channels.

## Conclusion

Legacy location_code sorting is **display/list/label only**. It does not bypass Stage 19.3 Routing Engine for formal outbound pick routes.
