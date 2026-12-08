# Stage 20.4 Warehouse Map Readiness Report

**Baseline HEAD:** `4d1ecff7f711ab9da06440341dc328220bbb6bd4` (Stage 20.3 PASS)  
**Branch:** `feature/warehouse-map-20.4`

## Verdict

Stage 17 floor map (migrations **017–019**) already provides layout draft/publish/versions, blocks, location bindings, export, and stocktake overlay. Stage 20.4 must **extend** this stack with operational heatmaps and occupancy metrics — **not** create a parallel map version system.

## Checklist (42)

| # | Topic | Finding |
|---|-------|---------|
| 1–8 | Warehouse / Zone / Aisle / Rack / Level / Location / Type / Status | Ready |
| 9–12 | Coordinates / Map version / Draft / Publish | Ready — blocks hold x/y; VersionService |
| 13–17 | Route graph / Dijkstra / sort | Ready (029); soft-coupled to map |
| 18–23 | Dimensions / Capacity | Ready (036 capacity fields) |
| 24–28 | Inventory / Aging / ABC / Turnover | Ready (read-only) |
| 29–33 | Putaway / Picking / Congestion | Ready (events / snapshots) |
| 34–38 | Anomaly / Frozen / Quarantine / Damaged / Empty | Partial — roles + occupancy |
| 39–41 | Search / Permissions / IPC | Floor map PIN + zone map; add role perms for heatmaps |
| 42–43 | Canvas / Export | SVG canvas + PNG/PDF/CSV exist |

## Critical gap

```text
Occupancy/capacity heatmaps + aging/ABC/pick/putaway/congestion layers
not yet persisted as Heatmap Run/Cell bound to map version + input_hash
```

## Out of scope

ERP · Carrier · Packing · Finance · Purchase · Sales · Auto move · Stage 20.5 Cycle Count
