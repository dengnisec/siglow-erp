# Warehouse Floor Overview (Stage 17.1)

An SVG floor-plan view of an entire warehouse, complementing the existing
zone shelf grid (`WarehouseMapPage`, nav "货位地图"). Nav entry: **"仓库总览"**
(`AppPage = "floorMap"`, `WarehouseFloorMapPage.tsx`).

## Data model

Geometry lives entirely in dedicated map tables — **never** on `locations`.
`locations` keeps `aisle` (TEXT), `zone` (INTEGER), `level`, `position`,
`status`, and no x/y/width/height.

Migration `017_warehouse_map_layout.ts` adds:

- `warehouse_map_layouts` — one row per saved layout version
  (`warehouse_id`, `name`, `version`, `canvas_width/height`, `orientation`,
  `background_type`, `is_active`). Only one active layout per warehouse.
- `warehouse_map_blocks` — rectangles on the canvas: `block_type`
  (`zone|aisle|rack|passage|wall|door|column|label`), `x/y/width/height`,
  `rotation` (0/90/180/270), `z_index`, `is_locked`, `label`, `metadata`.
- `warehouse_map_location_bindings` — maps a `location_id` to a cell
  (`local_row`, `local_column`) inside a block. Unique per
  `(layout_id, location_id)` and `(block_id, local_row, local_column)`.
- `warehouse_map_view_state` — per-warehouse persisted viewport
  (`scale`, `offset_x`, `offset_y`).

Deleting a layout (`deleteLayout`) removes only rows in these four tables —
it never touches `locations`, `product_locations`, or
`inventory_transactions`.

## Service layer (`src/services/warehouseFloorMap/`)

- **`types.ts`** — `FloorMapStatus` (`empty|occupied|disabled|counting|
  warning|selected|search_match`; the last two are UI-only overlays) and
  `FloorMapBlockType`.
- **`WarehouseFloorMapGenerator.ts`** — builds a `FloorMapLayoutDraft` from
  existing `locations` rows: one rack block per `(aisle, zone)`, cells laid
  out by `(level → row, position → column)`. Supports
  `orientation: "horizontal"|"vertical"`, `aisleGap`, `zoneGap`, `cellWidth`,
  `cellHeight`. Guarantees no overlapping rack blocks. Pure preview — nothing
  is written until `saveLayout` is called.
- **`floorMapOccupancy.ts`** — `resolveFloorMapStatus` picks one status per
  location with priority `DISABLED > WARNING > COUNTING > OCCUPIED > EMPTY`,
  from `locations.status`, `SUM(product_locations.quantity)`, and whether the
  location has an open counting row in `stocktake_items` (order status
  `counting`). `computeFloorMapStatistics` aggregates counts + occupancy rate.
- **`WarehouseFloorMapService.ts`** — orchestrates everything:
  - `getActiveLayout` / `generatePreview` / `saveLayout` (deactivates the
    previous active layout, inserts the new one transactionally) /
    `deleteLayout`.
  - `getOverviewData` — one batch query joining locations, quantity/product
    aggregates, and the counting set, then attaches bindings/blocks to build
    ready-to-render `FloorMapRackBlockView[]` plus `FloorMapStatistics`.
  - `search` — location code / product reference / name / barcode (TEXT
    comparison, so leading-zero barcodes are not silently coerced to
    numbers).
  - `getRackDetail` delegates to `WarehouseMapService.getZoneView`;
    `getLocationDetails` delegates to `WarehouseMapService.getLocationDetail`
    — both reuse the existing, already-tested zone/location queries instead
    of duplicating them.
  - `get/setViewState` — persists pan/zoom per warehouse.
  - `saveEditedBlocks` — updates block geometry, rejects edits that would
    make two rack blocks overlap, and rejects edits to locked blocks.
    `assertCanEditLayout({ allowEdit })` is a permission seam: the app has no
    real admin-role model yet, so it defaults to allowing edits and only
    throws when a caller explicitly passes `allowEdit: false` (used by
    tests).

## IPC

Channels follow the existing `wms:<domain>:<action>` convention (see
`src/shared/ipc.ts`, `electron/ipc/warehouseFloorMapHandlers.ts`,
`electron/preload.ts`, `src/ui/wmsApiClient.ts`):

`wms:floor-map:get-layout`, `generate`, `save`, `delete`, `overview`,
`statistics`, `search`, `rack-detail`, `location-detail`, `get-view`,
`set-view`, `save-blocks`.

## UI (`src/ui/warehouseFloorMap/`)

