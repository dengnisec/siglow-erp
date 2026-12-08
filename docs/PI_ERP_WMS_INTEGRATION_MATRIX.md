# PI / ERP / WMS 业务数据映射矩阵

基准：`delivery/phase2-business-data` @ `0935900fe703867fa6416f0b237004c3e5a90399`。本矩阵描述当前事实与目标接口，状态列为“已实现”仅指当前代码，不代表端到端生产验证。

| 业务环节/来源 | 当前目标系统与映射 | 主键/外键 | 方向与当前接口 | 当前错误处理/重试 | 状态与缺口 |
|---|---|---|---|---|---|
| 商品主档（ERP） | `catalog.Product` | ERP `Product.id`；`sku` 唯一 | ERP API `/products/` | Django 校验、DB 约束 | ERP 内已实现；尚未成为 PI/WMS 共同 ID |
| 旧 SKU / EAN / 供应商货号 | `catalog.ExternalProductIdentifier` | FK Product；supplier_sku 另 FK Supplier；数据库条件唯一约束 | ERP `/product-identifiers/` 管理 | 唯一/类型约束拒绝冲突 | ERP 正式映射表已实现；缺全量人工映射导入与 PI UI |
| PI 产品/需求 | Supabase `products` / `demands` → ERP `PIWorkbenchRecord` | source `(entity,source_id)` 唯一；必填显式 `erpProductId`；标识精确 FK 校验 | PI 构造器→`POST /integrations/pi/workbench-sync/` | 单批 `transaction.atomic`；重复相同数据幂等、变更留 revision；没有自动重试 UI | API/构造器可用；UI 未调用；不是采购需求或采购订单 |
| PI Header | Supabase PI header → ERP `PIWorkbenchRecord(entity=pi)` | source ID；ERP `supplier_id` | 同上 | 父/供应商 ID 不存在则整批拒绝 | 仅快照；未转 `SupplierProformaInvoice`/采购订单 |
| PI Line | Supabase PI line → ERP snapshot | source ID、parent PI snapshot FK、Product FK；可选 PO line FK | 同上 | PO 行商品/供应商必须一致 | 数量/价格/币种等仅 JSON；未创建/更新正式采购行 |
| 海运柜头 | Supabase sea shipment → ERP snapshot，可选 `inbound_shipment_id` | source ID；可选 ERP `InboundShipment.id` | 同上 | 已链接明细跨 shipment 时拒绝重挂 | 只有引用校验，无海运柜创建或到港状态同步 |
| 海运明细 | Supabase sea line → ERP snapshot，可选 `inbound_shipment_line_id`、matched PI line 多对多 | source ID；ERP inbound line、product、PI lines | 同上 | 商品/柜/收货单关联不符时整批拒绝 | 快照关系已实现；箱号/INV/PL/数量不形成正式装箱/收货单据 |
| ERP 采购单/行 | ERP `PurchaseOrder`/`PurchaseOrderLine` | ERP PO id、Product FK、Supplier FK | ERP 内 API | ERP 状态/服务校验 | ERP 自身成熟流程；PI 无正式转单动作 |
| ERP 海运/收货 | `InboundShipment`/`InboundShipmentLine`、`InboundReceipt`/lines | inbound line 可 FK PO line、Product；receipt FK shipment/line | ERP 内收货服务 | 部分收货/shortage/damaged 字段与事务服务 | ERP 内实现；PI/WMS 尚未驱动 |
| WMS 本地商品/库存 | WMS SQLite `products`、`product_locations`、`inventory_transactions` | WMS 本地整数 ID | 仓库桌面/PDA 本地写库 | SQLite 事务、服务校验 | WMS 本地实现；无 ERP Product ID 的可靠跨库 FK |
| WMS PDA 盘点证据 | WMS `mobile_count_uploads` → outbox → ERP `WmsOfflineUpload` | WMS `upload_uuid` / ERP `source_upload_id` 唯一 | WMS POST `/integrations/wms/count-uploads/` | 本地 outbox 指数退避；相同 payload 200 duplicate；相同 ID 不同 payload 409 | API 已实现；只存证据，不更新 ERP 库存 |
| ERP 正式库存账 | ERP `StockMovement`/`InventoryCount` | ERP Product、location 外键；来源 reference/审计 | ERP 内服务如 `post_inventory_count` | DB 事务/反向 movement | ERP 正式账存在；WMS业务事件尚未统一过账 |
| ERP 销售订单 | `SalesOrder`/`SalesOrderLine` | ERP customer/product FK；订单 ID | ERP UI/API | ERP 本地状态校验 | ERP 内实现；没有生成 WMS outbound 的接口 |
| WMS 出库/拣货/发运 | WMS `outbound_orders`、任务、SQLite库存事务 | WMS 本地 order/product/location IDs | WMS 内 UI/PDA | 本地事务/操作审计 | WMS 自身实现；无 ERP 发货确认/库存扣减同步 |
| 财务应收/应付/付款 | ERP `finance`、invoice/payment/journal 模型 | ERP 业务外键及来源单据 | ERP 内 API | 角色审批、会计期间检查 | ERP 内多模块；PI/WMS未跨系统产生财务来源凭证 |
| 用户/角色 | ERP Django Group；PI Supabase `profiles`+RLS；WMS `wms_users` | 三种独立身份主键 | 当前无 SSO/SCIM/映射服务 | 各自本地认证 | 未统一，角色撤销和责任审计不跨系统 |

## 目标数据规则（实施约束）

1. ERP PostgreSQL 成为唯一业务系统记录和唯一正式库存账；WMS SQLite 保留离线执行缓存/事件 outbox，不允许成为第二套正式 ERP 库存。
2. PI 的 Supabase 业务 ID、WMS 本地 ID 只能作为 `source_system + source_id` 外部键；所有业务 FK 必须落 ERP ID，禁止按名称自动匹配。
3. 每个采购/收货/出库事件必须包含唯一来源事件 ID、原始来源单据 ID、ERP 目标单据/行 ID、操作者/设备和 payload hash；ERP 同一来源 ID 只可正式过账一次。
4. WMS 离线收货/出库用持久 outbox + sequence/revision + retry; 云端冲突进入可审核队列，不能静默覆盖库存。
5. PI 修改/取消仅能通过有版本号的变更/取消申请处理；已经确认或收货的采购/海运数据禁止覆盖，需走 ERP 审批与反向/补差单据。

## 当前端到端图

```text
PI Supabase ──(尚无 UI 的快照 API)──> ERP PIWorkbenchRecord
                                             └─ 尚未转采购/收货凭证
WMS SQLite ──(盘点回执 outbox)─────────────> ERP WmsOfflineUpload
      └─ WMS 本地入/出库账                  └─ 不过正式库存账
ERP PurchaseOrder → ERP InboundShipment/Receipt → ERP StockMovement
      (ERP 内链路)                                  ↑ 未接 WMS 事件
ERP SalesOrder → ERP Picking/DeliveryNote → ERP StockMovement / Finance
      (ERP 内链路)                       ↑ WMS 未接入
```
