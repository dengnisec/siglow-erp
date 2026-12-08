# Warehouse Map Diff (Stage 17.3)

Layout comparison for draft vs published, two archived versions, or any
`DiffRef` (`versionId` / `layoutId`). Diffing is **geometry and bindings
only** — inventory quantities and location rows are never modified.

## What is compared

`WarehouseMapDiffService` normalizes two snapshots (`{ layout, blocks,
bindings }`) and emits `FloorMapDiffChange` rows for:

- Block add / remove / move / resize / rotate / lock / label / direction
- Binding add / remove / change
- Background and calibration changes

Each change has a severity (`LOW|MEDIUM|HIGH`). Publish flows also expose a
rolled-up `FloorMapDiffSummary` and `PublishHighRiskFlags` (e.g. deleted
bound racks, large binding moves, high delete ratio).

## UI

- Toolbar **版本对比** opens draft vs published when a warehouse is selected.
- Version history: **与已发布对比** on a row, or select two versions and
  **对比所选两个版本**.
- `WarehouseFloorMapDiffViewer` is list-based (side-by-side / overlay /
  diff-only tabs), with type filter, summary counts, CSV export, and click
  to focus a block on the canvas.
- Publish preview shows the summary + high-risk confirm before promoting a
  draft. Publishing does **not** delete real locations or inventory.

## IPC

- `wms:floor-map:diff-versions`
- `wms:floor-map:diff-draft-published`
- `wms:floor-map:diff-export-csv`
- `wms:floor-map:publish-preview` (issues + diffSummary + highRisk)

See also `docs/WAREHOUSE_MAP_VERSIONING.md` and `docs/WAREHOUSE_MAP_EDITING.md`.
