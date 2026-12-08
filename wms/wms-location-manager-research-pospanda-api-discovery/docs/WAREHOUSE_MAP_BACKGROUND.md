# Warehouse Map Background Images (Stage 17.2)

An optional reference image (a scanned floor plan, a photo of the physical
layout, etc.) can be placed behind the rack blocks in edit mode, to make it
easier to trace the real warehouse geometry.

## Import / storage (`WarehouseMapBackgroundService`)

`src/services/warehouseFloorMap/WarehouseMapBackgroundService.ts`:

- **Format validation** is done by reading magic bytes, not by trusting the
  file extension: PNG (`89 50 4E 47`), JPEG (`FF D8 FF`), WebP
  (`RIFF....WEBP`). Anything else is rejected with a validation error.
- **Size limit**: 50 MB per file.
- **Storage**: the file is copied into the app's per-install
  `warehouse-map-backgrounds` directory (`electron/db/dataPaths.ts →
  resolveMapBackgroundsDir()`) under a random UUID filename — the original
  filename is kept only as metadata, never used as the on-disk path (avoids
  path-traversal and filename-collision issues entirely).
- **Deduplication**: the file is SHA-256 hashed; if a background with the
  same hash already exists for that warehouse, the existing
  `warehouse_map_backgrounds` row is reused instead of storing a duplicate
  copy.
- **Path resolution**: `resolveBackgroundFilePath(relativePath)` normalizes
  and re-checks that the resolved absolute path is still inside the
  backgrounds directory before returning it — a relative path containing
  `..` cannot escape the directory.
- **Deletion**: `deleteBackground(id)` refuses to delete a background row
  that is still referenced by any `warehouse_map_layouts.background_id`
  (published, draft, or archived) — the file is left alone in that case.
  Only once no layout references it are the DB row and the file removed.

## Serving the image to the renderer

The renderer runs with `contextIsolation` and no direct filesystem access,
and Stage 17.2 doesn't add a custom `file://` protocol handler. Instead:

- `wms:floor-map:background-data-url` (`getBackgroundDataUrl(backgroundId)`)
  reads the file in the main process and returns a `data:` URL
  (`data:<mimeType>;base64,...`).
- The renderer caches this string in component state and feeds it directly
  into an SVG `<image href=… />` layer under the rack blocks
  (`WarehouseFloorMapCanvas.tsx`). No IPC round-trip is needed per frame —
  only when the active layout's `backgroundId` changes.

## Placement fields (per layout, not per background)

Because the same background image could in principle be reused, its
on-canvas placement is stored on `warehouse_map_layouts`, not on
`warehouse_map_backgrounds`:

`background_id`, `background_x`, `background_y`, `background_width`,
`background_height`, `background_rotation`, `background_opacity`,
`background_visible`, `background_locked`.

`WarehouseMapVersionService.updateBackgroundTransform(layoutId, patch)` is a
lightweight partial update over just these columns — used for immediate
feedback from the toolbar (opacity presets, show/hide, lock/unlock, fit to
canvas, reset position) without round-tripping the full draft
blocks/bindings payload. It only operates on `DRAFT` layouts.

## UI (`WarehouseFloorMapBackgroundToolbar.tsx`)

Visible only in edit mode, once a draft exists:

- **Import / Replace** — opens a native file picker
  (`wms:floor-map:pick-background-file`), imports the chosen file, and sets
  it as the draft's background at `(0, 0)` sized to the image's pixel
  dimensions.
- **Delete** — clears the draft's `background_id` first, then attempts to
  delete the background row/file (best-effort; if the published layout
  still references the same background, the file is kept and the delete
  UI simply shows the resulting message).
- **Opacity presets** — 25% / 50% / 75% / 100%.
- **Show/Hide**, **Lock/Unlock** — visibility and drag-lock.
- **Fit** — resizes/repositions the background to exactly cover the
  canvas.
- **Reset position** — moves the background back to `(0, 0)` with
  `rotation = 0`, keeping its current size.

## Calibration and the scale bar

See `docs/WAREHOUSE_MAP_EDITING.md#calibration` — calibration is a
two-point, real-world-distance measurement against the background (or any
part of the canvas), stored as `calibration_json` +
`units_per_meter` on the layout, and only takes effect on `Save Draft`.

## Known limitations

- Background rotation in the UI is a whole-image transform; there is no
  independent crop/mask tool.
- The calibration dialog's "pick on map" mode uses plain click coordinates,
  not sub-pixel snapping to detected image features.
