# Floor Overview Layout Guide

How to generate, save, and edit a warehouse floor layout from the
"仓库总览" page.

## 1. Generate a layout

1. Pick a warehouse from the toolbar.
2. Click **生成布局 / Genera layout**.
3. Choose:
   - **排列方向 / Orientamento** — `horizontal` lays racks out left→right by
     aisle number, top→bottom by zone; `vertical` swaps the two axes.
   - **通道间距 / Spaziatura corsie** (`aisleGap`) — canvas units between
     aisle bands.
   - **货架间距 / Spaziatura scaffali** (`zoneGap`) — canvas units between
     rack blocks inside the same aisle.
   - **单元格宽度/高度 / Larghezza/Altezza cella** — size of one cell
     (one `position` column × one `level` row) inside a rack.
   - **布局名称 / Nome layout** — optional; defaults to an auto-generated
     name.
4. Click **预览 / Anteprima**. This calls the generator only — nothing is
   written to the database yet. The dialog shows how many rack blocks and
   location bindings would be created.
5. Click **保存布局 / Salva layout** to persist it. Saving deactivates the
   previously active layout for that warehouse (if any) and activates the
   new one; the old layout's rows are not deleted, only marked inactive.

Regenerating is safe to repeat: each save is a new, independent layout row,
so you can try a few parameter combinations and keep whichever renders best.

## 2. How locations map onto the grid

- One rack block per `(aisle, zone)` pair found in `locations`.
- Inside a rack, `local_row` = `level`, `local_column` = `position`,
  exactly as stored on the location row (no re-numbering or code parsing).
- A location with no `product_locations` rows (or `SUM(quantity) = 0`) is
  `empty`; `SUM(quantity) > 0` is `occupied`.
- `status = inactive|blocked` is always `disabled`, regardless of stock.
- A location referenced by an in-progress stocktake (`stocktake_items` under
  an order with status `counting`) shows as `counting` unless it is
  disabled.
- Locations added after the layout was generated are not automatically
  placed — regenerate (or manually add a block/binding) to include them.

## 3. Editing an existing layout (Stage 17.2: draft workflow)

> As of Stage 17.2, "editing" no longer writes directly to the layout you
> see in browse mode. Full details: `docs/WAREHOUSE_MAP_EDITING.md`.

1. Click **编辑布局 / Modifica layout**. The first time, you'll be asked to
   set an admin PIN (`docs/WAREHOUSE_MAP_PERMISSION.md`); afterwards you'll
   be asked to enter it. This opens (or resumes) a `DRAFT` copy of the
   layout — the published layout everyone else sees is untouched.
2. Drag a rack block to reposition it (shift-click to select several at
   once). A locked block cannot be dragged. With one rack selected, the
   property panel lets you edit `x/y/width/height/rotation` and aisle
   direction metadata directly; **旋转 / Ruota** and **锁定/解锁 /
   Blocca/Sblocca** work on the whole multi-selection.
3. Click **保存编辑 / Salva modifiche** to checkpoint the draft (you stay in
   edit mode), or **取消编辑 / Annulla modifiche** to discard unsaved local
   changes and end the edit session — cancel never calls the save IPC.
4. Click **发布 / Pubblica** to validate and publish the draft to browse
   mode. Any `ERROR`-severity validation issue (including rack overlap)
   blocks publishing until fixed; `WARNING`/`INFO` issues are shown but
   don't block it.
5. Undo/redo (`Ctrl+Z` / `Ctrl+Y`) covers block moves, rotation, lock, and
   metadata changes made since the draft was opened or last saved.

Editing a draft only ever touches that draft's own
`warehouse_map_blocks`/`warehouse_map_location_bindings` rows. It never
changes which locations are bound to which cells beyond what you explicitly
edit, and never touches `locations` or stock data — and, crucially, never
touches the `PUBLISHED` layout row until you click Publish.

## 4. Deleting a layout

Deleting removes the layout's own rows in `warehouse_map_layouts`,
`warehouse_map_blocks`, and `warehouse_map_location_bindings` only. The
underlying `locations` and their stock are always left untouched — the
floor overview is a view/arrangement of existing data, not a source of
truth for it.
