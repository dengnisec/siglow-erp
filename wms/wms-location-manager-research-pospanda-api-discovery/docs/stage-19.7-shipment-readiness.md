# Stage 19.7 Shipment Readiness Report

**Baseline HEAD:** `25880c26da48d248c3578d86b764749c87c90f64` (Stage 19.6 PASS)  
**Branch:** `feature/shipment-confirmation-19.7`

## Verdict

Stage 19.7 was **not started**. Formal outbound stops at `picked` / `partially_picked`. Reservations remain active after pick. `shipped_quantity` exists but is never written. No shipment tables. The only production outbound stock decrement is legacy `OutboundService.complete` (OB orders, guarded).

## Audit checklist

| # | Topic | Finding |
|---|--------|---------|
| 1 | `OutboundService.complete` | Deducts via `InventoryService.decreaseInventory`; status `picking`→`completed`; no reservations/`shipped_quantity` |
| 2 | Legacy Complete Guard | `legacyCompleteGuard.ts` — blocks OUT-/ERP/staging/sales/promoted |
| 3 | InventoryService | `increase`/`decrease`/`adjust`/`transfer`/`correction` — **no** `shipOutbound` yet |
| 4 | Transaction types | No `outbound_shipment`; uses `outbound` for legacy |
| 5 | Reservation status | `active`/`released`/`cancelled` + `active_quantity`; **no** `consumed` |
| 6 | `picked_quantity` | Order lines + task/wave items; updated by pick/sort only |
| 7 | `shipped_quantity` | Column on `outbound_order_items`; always 0 in 19.4–19.6 |
| 8 | `partially_picked` | Set on task/wave complete when short remains |
| 9 | Task/Wave complete | Status-only → `picked`/`partially_picked`; no inventory |
| 10 | Short / permanent shortage | Reallocation can accept shortage; ordered qty unchanged |
| 11 | Open reallocation | Blocks ship if open/approved unresolved requests |
| 12 | Container / Sortation | Pick-side only; not shipment docs |
| 13 | Shipment model | **Absent** |
| 14 | Shipment number | No `SHIP-` sequence |
| 15 | Packing | **Absent** |
| 16 | Address / carrier | Address fields on orders; **no carrier** |
| 17 | Direct decrement | Production only via InventoryService |
| 18 | ERP complete callback | Mock writeback types only; not wired to ship |
| 19 | Duplicate confirm risk | Legacy CAS; formal ship needs new idempotency |
| 20 | Permissions / audit | Soft role gates; `audit_anomalies` + event tables |

## Prerequisites for Stage 19.7

- Order in `picked` or `partially_picked`
- Active reservations still locking stock
- No active picking task / wave
- No unresolved reallocation
- All deductions via `InventoryService.shipOutbound`
- Partial policy `FULL_ONLY` (default) / `ALLOW_PARTIAL`

## Out of scope

ERP Shipment Writeback · Carrier · Packing Billing · TMS · Delivery Tracking · Shipment Reversal
