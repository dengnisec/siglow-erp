# Warehouse Map Batch Edit (Stage 17.3)

Multi-select geometry helpers for edit mode. All operations are **pure
previews** — nothing is written until the UI applies the result into the
draft block map and the user saves / publishes the draft.

## Operations

Batch (`floorMapBatchPreview`):

- Align left / right / top / bottom (and center H/V)
- Distribute horizontal / vertical (needs ≥ 3 blocks)
- Unify width / height / rotation

Auto-arrange (`floorMapAutoArrangePreview`):

- Row / column / matrix / back-to-back
- Options: `gap`, optional `startX` / `startY`, `columns` (matrix)

## UI

When edit mode is on and two or more racks are multi-selected,
`WarehouseFloorMapBatchToolbar` appears under the background toolbar.
Applying a preview:

1. Pushes one undo history entry
2. Updates `draftBlocks` from `BatchEditResult[]`

Guides (`warehouse_map_guides`) are persisted separately via
`floorMapGuidesList` / `floorMapGuidesSave` (session required to save).

## Important

Batch edit never touches `locations`, `product_locations`, or inventory
transactions — only draft layout geometry.
