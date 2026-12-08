# Stage 19.3 Completion Report — Warehouse Routing Engine

**Branch:** `feature/routing-engine-19.3`  
**Base / Start HEAD:** `c979a1a32029e20a2de60ae86e04f90f18b83749`  
**Feature / Final HEAD:** `76de44654ea2559d8a1f878348d99eaf4aff9a03`  
**Date:** 2026-07-28

## §40 quick answers

1. Path: `D:\CursorProjects\wms-location-manager`
2. Branch: `feature/routing-engine-19.3`
3. Start: `c979a1a32029e20a2de60ae86e04f90f18b83749`
4–5. Feature/Final: `76de44654ea2559d8a1f878348d99eaf4aff9a03`
6. Workspace: clean after commit
7–8. Readiness + Legacy Routing Audit docs present
9. Migration: `029_routing_engine_core`
10–16. Nodes / edges / profiles / runs / routes / stops / stop_allocations
17. Numbers: `RTRUN-` / `ROUTE-` day sequences
18. Admission: order `allocated` + active reservations/allocations; on_hold preview-only
19. Allocation snapshot hash (sha256 truncated)
20. Map version from layout + node/edge aggregate hash
21. Location mapping: exact node by location_id; else virtual_mapped / ambiguous / inactive
22. LOCATION_SEQUENCE: picking_priority, aisle natural, zone, level, position, code, id
23. ZONE_AISLE: zone → aisle → serpentine; degrades without aisle
24. NEAREST_NEIGHBOR: coordinate / sequence cost + location_id tie-break
25. SHORTEST_PATH: Dijkstra on graph when edges exist; else degrades to NN/LOCATION_SEQUENCE
26. S_SHAPE / RETURN: reserved, not formal; degrade with conflict code
27. Same-location merge keeps product/batch/line/reservation detail
28. Start/end from profile; virtual start warning if missing
29–34. Explainable preview/commit/recalculate/manual/stale
35–37. Route events; UI on formal outbound detail; list visualization
38–42. IPC `wms:routing:*`; soft routing.* codes; Main validates; no Renderer-trusted costs
43. zh-CN / it-IT
44–50. Perf: see `docs/stage-19.3-routing-perf.json` (100-stop preview/commit ≪ targets)
51. Tests: **755 passed** (82 files)
52–55. typecheck / lint / migrate:check / build: **PASS**
59–66. Does **not** modify Allocation qty, Reservation qty, on_hand, revision, inventory_transactions, picked qty; no PDA task; no Wave; Stage 19.4 **NOT STARTED**

## Known limits

- Full 1,000-stop / 10k-node stress is lighter than absolute maximum in micro-benchmark; results still well under p95 targets.
- S_SHAPE / RETURN not enabled as formal strategies.
- Map UI overlay of routes not expanded; list route is the primary visualization.
