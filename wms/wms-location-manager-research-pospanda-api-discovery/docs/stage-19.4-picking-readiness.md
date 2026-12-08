# Stage 19.4 Picking Readiness Report

**Branch:** `feature/pda-picking-19.4`  
**Base HEAD:** `aa89eb921c08fe71f0c401619b1eef7d93486f4a`  
**Date:** 2026-07-29

## Findings

| # | Topic | Finding |
|---|-------|---------|
| 1 | picking_tasks | **None** — Stage 19.4 introduces |
| 2 | Old picking model | Legacy Stage 15 `OutboundService.startPicking` / `complete` (OB orders) |
| 3 | PDA devices | `mobile_devices` (016) — reuse `device_id` |
| 4 | Operator model | Soft actor strings; no full HR table — snapshot operator name/id on task |
| 5 | Login / permissions | Soft channel + Main validation (same pattern as 19.2/19.3) |
| 6 | Route / Stop status | `outbound_routes` ready/stale; stops with stop_allocations (029) |
| 7 | Stop Allocation Links | `outbound_route_stop_allocations` |
| 8 | Allocation / Reservation | active/released/superseded (028) |
| 9 | picked_quantity | Already on `outbound_order_items` (027), default 0 |
| 10 | container / tote | **None** — optional `picking_containers` added |
| 11 | Barcode scanner IPC | Mobile HTTP + keyboard wedge patterns exist for count |
| 12 | QuickCount / PDA base | Mobile count jobs + HTTP server |
| 13 | Offline sync | Count uploads have idempotency; picking is **online-first** + event idempotency |
| 14 | Device registry | `mobile_devices` allow_use / status |
| 15 | complete-pick legacy | `OutboundService.complete` deducts stock for OB only (guarded) |
| 16 | Direct stock pick | Legacy complete only; formal path must not call it |
| 17 | Location barcode | `locations.location_code` used as scan target |
| 18 | Product barcode | `products.barcode` unique when not null + `product_barcodes` |
| 19 | Batch barcode | No dedicated batch barcode; manual batch confirm allowed |
| 20 | Serial | Not supported this stage |
| 21 | Quantity type | INTEGER throughout |
| 22 | Audit events | outbound / allocation / route events |
| 23 | Keyset | Existing list patterns |
| 24 | Network boundary | Electron IPC + optional mobile HTTP later; Stage 19.4 IPC first |
| 25 | Route stale | RoutingService + allocation release marks routes stale |

## Reuse

- Reuse formal outbound / allocation / reservation / route stacks.
- Reuse `mobile_devices` for device assignment.
- Do **not** create a second order/allocation/route model.
