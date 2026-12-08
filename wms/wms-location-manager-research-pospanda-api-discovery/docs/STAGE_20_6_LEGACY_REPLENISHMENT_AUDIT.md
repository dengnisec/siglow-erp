# Legacy Replenishment Audit (Stage 20.6)

Search terms: replenishment, restock, refill, pick face, minimum stock, maximum stock, safety stock, top up, forward pick, reserve location, stock transfer suggestion

## Findings

| Hit | Meaning | Action |
|-----|---------|--------|
| Putaway score weight `REPLENISHMENT_DISTANCE` | Putaway candidate scoring only | Keep; not a stock move |
| ABC codes `raise_safety_stock` / `lower_safety_stock` | Advisory recommendation text | Keep; not thresholds |
| Docs hard-stop “auto replenishment” in 20.1–20.3 | Historical boundary | Superseded by Stage 20.6 formal path |
| TransferService / transfer_orders | Generic warehouse transfers | Keep; replenishment uses dedicated tasks → InventoryService |
| occupancy.ts LOW_STOCK comment | Placeholder | Profiles now own min/max/safety |
| Cycle-count tests asserting no replenishment | Prior stage scope | Updated by Stage 20.6 presence |

## Forbidden legacy paths (guarded)

```text
move stock to picking location (direct)
top up quantity
set replenished
direct transfer (bypassing ReplenishmentExecutionService)
renderer_set_need / renderer_set_gap
```

Formal path only:

```text
ReplenishmentPlanningService
→ ReplenishmentTaskService
→ ReplenishmentExecutionService
→ InventoryService.transferInventory
```

Bypass writes `replenishment_legacy_bypass_attempt` into `audit_anomalies`.

## Second ledger check

**No second inventory move ledger.** Replenishment tasks/holds/suggestions are planning/execution state only. Quantity changes only via InventoryService transfer_out / transfer_in transactions.
