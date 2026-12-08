# Stage 19.3 Routing Readiness Report

**Branch:** `feature/routing-engine-19.3`  
**Base HEAD:** `c979a1a32029e20a2de60ae86e04f90f18b83749`  
**Date:** 2026-07-28

## Findings

| # | Topic | Finding |
|---|-------|---------|
| 1 | Warehouse | `warehouses` (001): id, code, name, remark, timestamps |
| 2 | Zone | No separate zone table. `locations.zone` is INTEGER coordinate; `location_role` (028) classifies areas |
| 3 | Location | `locations`: warehouse_id, aisle, zone, level, position, location_code, status, picking_priority, location_role |
| 4 | Location code | Derived display field; unique per warehouse |
| 5 | aisle/bay/level/position | aisle TEXT; zone≈bay INTEGER; level; position — no separate bay column |
| 6 | Coordinates x/y/z | Not on locations. Map blocks have x/y/width/height (017) |
| 7 | Map/node tables | `warehouse_map_layouts`, `warehouse_map_blocks`, bindings (017–019). No route graph yet |
| 8 | Zone sequence | `warehouse_aisles.sort_order`; `locations.picking_priority` |
| 9 | picking_priority | Added in 028 (INTEGER default 0) |
| 10 | Entrance/exit/packing | Not first-class; map block_type can represent; Stage 19.3 adds route nodes |
| 11 | Old path sorting | Label/print/mobile/inbound list sorts by location_code — not outbound pick routing |
| 12 | Map UI | Warehouse floor map pages (Stage 17+) |
| 13 | Allocation/Reservation | 028 tables: runs, allocations, reservations, candidates, events |
| 14 | Order state machine | draft/ready/planning/allocated/on_hold/cancelled/conflict/… (027+028) |
| 15 | Multi-floor | No floor_no on locations; Stage 19.3 nodes add floor_no |
| 16 | Impassable | location_role blocked/non_pickable; map has no graph edges yet |
| 17 | One-way aisles | Not modeled; Stage 19.3 edges add direction |
| 18 | Map version | `warehouse_map_layouts.version` + layout_versions (018) |
| 19 | Keyset | Existing keyset helpers in inventory audit / list pages |
| 20 | Audit events | outbound_order_events, outbound_allocation_events; Stage 19.3 adds route events |
| 21 | Permissions | Soft channel-level; Stage 19.3 documents routing.* codes (Main validates inputs) |
| 22 | Picking Task | Mobile count jobs exist; no PDA outbound picking task |
| 23 | location_code sorts | See Legacy Routing Audit — label/list UX only |
| 24 | Allocation mutate via path | None found |
| 25 | Multi-warehouse orders | Formal orders have single warehouse_id; Stage 19.3 stays single-warehouse |

## Reuse decision

- Reuse `locations` / `warehouse_aisles` / map layout version as map_version source.
- Do **not** create a second location master.
- New graph tables (`warehouse_route_nodes` / `edges` / profiles) are additive and optional; heuristic strategies work without them.
