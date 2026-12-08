# 数据流图（第一阶段基线 + 第二阶段当前实现）

## 已实现数据路径

```text
第一阶段：
PDA -> WMS 本地业务记录 -> SQLite outbox（离线保留/自动重试）
    -> POST /api/v1/integrations/wms/count-uploads/
    -> ERP WmsOfflineUpload（不可变盘点证据）

第二阶段：
PI Supabase 数据（商品快照、需求、PI、PI 行、海运柜、海运行）
    -> PI erpWorkbenchSync 构造器（必须显式提供 ERP IDs、供应商 SKU 的 Supplier ID 和 productCode 类型）
    -> POST /api/v1/integrations/pi/workbench-sync/
    -> PISyncPermission（仅超级管理员、ERP Administrators、ERP Purchasing）
    -> 从来源字段提取标识并校验 ExternalProductIdentifier
    -> ERP PIWorkbenchRecord + revision（集成台账/审计快照）
       ├─ product_id -> catalog.Product
       ├─ supplier_id -> catalog.Supplier
       ├─ purchase_order_line_id -> purchasing.PurchaseOrderLine
       ├─ inbound_shipment_id -> purchasing.InboundShipment
       ├─ inbound_shipment_line_id -> purchasing.InboundShipmentLine
       └─ matched_pi_lines -> 已同步 PI 明细记录
```

商品别名维护：ERP `ExternalProductIdentifier` 以类型、值及（供应商货号所需的）Supplier ID 显式关联 `catalog.Product`，支持旧 SKU、旧 EAN、供应商货号。API `/api/v1/product-identifiers/` 提供管理入口。主商品名称不参与查找。PI 同步由 `erpProductId` 直接取正式 ERP Product ID；错误或缺失时拒绝该批。

PI 同步按 `(entity, source_id)` 幂等更新。相同内容重放不增加源记录；变更保留上一版本快照。服务端从 PI 实际记录字段提取 SKU、supplierProductNo、海运行 artNo/barcode，并精确匹配 `ExternalProductIdentifier` 到 `erpProductId`；声明的标识类型/值必须与源记录吻合。PI `productCode` 可代表产品编号、型号或条码，必须在 PI 构造器中显式分类为 `legacy_sku` 或 `legacy_ean`，不猜测。供应商 SKU 必须匹配 PI 父单据 Supplier ID 和 Product ID；缺失、冲突或歧义均拒绝。

采购行关联需商品相同且供应商一致；海运/收货行需商品相同，海运柜与其明细必须引用同一 ERP shipment。若柜头已有明细指向收货单，不能直接把柜头改指另一张收货单；应先处理明细关联。PI 与海运行使用稳定 source ID 关联。接口批次在单个数据库事务中提交，任何一条无效则整批回滚。

## 业务链路状态

| 业务对象/连接 | 当前实际情况 | 状态 |
|---|---|---|
| ERP 商品 ↔ 旧 SKU/旧 EAN/供应商货号 | 新建精确 ExternalProductIdentifier 关系表与管理 API | 已有数据层；历史映射导入/UI待做 |
| PI 需求 ↔ ERP Product | 显式 ERP Product ID + 来源 SKU/EAN 外部标识验证 | API/构造器支持；productCode 类型必须显式映射，UI待做 |
| PI 头 ↔ ERP Supplier | 同步记录要求显式 ERP Supplier ID；只有管理员/采购角色可同步 | API完成，PI UI 映射待做 |
| PI 明细 ↔ PI 头 | 通过 exact `parentId` -> ERP PI source record | API完成 |
| PI 明细 ↔ ERP Product/采购行 | 显式 product/PO-line ID，外部 SKU/EAN/供应商 SKU 精确验证，校验同产品/同供应商 | API完成（仅集成台账，不改变采购单） |
| 海运柜 ↔ ERP inbound shipment | 可显式传 `erpInboundShipmentId` | API完成（仅关系，不创建 ERP shipment） |
| 海运明细 ↔ ERP inbound line/Product | 显式传 ERP 收货行 ID；与商品及柜头 inbound ID 必须一致 | API完成（仅关系，不创建收货/入账） |
| 海运行 ↔ PI 明细 | 使用 PI 已确认的 matchedPiLineIds，校验商品 ID | API完成 |
| ERP采购→正式供应商 PI/PI行 | PI snapshot 未转换成原生审批业务单据 | 未实现 |
| 海运→收货→ERP正式库存 | PI snapshot/WMS scan 尚未驱动 ERP 正式库存账 | 未实现 |
| WMS收货/上架/移库/盘点/拣货/出库 | 仅本地 WMS；第一阶段只上传盘点证据 | 未实现统一库存事件过账 |
| ERP销售→WMS拣货→发货→财务 | 尚无贯通的跨系统交易 ID/事件处理 | 未实现 |

## 本轮边界

- `PISyncPermission` 与 WMS PDA 权限分离；普通 ERP Warehouse 角色不能调用 PI 采购数据同步端点。
- 数据库并发幂等测试只在 PostgreSQL 上运行；当前 SQLite 测试环境跳过了并发用例，未证明云端 PostgreSQL 并发行为。
- PI 工作台同步 UI、快照转正式采购/收货单据、真实云端和 WMS 正式库存过账仍未实现。

## 重要边界

ERP 的 `PIWorkbenchRecord` 是带来源 ID、强外键和版本快照的集成台账，不是正式采购、海运或收货凭证。WMS 收件台账也不自动增加 ERP 库存。没有正式业务过账，就不会重复计算海运数量或重复入库；库存仍未跨系统统一，禁止把此阶段标记为闭环完成。

## 2026-12-08 全链路审计确认

- 当前 PI→ERP 端点 `/api/v1/integrations/pi/workbench-sync/` 在 PI `src/services/erpWorkbenchSync.ts` 有构造器/客户端，但页面未调用；数据只落 `PIWorkbenchRecord`/revision。还没有 PI→正式采购单/供应商 PI 的接口。
- 当前 WMS→ERP 端点 `/api/v1/integrations/wms/count-uploads/` 只写 `WmsOfflineUpload`。WMS outbox 的重试有效，但对象是盘点上传证据，不是收货、上架、移库、拣货或出库过账。
- WMS `inbound_orders`、`outbound_orders`、`inventory_transactions` 与 ERP `InboundReceipt`、`DeliveryNote`、`StockMovement` 存在于不同数据库，当前没有共同主外键或事务。
- ERP 本身已有 PO→InboundShipment/Receipt→StockMovement 及 SalesOrder→ERP Picking/DeliveryNote 等模块；这只代表 ERP 内部流程能力，尚未连接 PI/WMS 原生流程。
- 认证主体仍分别是 Django groups、Supabase Auth/profiles/RLS、WMS `wms_users`。统一登录、共同审计用户和跨系统撤权未实现。
- 真实代码证据和逐项状态见 `docs/PI_ERP_WMS_INTEGRATION_AUDIT.md`；字段/主外键及错误处理映射见 `docs/PI_ERP_WMS_INTEGRATION_MATRIX.md`；实施门禁见 `docs/PI_ERP_WMS_IMPLEMENTATION_ROADMAP.md`。
