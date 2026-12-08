# Stage 20.0 Inventory Aging Readiness Report

**Baseline HEAD:** `cb4f206a95aa5064d8f699958007092df2a34e24` (Stage 19.7 PASS)  
**Branch:** `feature/inventory-aging-20.0`  
**Not from:** Stage 19.8 (`814b865…`) · Stage 19.9 (`2d90e79…`)

## Verdict

Stage 20.0 was **not started** on this baseline. Inventory aging analysis, receipt layers, slow-moving / expiry reporting, and aging rebuild do not exist. FIFO/FEFO allocation ranks `product_locations.received_at` / `expiry_date`, but **no writer populates those columns**.

## Audit checklist

| # | Topic | Finding |
|---|--------|---------|
| 1 | `product_locations` grain | One row per product+location+batch — not per receipt |
| 2 | `received_at` / `expiry_date` | Columns exist (028); always NULL in practice |
| 3 | Inventory ledger | Full `inventory_transactions` with types + audit fields |
| 4 | Inbound stock | `InboundService.complete` → `increaseInventory`; no aging layer |
| 5 | Formal outbound | `shipOutbound` reduces on_hand; no layer consumption |
| 6 | Transfer / adjust / correction | Via InventoryService; no layer sync |
| 7 | Cost | No unit_cost on inventory |
| 8 | Product category/brand/supplier | Not on products schema |
| 9 | Aging UI / IPC | Absent |
| 10 | Allocation FIFO/FEFO | Relation/batch grain only — no receipt layers |

## Prerequisites for Stage 20.0

- Aging Layer table keyed to inventory relation + source receipt
- Writers on inbound / transfer / adjust / ship
- Sync `received_at` / `expiry_date` from remaining layers (bridge for 19.2 Allocation)
- Safe rebuild (dry-run / preview / commit / checkpoint / resume) without mutating on_hand / revision / reservations / shipped_quantity
- Configurable age buckets + slow-moving rules
- UI 库存库龄 / Analisi anzianità scorte

## Out of scope

ERP · Carrier · Packing · Shipment flow changes · Auto scrap / promo / PO · Rewriting Allocation Engine
