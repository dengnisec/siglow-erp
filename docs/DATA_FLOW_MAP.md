# 数据流图（第一阶段基线 + 第二阶段当前实现）

## 已实现数据路径

```text
第一阶段：
PDA -> WMS 本地业务记录 -> SQLite outbox（离线保留/自动重试）
    -> POST /api/v1/integrations/wms/count-uploads/
    -> ERP WmsOfflineUpload（不可变盘点证据）

第二阶段：
PI Supabase 数据（商品快照、需求、PI、PI 行、海运柜、海运行）
    -> PI erpWorkbenchSync 映射构造器（必须显式提供 ERP IDs）
    -> POST /api/v1/integrations/pi/workbench-sync/
    -> ERP PIWorkbenchRecord + revision（集成台账/审计快照）
       ├─ product_id -> catalog.Product
       ├─ supplier_id -> catalog.Supplier
       ├─ purchase_order_line_id -> purchasing.PurchaseOrderLine
       ├─ inbound_shipment_id -> purchasing.InboundShipment
       ├─ inbound_shipment_line_id -> purchasing.InboundShipmentLine
       └─ matched_pi_lines -> 已同步 PI 明细记录
```

商品别名维护：ERP `ExternalProductIdentifier` 以类型、值及（供应商货号所需的）Supplier ID 显式关联 `catalog.Product`，支持旧 SKU、旧 EAN、供应商货号。API `/api/v1/product-identifiers/` 提供管理入口。主商品名称不参与查找。PI 同步由 `erpProductId` 直接取正式 ERP Product ID；错误或缺失时拒绝该批。

PI 同步按 `(entity, source_id)` 幂等更新。相同内容重放不增加源记录；变更保留上一版本快照。采购行关联需商品相同且供应商一致；海运/收货行需商品相同，海运柜与其明细需引用同一 ERP shipment。PI 与海运行使用稳定 source ID 关联。

## 业务链路状态

| 业务对象/连接 | 当前实际情况 | 状态 |
|---|---|---|
| ERP 商品 ↔ 旧 SKU/旧 EAN/供应商货号 | 新建精确 ExternalProductIdentifier 关系表与管理 API | 已有数据层；历史映射导入/UI待做 |
| PI 需求 ↔ ERP Product | 同步记录要求显式 ERP Product ID | API/PI 构造器完成，PI UI 映射待做 |
| PI 头 ↔ ERP Supplier | 同步记录要求显式 ERP Supplier ID | API完成，PI UI 映射待做 |
| PI 明细 ↔ PI 头 | 通过 exact `parentId` -> ERP PI source record | API完成 |
| PI 明细 ↔ ERP Product/采购行 | 显式 product/PO-line ID，校验同产品/同供应商 | API完成（仅集成台账，不改变采购单） |
| 海运柜 ↔ ERP inbound shipment | 可显式传 `erpInboundShipmentId` | API完成（仅关系，不创建 ERP shipment） |
| 海运明细 ↔ ERP inbound line/Product | 可显式传 ERP 收货行 ID并校验商品/柜号 | API完成（仅关系，不创建收货/入账） |
| 海运行 ↔ PI 明细 | 使用 PI 已确认的 matchedPiLineIds，校验商品 ID | API完成 |
| ERP采购→正式供应商 PI/PI行 | PI snapshot 未转换成原生审批业务单据 | 未实现 |
| 海运→收货→ERP正式库存 | PI snapshot/WMS scan 尚未驱动 ERP 正式库存账 | 未实现 |
| WMS收货/上架/移库/盘点/拣货/出库 | 仅本地 WMS；第一阶段只上传盘点证据 | 未实现统一库存事件过账 |
| ERP销售→WMS拣货→发货→财务 | 尚无贯通的跨系统交易 ID/事件处理 | 未实现 |

## 重要边界

ERP 的 `PIWorkbenchRecord` 是带来源 ID、强外键和版本快照的集成台账，不是正式采购、海运或收货凭证。WMS 收件台账也不自动增加 ERP 库存。没有正式业务过账，就不会重复计算海运数量或重复入库；库存仍未跨系统统一，禁止把此阶段标记为闭环完成。