- `WarehouseFloorMapPage.tsx` — toolbar (warehouse picker, search, generate /
  edit / fit / reset / zoom), clickable stats cards that filter the canvas by
  status, left aisle nav, SVG canvas, right-hand detail panel (reuses
  `WarehouseMapGrid` for rack detail and `LocationDetailPanel` for a single
  location — no new grid/detail rendering code).
- `WarehouseFloorMapCanvas.tsx` — SVG rendering with mouse-centered wheel
  zoom, drag-to-pan, and level-of-detail by scale (`< 0.5`: rack outline
  only; `< 1.2`: rack label; `>= 1.2`: individual cells + codes).
- `useWarehouseFloorMapViewport.ts` — pan/zoom/fit/focus transform state,
  independent of rendering.
- `WarehouseFloorMapGenerateDialog.tsx` — preview-then-save generation flow.
- Edit mode — drag a rack, rotate 0/90/180/270, lock/unlock, then
  "保存编辑"/"取消编辑". Cancel never calls the save IPC.

## Known limitations (Stage 17.1)

- No real admin-role model: editing is allowed by default; `allowEdit:
  false` exists only as a permission seam for tests / future wiring.
  Superseded in Stage 17.2 by the PIN-gated draft workflow below.
- `backgroundType: "image"` is defined in the schema/types but the UI does
  not yet implement picking or rendering a background image.
  Implemented in Stage 17.2, see `docs/WAREHOUSE_MAP_BACKGROUND.md`.
- Rotation collision handling swaps width/height for 90°/270° racks when
  computing overlap; visual rotation is a simple SVG `rotate()` transform
  and does not attempt true corner-anchored resizing during drag.

## Stage 17.2 additions

Stage 17.2 layers a draft/publish/version workflow, background images, PIN
protection, and calibration on top of everything above **without changing**
the Stage 17.1 tables or `WarehouseFloorMapService` browse-mode behavior.
Full details live in dedicated docs:

- `docs/WAREHOUSE_MAP_EDITING.md` — draft/publish lifecycle, validation,
  undo/redo, rack property panel.
- `docs/WAREHOUSE_MAP_BACKGROUND.md` — importing/positioning background
  images and two-point calibration.
- `docs/WAREHOUSE_MAP_VERSIONING.md` — version history and restore.
- `docs/WAREHOUSE_MAP_PERMISSION.md` — the PIN/session model.
- `docs/WAREHOUSE_MAP_BACKUP.md` — what a full backup/restore must include.

Schema additions (migration `018_warehouse_map_background_and_versions.ts`):

- `warehouse_map_layouts` gains `publish_status` (`DRAFT|PUBLISHED|
  ARCHIVED`), `background_id`, `background_x/y/width/height/rotation/
  opacity/visible/locked`, `calibration_json`, `units_per_meter`.
- `warehouse_map_backgrounds` — one row per imported image (`warehouse_id`,
  `relative_path`, `file_hash`, `mime_type`, `file_size`, `pixel_width/
  height`). Deduplicated by hash per warehouse; never deleted while any
  layout row still references it.
- `warehouse_map_layout_versions` — immutable snapshots (`layout_id`,
  `version_number`, `status`, `snapshot_json`, `note`, `created_by`,
  `created_at`). Written only on publish; never updated or deleted.

`getOverviewData` (browse mode) reads the `PUBLISHED` layout only;
`getDraftOverview` (edit mode) reads the `DRAFT` layout only. A warehouse
may have at most one row of each status at a time — browsing the published
layout is unaffected by an in-progress draft until it is published.

## Stage 17.3 additions (0.3.0)

Diff, batch edit, enhanced export, combined backup/restore, and a
read-only stocktake overlay — still without touching inventory services.

Dedicated docs:

- `docs/WAREHOUSE_MAP_DIFF.md` — draft/published and version diffs, publish
  preview high-risk flags.
- `docs/WAREHOUSE_MAP_BATCH_EDIT.md` — multi-select align/distribute/arrange.
- `docs/WAREHOUSE_MAP_EXPORT.md` — PNG options + PDF + templates.
- `docs/WAREHOUSE_MAP_LAYERS.md` — occupancy vs stocktake overlay.
- `docs/WAREHOUSE_MAP_BACKUP.md` — combined ZIP create/restore flow.

Schema additions (migration `019_warehouse_map_diff_export_backup.ts`):

- `warehouse_map_guides`, `warehouse_map_export_templates`,
  `warehouse_map_backup_runs`
- `warehouse_map_layout_versions.diff_summary_json`
