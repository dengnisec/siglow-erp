# Stage 20.4 Completion Report — Warehouse Map & Operational Heatmaps

## Identity

| Field | Value |
|-------|--------|
| 项目路径 | `D:\\CursorProjects\\wms-location-manager` |
| 分支 | `feature/warehouse-map-20.4` |
| 起始 Commit | `4d1ecff7f711ab9da06440341dc328220bbb6bd4` |
| 功能 Commit | `e6a008697fdbed23d9a46cacd6696297cb7a5a46` |
| 最终 HEAD | `74e848d7e3c9ec6436a0190b3a7d48e3301827cc` |
| 工作区 | clean |

## Stage Scope Check

| Check | Result |
|-------|--------|
| 属于 WMS 仓库可视化与空间分析 | PASS |
| 复用 Warehouse / Zone / Aisle / Rack / Level / Location | PASS（017–019 floor map） |
| 复用 20.0 Aging / 20.1 ABC / 20.2 Putaway / 20.3 Picking | PASS（只读聚合） |
| 不做 ERP / Carrier / Packing / 财务 / 采购 / 销售 | PASS |
| 不修改正式库存 / 不自动移库 | PASS |
| 不开始 Stage 20.5 | PASS |

## Readiness / Legacy Audit

见 `docs/stage-20.4-warehouse-map-readiness.md`、`docs/stage-20.4-legacy-warehouse-map-audit.md`。

**复用：** `warehouse_map_layouts` / `layout_versions` / `blocks` / `bindings` + VersionService（Draft/Publish）。  
**新增：** Heatmap Run/Cell 绑定已发布地图 content hash，不建平行地图体系。

## Migration

`038_warehouse_map_heatmaps`

- `warehouse_heatmap_runs` / `warehouse_heatmap_cells`
- `warehouse_spatial_snapshots`
- `warehouse_map_ops_exceptions` / `warehouse_map_ops_events`

## Deliverables

| Topic | Status |
|-------|--------|
| Map Version / Draft / Publish | 复用既有 Floor Map VersionService |
| Map Entity / Binding | 复用 blocks + location bindings |
| 坐标体系 | 显示坐标在 blocks；逻辑坐标在 locations |
| 占用率 / 容量利用率 | Yes；未知容量 ≠ 0%/100% |
| Heatmap 指标 | 占用、容量、库存、可用、Reserved、价值、库龄、ABC、拣货、上架、拥堵、异常、盘点预留 |
| Heatmap Run / Cell | Yes；input_hash + map_content_hash |
| 归一化 | absolute_thresholds / percentile |
| 空值 | zero / unknown / no_activity / no_capacity / no_cost / unmapped |
| 图例 | 集中 `HEATMAP_LEGENDS` |
| SKU 定位 | Yes |
| 库位详情 | Yes |
| 路径可视化 | 只读 route preview（estimated） |
| 拥堵 | **estimated**（非实时人员定位） |
| 盘点差异 | 接口预留 `count_variance` = No Data |
| 导出 | CSV / TSV（公式注入防护） |
| UI 仓库地图 / Mappa del magazzino | Yes |
| IPC `wms:warehouse-map:*` | Yes |
| 权限 | Main `assertWarehouseMapPermission` |
| 国际化 | zh-CN / it-IT |

## Boundary confirmations

| Question | Answer |
|----------|--------|
| 是否修改 on_hand | **No** |
| 是否修改 revision | **No** |
| 是否新增 Inventory Transaction | **No** |
| 是否修改 Reservation / Allocation / Picking / Shipment | **No** |
| 是否自动移动库存 | **No** |
| 是否包含 ERP / Carrier / Packing | **No** |
| 是否开始 Stage 20.5 | **No** |

## Tests / gates

| Gate | Result |
|------|--------|
| `tests/warehouseMapOps.test.ts` | 14 passed |
| full `npm test` | 92 files / **881** tests PASS |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS（038 applied） |
| build | PASS |
| 自动测试数量 | 881 |

## Git Hash

| Role | Hash |
|------|------|
| Stage 20.3 baseline / 起始 | `4d1ecff7f711ab9da06440341dc328220bbb6bd4` |
| 功能 Commit | `e6a008697fdbed23d9a46cacd6696297cb7a5a46` |
| 最终 HEAD | `74e848d7e3c9ec6436a0190b3a7d48e3301827cc` |

## Known limits

- 几何 Draft/Publish/编辑仍在既有「仓库总览」PIN 流程；本阶段 Ops UI 侧重热力与定位
- 拥堵为 estimated；非 RTLS
- 百万级 p95 未跑专用 perf harness
- 盘点差异完整流程留给 Stage 20.5
- PNG 地图快照复用既有 floor-map export；Ops CSV/TSV 已交付

## Manual acceptance

对照 Stage 简报 §四十八关键项：Draft/Publish 复用、Heatmap 多指标、未知容量、库龄/ABC/拣货/上架、拥堵估算、SKU 定位、库位详情、CSV 导出、中意文、库存边界、无 ERP/Carrier/Packing、未开始 20.5。
