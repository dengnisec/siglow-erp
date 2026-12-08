# 数据流图（第一阶段）

## 业务关联

| 数据/操作 | 当前正式数据所有者 | 已实现关联 | 状态 |
|---|---|---|---|
| 商品/SKU/EAN/旧货号/供应商货号 | ERP `catalog.Product`，WMS `products`，PI Supabase `products` | 无统一 ID 映射 | 未实现 |
| 采购单/采购明细 | ERP `purchasing.PurchaseOrder/Line` | PI、WMS 没有正式关联 | 未实现 |
| PI/PI 明细/需求 | PI Supabase | PI 原生五步与原算法 | ERP 同步未实现 |
| 海运柜/海运明细 | PI Supabase；ERP 有 `InboundShipment/Line` | 尚无稳定来源关联 | 未实现 |
| 收货/上架/移库 | ERP 与 WMS 各有本地执行模型 | WMS 收件接口未联动 ERP 入库账 | 未实现 |
| 盘点扫描 | WMS 本地 PDA 会话 | 本地 outbox → ERP `WmsOfflineUpload` 幂等收件 | 已实现“证据收件”，未过账 |
| 正式库存账 | ERP `StockMovement` /库存计数流程 | WMS 上传未自动写账 | 当前 ERP 库存仍由 ERP 业务流程维护 |
| 销售/拣货/发货/财务 | ERP 原有销售、库存、履约、财务模型 | WMS 执行事件未统一回传 | 未实现 |

## 当前接口

```text
PDA 扫码
  -> WMS 本地 SQLite 业务记录
  -> wms_cloud_sync_outbox（离线持久化/重试）
  -> POST /api/v1/integrations/wms/count-uploads/
  -> ERP WmsOfflineUpload（不可变接收证据）
```

WMS 上传 ID 唯一；完全相同的重试返回 duplicate，复用同 ID 但内容变化返回冲突。上传保存条码、数量整数值和小数位数。收件后没有自动调库存，也没有自动合并成 ERP 盘点单。

## 未实现接口

```text
ERP 商品主数据 -> WMS/PI 稳定 ERP 商品 ID
ERP 采购单行 <-> PI 明细
ERP InboundShipment/Line <-> PI 海运柜/海运明细
WMS 收货/上架/移库/盘点调整 -> ERP StockMovement/InventoryCount
ERP 销售订单 -> WMS 拣货任务 -> ERP 发货/库存扣账
PI/采购/海运/收货 -> ERP 财务应付、运费与成本分摊
```

关联必须使用稳定 ID。不能以商品名模糊匹配，不允许重复计算运输数量或重复入库。第一阶段当前仅解决盘点扫描的幂等证据传输。
