# Warehouse Map Layers (Stage 17.3)

Browse mode defaults to the **occupancy** layer (empty / occupied /
disabled / counting / warning) already used by Stage 17.1.

## Stocktake layer

`WarehouseMapLayerService.getStocktakeLayer(warehouseId)` returns per-location
status derived from active stocktake orders:

| Status | Meaning |
| --- | --- |
| `not_started` | Not on an active stocktake |
| `counting` | Open counting order |
| `review` | In review |
| `diff` | Completed with quantity mismatch |
| `completed` | Completed without mismatch |

Priority when multiple orders touch the same location:
`counting > review > diff > completed > not_started`.

## UI

Toolbar toggles occupancy ↔ stocktake. In stocktake mode the page loads
`floorMapLayerStocktake` and shows a side list of counting / diff / review
cells (click opens location detail). Full cell recoloring on the SVG canvas
can be layered later without changing the IPC contract.

## Safety

The stocktake layer is **read-only**. It never writes stocktake or inventory
tables.
