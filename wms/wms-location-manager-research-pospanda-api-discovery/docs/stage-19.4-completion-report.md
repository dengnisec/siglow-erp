# Stage 19.4 Completion Report ? PDA Picking Task & Scan Execution

**Branch:** `feature/pda-picking-19.4`  
**Base / Start HEAD:** `aa89eb921c08fe71f0c401619b1eef7d93486f4a`  
**Feature / Final HEAD:** `80e1a29b0179246f1abfa6d810ed89e30fefeb61`  
**Date:** 2026-07-29

## §39 quick answers

1. Path: `D:\CursorProjects\wms-location-manager`
2. Branch: `feature/pda-picking-19.4`
3. Start: `aa89eb921c08fe71f0c401619b1eef7d93486f4a`
4?5. Feature/Final: `80e1a29b0179246f1abfa6d810ed89e30fefeb61`
6. Workspace: clean after commit
7?8. Picking Readiness + Legacy Picking Audit docs present
9. Migration: `030_picking_execution_core`
10?15. Task / Stop / Item / Scan Event / Exception / Container models
16. Numbers: `PICK-YYYYMMDD-######`
17. Admission: allocated + ready route + active reservations; one active task/order
18. Snapshots: route + allocation hashes validated on start/resume/scan
19?22. Location/product scan + batch snapshot + integer qty <= remaining
23. Idempotency: unique `(device_id, client_event_id)`
24. Online-first (documented); retry-safe events without claiming full offline sync
25. Line `picked_quantity` / `short_quantity` aggregated from task items
26. Reservations remain **active** (not consumed/released by pick)
27?29. Short / pause-resume / cancel (history retained)
30?33. Operator/device snapshots; append-only events; exception codes; strict completion
34. Order: allocated -> picking -> picked | partially_picked (never shipped)
35?36. Desktop picking panel + `PdaPickingPage`
37?39. `wms:picking:*` IPC; Main validation; no Renderer-trusted totals
40. zh-CN / it-IT
41?45. Perf: see `docs/stage-19.4-picking-perf.json`
46. Tests: **763 passed** (83 files)
47?50. typecheck / lint / migrate:check / build: **PASS**
54?62. on_hand / revision / inventory_transactions / shipped **unchanged**; picked_quantity **increased**; Reservation **not consumed**; no Shipment; no Wave; Stage 19.5 **NOT STARTED**

## Known limits

- Online-first; full offline queue replay not implemented.
- Operator identity is soft (actor/device snapshot), not SSO.
- Serial numbers not supported.
