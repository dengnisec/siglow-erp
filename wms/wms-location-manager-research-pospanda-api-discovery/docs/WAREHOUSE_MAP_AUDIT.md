# Stage 17.1 Pre-implementation Audit

Generated from real code / migrations (not assumed field names).

## 0. Packaged EXE smoke (Step 1)

| Check | Result |
|-------|--------|
| `release\win-unpacked\SIGLOW WMS.exe` start | **Alive** |
| `ERR_MODULE_NOT_FOUND` / jsdom | **None** |
| `dist-electron/main.js` contains jsdom | **No** |
| DB path | `%APPDATA%\wms-location-manager\wms.sqlite` |

jsdom fix (commit `bfbc711`) is verified on packaged build.

---

## 1–5. Warehouses / locations

### warehouses
`id, code, name, remark, created_at, updated_at`

### locations
`id, warehouse_id, aisle, zone, level, position, location_code, status, remark, created_at, updated_at`

| Concept | Field |
|---------|--------|
| Warehouse | `warehouse_id` |
| 排 / 通道 letter | `aisle` (TEXT, e.g. `A`) |
| 货架号 under aisle | `zone` (INTEGER) |
| 层 | `level` |
| 位 | `position` |
| Enabled | `status`: `active` / `inactive` / `blocked` |
| x/y/width/height | **none** |
| row / rack / bay columns | **none** |

### location_code rule (`src/db/locationCode.ts`)
```
{AISLE}-{ZONE:02}-{LEVEL:02}-{POSITION:02}
```
Example: `A-01-02-03` = aisle `A`, zone `1`, level `2`, position `3`.

## 6–8. Stock

`product_locations`: `product_id, location_id, quantity (>=0), batch_no, revision, …`  
Unique `(product_id, location_id, batch)`. **Multi-product per location: yes.**  
Occupied: `SUM(quantity) > 0`. Empty: sum `0`. Exception: inactive/blocked or invalid aggregates.

## 9–12. Existing UI / IPC / nav

- Zone shelf grid (DOM/CSS): `WarehouseMapPage`, `WarehouseMapGrid`, `LocationCell`
- Search: `ProductSearchService`, `WarehouseMapService`
- IPC: `wms:<domain>:<action>` in `src/shared/ipc.ts`
- Nav: local `AppPage` state in `App.tsx` (**no react-router**)
- Drawing today: **DOM/CSS grid**, not SVG/Canvas for map

## 13–15. Packaging / map tables

- Packaged EXE: OK (above)
- jsdom: fixed
- `warehouse_map_*` tables: **do not exist**
- Next migration id: **`017_*`** (016 = mobile device registry)

## Semantic mapping for auto-layout

| Map language | DB |
|--------------|-----|
| Aisle / 排 group | `locations.aisle` |
| Rack block | `(aisle, zone)` |
| Cells in rack | `(level, position)` |
