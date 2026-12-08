# Legacy Warehouse Map Audit (Stage 20.4)

## Search terms

warehouse map · location map · floor plan · heatmap · rack/zone/aisle map · location coordinate · route graph · map version/draft/publish · occupancy · utilization

## Existing implementations

| System | Path | Role |
|--------|------|------|
| Zone shelf grid | `WarehouseMapService` + `WarehouseMapPage` | Aisle/zone occupancy grid |
| Floor plan | `warehouseFloorMap/*` + `WarehouseFloorMapPage` | SVG layout, draft/publish |
| Map versions | `WarehouseMapVersionService` | DRAFT / PUBLISHED / ARCHIVED |
| Bindings | `warehouse_map_location_bindings` | Location ↔ block cell |
| Stocktake layer | `WarehouseMapLayerService` | Read-only overlay |
| Route graph | `RoutingService` / Dijkstra | Pick paths; not heatmap |
| Capacity | `LocationCapacityService` (036) | Units/weight/volume modes |

## Duplicate / conflict risks

| Risk | Mitigation |
|------|------------|
| New map_version tables parallel to 017–019 | **Forbidden** — reuse layouts + layout_versions |
| Pixel coords on `locations` | **Forbidden** — geometry stays on blocks |
| Heatmap mutating inventory | **Forbidden** — read-only aggregation |
| Claiming real-time person location | Congestion = **estimated** only |

## Stage 20.4 entry points

```text
WarehouseMapOpsService / HeatmapService
→ reuse WarehouseMapVersionService (published layout)
→ reuse bindings for location paint
→ IPC wms:warehouse-map:*
→ UI 仓库地图 / Mappa del magazzino (ops + heatmap modes)
```

Legacy floor-map geometry edit remains PIN-gated; heatmap view/run uses role permissions.
