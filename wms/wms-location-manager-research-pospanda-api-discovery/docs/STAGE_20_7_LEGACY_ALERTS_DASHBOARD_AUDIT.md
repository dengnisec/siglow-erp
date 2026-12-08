# Legacy Alerts & Dashboard Audit — Stage 20.7

Search terms: alert, warning, notification, dashboard, kpi, inventory risk, stock risk, low stock, out of stock, excess stock, expiry alert, operations dashboard, warehouse performance.

## Findings

| Area | Location | Verdict |
|------|----------|---------|
| Audit Anomalies | `audit_anomalies` + InventoryAuditAnomalyService | **Keep for data/system integrity.** Do not dump business stock risks here. |
| ABC structure alerts | `inventory_structure_alerts` | Run-scoped analysis alerts. Reuse as evidence inputs; do not replace with duplicate ABC engine. |
| Per-stage dashboards | Aging / ABC / Putaway / Picking / CycleCount / Replenishment / MapOps pages | Keep; Ops Center aggregates via read APIs. |
| Occupancy LOW_STOCK | `src/shared/occupancy.ts` reserved, unused | Do not revive as parallel alert store. |
| Map ops exceptions | `warehouse_map_ops_exceptions` | Spatial exception feed; map can overlay ops alerts separately. |
| Heatmap exceptions metric | WarehouseHeatmapService | Reuse for map linkage, not as sole alert system. |
| Notification bus | None (no email/SMS/WhatsApp) | Stage 20.7: in-app only; may set `notification_required` flag without sending. |
| WarehouseAuditService | Data-quality rules | Orthogonal to ops risk alerts. |

## Decision

```text
新建 operations_* 预警与运营域表
不复制 Audit Anomaly 体系
不把业务库存风险全部写入 audit_anomalies
不新建第二套 ABC / DOS / Replenishment Need 计算
复用各 Stage 正式服务与表
```
