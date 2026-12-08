# Stage 20.1 ABC & Turnover Readiness Report

**Baseline HEAD:** `4f186d1496b9e98604fb7264c8015304e04abd58` (Stage 20.0 PASS)  
**Branch:** `feature/abc-turnover-20.1`

## Verdict

Stage 20.1 **not started**. Formal outbound (shipment confirm + `outbound_shipment` ledger) and Stage 20.0 aging metrics are reusable. No ABC / turnover / XYZ / demand model / analysis snapshots exist. Product has no category / brand / supplier / cost / price — value-based ABC only when aging `unit_cost` is present and marked reliable.

## Checklist (1–35)

| # | Topic | Finding |
|---|--------|---------|
| 1 | Product master | Ready (reference/name/barcode/active) |
| 2 | Category | Missing — filter N/A |
| 3 | Brand | Missing — filter N/A |
| 4 | Supplier | Missing — filter N/A |
| 5 | Current inventory | Ready (`product_locations.quantity`) |
| 6 | Inventory transactions | Ready |
| 7 | Shipment confirmation | Ready |
| 8 | shipped_quantity | Ready (written on confirm) |
| 9–10 | Outbound order / lines | Ready |
| 11 | Formal outbound time | `shipments.confirmed_at` / tx `created_at` |
| 12 | Cancel order/shipment | Ready — exclude from demand |
| 13 | Returns | Not implemented (types only) |
| 14 | Reversals | Inventory correction only; no shipment reversal |
| 15–16 | Adjustments / initial | Ready — not treated as sales |
| 17–20 | Aging metrics | Ready (reuse 20.0) |
| 21–22 | Unit cost / stock value | Partial — aging layer only |
| 23–25 | Sale price / order amount | Missing — disable unreliable value ABC |
| 26–30 | ABC / turnover / snapshots | Missing — build new |
| 31 | Timezone | UTC storage; analysis buckets use Europe/Rome |
| 32 | Multi-warehouse | Ready — per-warehouse classification |
| 33–34 | Permissions / IPC | Mirror aging pattern |
| 35 | Export | CSV pattern ready; add ABC CSV/XLSX |

## Prerequisites

- Migration `035_abc_turnover_core`
- Formal demand = confirmed shipments / `outbound_shipment` only (HIGH)
- Value methods require reliable cost; otherwise UNAVAILABLE / DATA_INCOMPLETE
- Average inventory: opening/closing average marked `estimated` unless day snapshots exist
- Recommendations never auto-execute; no stock mutations

## Out of scope

ERP · Carrier · Packing · auto replenishment/PO · putaway execution · Allocation/Picking rewrite · Stage 20.2
