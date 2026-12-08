# Stage 20.7 Operations Dashboard Readiness Report

Baseline: `a934423bad3df297d52a554fdaf470b589ccee67` (Stage 20.6 PASS)

| # | Capability | Status | Notes |
|---|------------|--------|-------|
| 1 | Inventory Relation | Ready | `product_locations` |
| 2 | Inventory Transaction | Ready | read-only for accuracy KPIs |
| 3 | Inventory Revision | Ready | conflict/adjustment rates |
| 4 | Aging Layer | Ready | Stage 20.0 `inventory_aging_layers` |
| 5 | Expiry | Ready | layer/product expiry fields |
| 6 | Slow Moving Rules | Ready | aging slow-moving rules |
| 7 | ABC / XYZ | Ready | Stage 20.1 classifications |
| 8 | Turnover | Ready | ABC metrics / DOS |
| 9 | Days of Supply | Ready | reuse ABC / replenishment policy DOS — do not reinvent |
| 10 | Current Available | Ready | AvailabilityService + on_hand − reserved |
| 11 | Reservation | Ready | `inventory_reservations` |
| 12 | Picking Task | Ready | Stage 20.3 tasks / wave |
| 13 | Short Pick | Ready | picking exceptions / short quantities |
| 14 | Dynamic Reallocation | Ready | Stage 19.x / 20.3 links |
| 15 | Putaway Task | Ready | Stage 20.2 |
| 16 | Putaway Exceptions | Ready | putaway_exceptions |
| 17 | Cycle Count Plan/Task/Variance | Ready | Stage 20.5 formal tables (not map placeholder) |
| 18 | Replenishment Suggestion/Task | Ready | Stage 20.6 |
| 19 | Location Capacity | Ready | LocationCapacityService |
| 20 | Warehouse Map | Ready | Stage 20.4 layouts/bindings |
| 21 | Heatmap | Ready | WarehouseHeatmapService |
| 22 | Audit Anomaly | Ready | **distinct** from Operations Alert |
| 23 | Existing Alerts | Partial | ABC `inventory_structure_alerts` (run-scoped); occupancy LOW_STOCK unused |
| 24 | Existing Dashboard | Partial | per-stage dashboards only — no unified ops center |
| 25 | Existing Notification model | None | only `INVENTORY_CHANGED` push; in-app alerts only this stage |
| 26 | Assignment / owner model | Soft | operator identifier string (no HR/team model) |
| 27 | Severity model | Partial | audit_anomalies severity; ops needs own critical/error/warning/info |
| 28 | Status model | Partial | anomaly status; ops needs open→…→closed lifecycle |
| 29 | Permissions | Ready pattern | soft role assert*Permission on Main |
| 30 | CSV / XLSX export | Ready pattern | CycleCountExportService ExcelJS Main write |
| 31 | Performance snapshots | Partial | per-domain metrics tables; need ops metric snapshots |
| 32 | Historical metric tables | Partial | need `operations_metric_snapshots` |
| 33 | Warehouse timezone | Ready | default Europe/Rome via abcTime |
| 34 | Multi-warehouse permissions | Soft | warehouse_id filter + role; no cross-warehouse for operators |
| 35 | IPC security | Ready | IpcChannels whitelist + Main assert |

## Gap to close in 20.7

- Unified Operations Alert engine (dedupe key, policy versions, preview/commit)
- Operations KPI + trend snapshots
- Recommendations with navigation only
- Ops Dashboard UI + permissions + Main-owned export
- Clear separation: Audit Anomaly ≠ Operations Alert
