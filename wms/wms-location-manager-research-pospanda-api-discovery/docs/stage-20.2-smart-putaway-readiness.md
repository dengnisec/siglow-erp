# Stage 20.2 Smart Putaway Readiness Report

**Baseline HEAD:** `0c52e7d3b0a8aaa08fb667f4d34f2897b7130ee5` (Stage 20.1 PASS)  
**Branch:** `feature/smart-putaway-20.2`

## Verdict

Stage 20.2 **not started**. Inbound completes into a chosen final location (no pending putaway). Reuse `InventoryService.transferInventory`, ABC `is_current`, aging layers, PDA scan idempotency pattern. Build capacity model, recommend engine, putaway tasks, execute path.

## Checklist (selected)

| Topic | Finding |
|-------|---------|
| Receiving | Ready — no pending putaway stage |
| InventoryService.transfer | Ready |
| Location role/status | Ready (`location_role`, `status`) |
| Capacity fields | **Missing** — add in 036 |
| Product dimensions/weight | **Missing** — nullable attrs in 036 |
| ABC / XYZ current | Ready (`abc_classification_results.is_current`) |
| Aging / expiry | Ready |
| PDA idempotency | Pattern from picking |
| Putaway recommend/execute | **Missing** |
| Latest migration | `035_abc_turnover_core` → next `036` |

## Out of scope

ERP · Carrier · Packing · Allocation/Picking rewrite · auto replenishment · Stage 20.3
