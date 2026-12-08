# Warehouse Map Export (Stage 17.3)

Exports the published or draft floor map as PNG or PDF without mutating
layout or inventory data.

## PNG

`floorMapExportPngOptions` returns an SVG payload plus a guarded
`suggestedScale` (max edge 8192px by default, hard cap 16384). The
renderer rasterizes via canvas and downloads a `.png`.

Options:

- `scale`: 1 / 2 / 4
- `includeBackground` / `includeLegend` / `includeStats`
- `source`: `PUBLISHED` | `DRAFT`

## PDF

`floorMapExportPdf` builds a PDF in the main process (`pdf-lib`) and opens
a save dialog. Supports A4/A3, landscape/portrait, and optional multipage
tiling (`tile: true`).

## Templates

`warehouse_map_export_templates` stores named option presets
(`overview|staff|stocktake|empty|warning|custom`) via
`floorMapExportTemplate*` IPC. The export dialog can be extended to apply
a template’s settings; Stage 17.3 UI ships the PNG/PDF option dialog first.

## UI

Toolbar **导出完整地图** opens `WarehouseFloorMapExportDialog` (replaces
the previous one-click PNG button as the primary export entry).
