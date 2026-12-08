# Legacy Shipment Completion Audit (Stage 19.7)

## Summary

The only production path that **decrements on_hand for outbound** before Stage 19.7 is:

```text
OutboundService.complete → InventoryService.decreaseInventory (transaction_type=outbound)
```

Formal Stage 19.1+ orders (`OUT-…`) are already blocked by `assertLegacyCompleteAllowed`.

## Call sites

| Area | File | Production? | Deducts stock? | Touches shipped_quantity? | Consumes reservation? | Action |
|------|------|-------------|----------------|---------------------------|----------------------|--------|
| `OutboundService.complete` | `src/services/outbound/OutboundService.ts` | Yes (OB) | Yes | No | No | Keep OB-only; strengthen anomaly on formal bypass |
| IPC `wms:outbound:complete` | `electron/ipc/outboundHandlers.ts` | Yes | via above | No | No | Guard + anomaly |
| UI Complete | `OutboundPage.tsx` | Yes (OB filter) | Yes | No | No | Keep OB-only |
| `PickingTaskService.completeTask` | picking | Yes | **No** | No | No | Status only |
| `WaveTaskService.complete` | wave | Yes | **No** | No | No | Status only |
| Allocation release | allocation | Yes | No | No | Releases (not ship consume) | Unchanged |
| Reallocation partial release | reallocation | Yes | No | No | Partial active_quantity | Unchanged |
| ERP mock writeback | integration tests | Test | No | No | No | Not Stage 19.7 ship |

## Protection for Stage 19.7

1. Formal orders confirm only via `ShipmentConfirmationService`.
2. `assertNotLegacyShipmentBypass` + `legacy_shipment_bypass_attempt` audit anomaly.
3. `OutboundService.complete` continues to reject formal identities; on reject write anomaly.
4. No Renderer path to UPDATE inventory / shipped_quantity / reservations.
5. Confirmed shipments are immutable (no silent reverse).

## Conclusion

Legacy OB complete ≠ formal shipment confirmation. Stage 19.7 is additive.
