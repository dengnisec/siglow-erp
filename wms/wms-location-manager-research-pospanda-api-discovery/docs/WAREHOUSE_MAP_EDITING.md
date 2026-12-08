# Warehouse Map Editing — Draft Workflow (Stage 17.2)

Stage 17.1 edited the single active layout in place. Stage 17.2 replaces
that with a draft/publish workflow: **nothing you do in edit mode is
visible in browse mode until you explicitly publish**.

## Entering edit mode

1. Click "编辑布局" (Edit). If no PIN is configured yet, a setup dialog asks
   for a new 4–8 digit PIN (see `docs/WAREHOUSE_MAP_PERMISSION.md`);
   otherwise a verify dialog asks for the existing PIN.
2. On success, the app calls `WarehouseMapVersionService.getOrCreateDraft
   (warehouseId)` — if a `DRAFT` layout already exists for this warehouse
   it is reused (e.g. resuming an interrupted edit), otherwise a new draft
   is cloned from the current `PUBLISHED` layout (or created empty if the
   warehouse has never had a published layout).
3. `WarehouseFloorMapService.getDraftOverview(warehouseId)` loads the
   draft's racks/cells/stats for rendering — the exact same shape
   (`FloorMapOverviewData`) as browse mode, so the canvas component needs
   no special-casing.

## What you can do in edit mode

- **Drag** a rack to move it (position-only overrides are tracked locally
  until you save).
- **Shift-click** to multi-select racks; dragging or rotating/locking one
  member of the selection applies the same delta to the whole group.
- **Rotate** (0/90/180/270°) and **lock/unlock** the selected rack(s).
- **Rack property panel** — when exactly one rack is selected, edit its
  `x/y/width/height/rotation` directly, plus rack-only metadata:
  `horizontalDirection` (LTR/RTL), `verticalDirection` (TTB/BTT),
  `labelPosition`, and `rackFacing` (degrees).
- **Undo/redo** — `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`), backed by an
  in-memory 50-step stack (`WarehouseMapEditHistory`) of the local
  block-position and metadata overrides. Undo history is per edit session
  and is cleared on save/publish/cancel.
- **Background toolbar** — see `docs/WAREHOUSE_MAP_BACKGROUND.md`.

None of the above touch the database until you click **Save Draft** — they
are plain local component state (`draftBlocks`/`draftMetadata` maps
layered on top of the loaded draft overview).

## Save Draft

`WarehouseMapVersionService.saveDraft(layoutId, payload)` takes the *full*
draft state (name, canvas size, orientation, background placement,
calibration, and the complete `blocks[]`/`bindings[]` arrays) and replaces
everything in one transaction:

- Rejects if the target layout is not a `DRAFT`.
- Rejects duplicate block `entityKey`s, bindings referencing an unknown
  block, or duplicate location bindings.
- Re-validates that no two rack blocks overlap (`assertNoRackOverlap`,
  `src/services/warehouseFloorMap/geometry.ts`) — the same check used by
  Stage 17.1's live-drag editing, now applied to the whole payload.
- Never modifies `locations`, `product_locations`, or
  `inventory_transactions`; only `warehouse_map_layouts`,
  `warehouse_map_blocks`, and `warehouse_map_location_bindings` for this
  one draft row change (old bindings are removed via `ON DELETE CASCADE`
  when their block is deleted and re-inserted).

After a successful save, the UI clears its local overrides and the undo
stack, and reloads the draft overview — "Save Draft" is a checkpoint, not
an exit from edit mode.

## Validation and publishing

Clicking **Publish**:

1. Saves the draft first if there are unsaved local changes.
2. Calls `LayoutValidationService.validateLayoutForPublish(layoutId)`,
   which returns a list of `{ severity: ERROR|WARNING|INFO, code, message
   }` issues — duplicate/orphan bindings, missing locations, rack overlap,
   a missing background file, an uncalibrated background, etc.
3. Shows every issue in a modal. If any issue is `ERROR`-severity, the
   **Publish** button inside the modal stays disabled until it's fixed;
   `WARNING`/`INFO` issues are informational and don't block publishing.
4. Confirming publish calls `WarehouseMapVersionService.publishDraft
   (warehouseId, opts)`, which re-validates server-side (defense in depth —
   never trust the client-side gate alone), and if it still passes:
   - Snapshots the current `PUBLISHED` layout (if any) into
     `warehouse_map_layout_versions` as an immutable `ARCHIVED` row.
   - Marks that old layout row `ARCHIVED` too.
   - Promotes the draft row itself to `PUBLISHED` (bumping `version`).
5. On success, edit mode exits and the browse-mode overview reloads —
   browse mode now shows exactly what was in the draft.

## Cancelling

**Cancel** discards all local (unsaved) overrides and ends the edit
session, but **does not delete the draft row** — a partially-edited draft
survives so you can resume it later. Use `deleteDraft` (available on
`WarehouseMapVersionService`, not yet wired to a dedicated UI button in
this stage) if you want to discard the draft itself, not just local edits.

## Calibration

The calibration dialog stores a real-world scale as two canvas points plus
a known real-world distance in meters
(`computeUnitsPerMeter(pointA, pointB, realDistanceMeters)` →
`units_per_meter`). Points can be typed directly or picked by clicking the
canvas ("Pick on map" puts the canvas into a one-shot pick mode). Applying
calibration immediately calls `saveDraft` (there's no lighter-weight
partial endpoint for calibration, unlike background transforms) and, once
`units_per_meter` is set, a scale bar appears over the canvas in both edit
and browse mode.

## Known limitations

- The property panel only edits one rack at a time; multi-select is
  limited to move/rotate/lock, not bulk metadata edits.
- "Save Draft" always re-sends the *entire* blocks/bindings array — fine at
  the scale this app targets, but not a granular diff-based save.
