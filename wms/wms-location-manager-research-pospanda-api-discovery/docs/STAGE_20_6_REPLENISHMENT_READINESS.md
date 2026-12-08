# Stage 20.6 Replenishment Readiness Report

**Baseline HEAD:** `b55e97ab83fdf0a2cc4716d6e4c1ff072f9d7108` (Stage 20.5 PASS)  
**Branch:** `feature/replenishment-20.6`  
**Ancestor gate:** `7bbc1889…` is ancestor of baseline — SUCCESS

## Stage Scope Check

| Item | Status |
|------|--------|
| 属于 WMS 核心补货 | YES |
| 复用现有库存、移库、Allocation、Reservation、Picking 和 Wave | YES |
| 复用 Stage 20.1 ABC / Velocity | YES |
| 复用 Stage 20.2 Smart Putaway | YES (capacity) |
| 复用 Stage 20.3 Smart Picking | YES (aging / layer availability) |
| 复用 Stage 20.4 Warehouse Map | YES (heatmap metrics) |
| 复用 Stage 20.5 Cycle Count 风险数据 | YES (signals only) |
| 正式移库只走 InventoryService.transferInventory | YES |
| 无 ERP / Carrier / Packing 扩展 / 财务 / 采购 / 销售 | YES |
| 不开始 Stage 20.7 | YES |

## Readiness checklist

| # | Area | Status | Notes |
|---|------|--------|-------|
| 1 | InventoryService.transferInventory | READY | Optional `agingStrategy` FIFO/FEFO for replenishment |
| 2 | Inventory Relations | READY | product_locations |
| 3 | Inventory Revision | READY | bumped on qty change |
| 4 | Aging Layers | READY | InventoryAgingLayerService |
| 5 | FIFO / FEFO | READY | consumeLayers strategy |
| 6 | Allocation | READY | do not mutate history |
| 7 | Reservation | READY | AvailabilityService; never consume |
| 8 | Active Picking Tasks | READY | demand signal |
| 9 | Active Waves | READY | wave demand signal |
| 10 | Open Outbound Demand | READY | open order qty |
| 11 | Short Picks | READY | SHORT_PICK_RECOVERY suggestion only |
| 12 | Dynamic Reallocation | READY | not bypassed |
| 13 | Picking Locations | READY | location_role=`picking` |
| 14–16 | Reserve / Bulk / Staging | PARTIAL | reserve/bulk ≈ `storage`; staging ≠ source |
| 17 | Location Capacity | READY | LocationCapacityService + replenishment leases |
| 18 | Case Quantity | READY | products.units_per_carton |
| 19–21 | ABC / ADO / DOS | READY | abc tables / velocity signals |
| 22–23 | Smart Putaway / Picking policies | READY | reused, not replaced |
| 24–25 | Map / Route Graph | READY | heatmap extension |
| 26 | Transfer Orders | READY | not used as replenishment ledger |
| 27 | Existing Replenishment Logic | MISSING → BUILD | none prior |
| 28–29 | Min / Max / Safety | MISSING → BUILD | profiles |
| 30 | PDA Transfer Workflow | READY pattern | clone putaway scans |
| 31–32 | Locks / Assignment | BUILD | task assign + holds |
| 33 | Audit Anomaly | READY | legacy bypass |
| 34–36 | Permissions / i18n / indexes | BUILD | this stage |

## Design decisions

- Pick-face = `locations.location_role = 'picking'`
- Reserve/bulk/pallet/overflow sources = `storage` (and similar non-blocked storage), never picking/receiving/QC/quarantine/damaged/blocked by default
- Source hold = `replenishment_allocations` (not order reservations)
- Target capacity lease = `replenishment_capacity_reservations`
- Preview: no stock / no hold; Commit: holds only; Execute: `transferInventory`
