# WMS Location Manager

Desktop warehouse location module — **Electron + React + TypeScript + SQLite**.

## Stage 17.3 (current, 0.3.0)

Layout diff, multi-select batch edit, PNG/PDF export options, combined
backup/restore, and a read-only stocktake overlay on top of Stage 17.2:

- Draft vs published / version-vs-version diff viewer with CSV export;
  publish preview shows diff summary and high-risk confirmation (publishing
  never deletes real locations or inventory).
- Multi-select batch align / distribute / unify / auto-arrange (row,
  column, matrix, back-to-back) applied into the draft with one undo step.
- Export dialog: PNG scale 1/2/4 + legend/stats/background; PDF A4/A3
  landscape/portrait with optional multipage tiling; export templates table.
- Settings → combined ZIP backup (DB + background images) and PIN-gated
  restore with pre-restore safety copy.
- Occupancy ↔ stocktake layer toggle with side list of counting/diff cells.

See `docs/WAREHOUSE_MAP_DIFF.md`, `docs/WAREHOUSE_MAP_BATCH_EDIT.md`,
`docs/WAREHOUSE_MAP_EXPORT.md`, `docs/WAREHOUSE_MAP_LAYERS.md`, and
`docs/WAREHOUSE_MAP_BACKUP.md`.

## Stage 17.2

Draft/publish editing workflow, background images, and version history on
top of the Stage 17.1 floor overview:

- PIN-gated edit mode (scrypt-hashed PIN in `app_settings`, 30-minute
  in-memory sessions, 5-failures/15-minute rate limit) — browsing the
  published layout never requires a PIN.
- Background reference images (PNG/JPEG/WebP, max 50MB, deduplicated by
  hash) with opacity/lock/visible/fit/reset controls, and two-point
  calibration to derive a scale bar.
- Draft/publish/version-history workflow: edits only ever touch a `DRAFT`
  layout row; publishing validates the draft (blocking on `ERROR`-severity
  issues), archives the previous `PUBLISHED` layout as an immutable
  snapshot, and promotes the draft. Any archived version can be restored
  into a fresh draft — history is never overwritten.
- Rack property panel (x/y/width/height/rotation, aisle direction, label
  position) and a 50-step undo/redo stack in edit mode.
- PNG export (client-side SVG rasterization, no native canvas dependency in
  the main process).
- Settings → About panel showing the running app/schema build info.

See `docs/WAREHOUSE_MAP_BACKGROUND.md`, `docs/WAREHOUSE_MAP_EDITING.md`,
`docs/WAREHOUSE_MAP_VERSIONING.md`, `docs/WAREHOUSE_MAP_PERMISSION.md`, and
`docs/WAREHOUSE_MAP_BACKUP.md`.

## Stage 17.1

- Warehouse floor overview: SVG floor plan of an entire warehouse, nav entry
  "仓库总览" (`WarehouseFloorMapPage`) — separate from the existing zone
  shelf grid ("货位地图", `WarehouseMapPage`).
- Auto-generate a layout from existing `locations` (one rack block per
  aisle/zone), preview before saving, edit block position/rotation/lock,
  click a rack or a cell to drill into its detail.
- Status colors (empty/occupied/disabled/counting/warning) computed from
  `locations` + `product_locations` + `stocktake_items`; layout geometry
  lives only in the new `warehouse_map_*` tables and never touches
  inventory. See `docs/WAREHOUSE_MAP.md` and
  `docs/WAREHOUSE_MAP_LAYOUT_GUIDE.md`.

## Stage 5

- Global product search (Reference / Barcode / Name)
- Debounced IPC search with race protection
- Locate on map: warehouse → aisle → zone → highlight → detail
- No fixed `setTimeout` navigation delays

## Stage 4

- Warehouse Map UI driven by `locations` + `product_locations`
- Secure Electron IPC
- Aggregated zone queries (no N+1)

## Scripts

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run migrate:check
npm run seed:demo
npm run build
npm run rebuild:electron   # before desktop
npm run dev:desktop
npm run rebuild:node       # before Node tests after electron rebuild
npm run dist               # Windows installer + portable (output: release/)
```

### Desktop packaging (Windows)

```bash
npm run dist
```

产物（`release/`，已 gitignore）：

- `SIGLOW-WMS-0.1.0-win-x64.exe` — NSIS 安装包（可选目录）
- `SIGLOW-WMS-0.1.0-portable-x64.exe` — 便携版

正式库路径：安装后为 `%APPDATA%\SIGLOW WMS\wms.sqlite`（开发态仍用项目 `data/wms-dev.sqlite`）。

当前未配置代码签名证书，Windows 可能提示 SmartScreen；可用默认 Electron 图标。

## Stage scope

Do not implement scan, check report, or print until later stages are confirmed.
