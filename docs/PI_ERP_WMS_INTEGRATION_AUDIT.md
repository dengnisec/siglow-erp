# PI + ERP + WMS 融合审计

审计基准：`delivery/phase2-business-data`，commit `0935900fe703867fa6416f0b237004c3e5a90399`（2026-12-08）。审计只读检查仓库源码与现有文档；未连接真实 Supabase、云端 PostgreSQL、PANDA、生产 ERP/WMS，也未改写历史业务数据。

## 结论

三个项目当前是同一仓库中的三个独立应用，不是同一套运行时或数据库。ERP 是 Django/DRF 中心应用；PI 是独立 React/Electron 工作台，业务库和用户权限位于 Supabase；WMS 是 Electron/React 桌面应用，使用本地 SQLite 和独立操作员账号。当前存在 PI→ERP 快照接口和 WMS→ERP 盘点上传回执，但没有把 PI 快照转成 ERP 正式采购单、没有把 WMS 收货/出库动作记入 ERP 正式库存账，也没有统一身份认证。

因此当前状态：**有数据接口与各自成熟业务模块；跨系统采购、库存、出库闭环未完成。**单元测试或接口可达不能作为业务闭环验收。

## 模块审计

### ERP

- **商品主数据：已实现（ERP 内）**。`erp/siglow-erp-offline-main/backend/catalog/models.py` 中 `Product` 是商品主表；`ExternalProductIdentifier` 将旧 SKU、旧 EAN、供应商 SKU 显式关联 Product/Supplier，数据库约束迁移位于 `backend/catalog/migrations/0021_externalproductidentifier_constraints.py`。SKU/EAN 不依赖名称模糊匹配。
- **采购、PI、海运、收货：部分实现（ERP 内）**。`backend/purchasing/models.py` 包含 `PurchaseOrder`/`PurchaseOrderLine`、`SupplierProformaInvoice`、`InboundShipment`/`InboundShipmentLine`/`InboundReceipt`/`InboundReceiptLine`。收货服务 `backend/purchasing/services.py:receive_inbound_shipment` 管理正式 ERP 收货；PI 快照目前不是这些采购凭证。
- **正式库存账：已实现（ERP 内）**。`backend/inventory/models.py` 的 `StockMovement`，及 `backend/inventory/services.py:post_inventory_count` 等服务负责 ERP 库存过账。ERP 销售、拣货、交货单也有各自模型/状态机。
- **API/权限：已实现（ERP 内）**。`backend/config/api_urls.py` 注册商品、采购、入库、销售、库存、拣货和财务端点；`accounts/permissions.py` 维护 ERP Administrators、Purchasing、Warehouse、Sales、Finance 等角色规则。
- **云配置：部分实现**。`config/settings_cloud.py` 支持 PostgreSQL 配置，但这不代表已有部署或多用户云端已验收。ERP 默认设置在未提供 `POSTGRES_HOST` 时使用本地 SQLite。

### PI 工作台

- **五步流程、Excel 和原计算：已实现（独立应用）**。`src/components/PiProcessNav.tsx` 定义基础数据、下单需求、PI 管理、海运出运、状态跟踪五步；原有导入/导出与计算代码仍在 `src/lib/`，本轮未修改这些逻辑。
- **数据与登录：独立运行**。`src/lib/supabaseClient.ts` 必须配置 Supabase URL/anon key；`src/db/supabaseDb.ts` 直接使用 Supabase 表/RPC。`supabase/migrations/20261015234000_supabase_workbench.sql` 定义 profiles、角色及 RLS。不能把 PI 角色视为 ERP 组权限。
- **PI→ERP 同步：仅库函数/API，未进 UI**。`src/services/erpWorkbenchSync.ts` 负责构造记录并 POST `/api/v1/integrations/pi/workbench-sync/`；源码搜索未发现 PI 页面/上下文调用该函数，因此没有用户可操作的映射配置和同步入口。
- **同步目标：只写集成快照**。`integrations/views.py:ingest_pi_workbench_records` 校验 ID 与 `ExternalProductIdentifier` 后写入 `PIWorkbenchRecord` 和版本记录。PI header/line 没有被转换为 `SupplierProformaInvoice`、`PurchaseOrder` 或采购行；数量、价格、币种、汇率、付款条件仍作为来源 JSON 数据保存，不是正式采购字段。
- **关系映射：部分实现**。同步 payload 可带 ERP Product/Supplier、PO line、Inbound shipment/line ID 和匹配 PI line ID，服务端校验关联一致性；关系存在于快照台账，不会自动创建业务单据或触发收货/库存。
- **修改/取消策略：未实现**。现有接口对同一 source ID 的修改保留版本快照，但没有 PI 取消、已审批采购订单变更/冲销或海运取消的正式工作流。

### WMS

- **成熟仓库功能：已实现（WMS 自己的 SQLite）**。源码含货位/库区/仓库地图、收货、上架、移库、盘点、库存事务、波次拣货、出库和 PDA 扫码等模块；相关代码见 `src/db/migrations/005_inbound.ts`、`007_outbound.ts`、`src/services/mobile/`、`src/services/picking/`、`src/services/shipment/`。这些记录仍保存在 WMS SQLite。
- **离线 PDA：本地可用；云同步部分实现**。`src/services/mobile/MobileCountUploadService.ts` 先处理 WMS 本地计数；`ErpCloudSyncService.ts` 将计数上传排入本地 outbox，联网后重试；`048_erp_cloud_sync_outbox.ts` 保存重试状态。该路径只传盘点证据，不是 ERP 库存调整过账。
- **ERP 入口：仅盘点收件回执**。ERP `ingest_wms_count_upload` 写 `WmsOfflineUpload`，upload ID 唯一，重复内容幂等、相同 ID 不同内容返回 409。回执不会创建 `StockMovement`、ERP `InventoryCount` 或正式库存变更。
- **收货/出库集成：未实现**。未发现 WMS 收货/上架、移库、销售订单导入、拣货确认或发货结果对应的 ERP API/回调；WMS 的 inbound/outbound SQLite 表与 ERP `InboundReceipt`/`DeliveryNote` 没有跨库外键或同步协议。
- **POSPANDA：研究/适配器，不等于 ERP 闭环**。WMS `tools/pospanda-probe` 与导入适配代码属于 POSPANDA 发现/批量导入用途，不构成 SIGLOW ERP 正式采购或库存对账接口。

### 身份、权限、数据库与审计

- **统一登录：未实现**。ERP Django 用户/组、PI Supabase Auth + `profiles`、WMS `wms_users`（`045_user_auth.ts`）三套身份源互不联邦。WMS 当前本地角色为 superuser/operator；ERP 更细分职能组；PI 为 admin/domestic/overseas。
- **统一商品 ID：部分实现**。ERP 可用 Product ID 做主键并精确映射 PI 外部码；PI 只有在上层提供映射后可传 ERP ID；WMS `products.id` 是本地 SQLite ID，没有 ERP Product ID 的已落实字段/同步注册表证据。
- **数据库：未统一**。ERP SQLite/PostgreSQL、PI Supabase PostgreSQL、WMS SQLite 三处存储。当前无共同事务边界；不能声称不存在三套正式数据源。目标架构必须指定 ERP 为业务与库存唯一账本，PI/WMS 为前端/边缘执行端及可重放 outbox。
- **审计：各系统部分具备**。ERP 有 `AuditEvent`、PI 有更新时间/操作者与 RLS 行为、WMS 有本地库存事务和仓库操作审计；跨系统 correlation ID、统一用户 ID 和端到端来源单据链尚未建立。

## 关键缺口与风险

1. PI 同步当前是“快照落库”，不是采购单据创建；若把此快照误当采购量，可能造成重复计算或错误承诺。
2. WMS 收货、出库仍更新本地 SQLite 事务；ERP 没有对称的收货/发运事件接口。若未来双边都可正式记账，会出现双账/重复过账风险。
3. PI Supabase、ERP 数据库、WMS SQLite 账号和角色互不一致，撤权/审计无法跨系统保证一致。
4. PI 同步构造器尚无 UI 调用，且同步凭据/映射管理未完成；不能由用户在现有 PI UI 中进行真实同步。
5. 收货差异模型在 ERP 内有 received/damaged/shortage 字段，但 WMS 到 ERP 的验货与部分收货过程未连通。
6. ERP cloud 设置只提供配置；本次没有 Docker、真实云 PostgreSQL、Supabase 本地栈或多用户云测试。真实生产/历史数据未读取。
7. WMS `npm ci` 安装树审计报告 50 个依赖漏洞（27 moderate、20 high、3 critical）；本轮未修依赖，需单独审计升级风险。

## 测试环境现状

仓库原先没有能统一登录 PI+ERP+WMS 并演示端到端流程的现成环境。本轮新增了**部分本地 ERP 隔离演示环境**：独立 SQLite、五个 ERP 角色、本地虚构主数据、离线网络策略及登录/权限测试。浏览器实测管理员登录和经营总览。测试账号密码只保存在被 Git 忽略的本地目录。

PI 仍要求 Supabase Auth/DB，WMS 要求 Electron 本地 SQLite；机器无 Docker，无法启动隔离 Supabase 本地栈。没有创建 Supabase/云账号。该环境不是统一身份，也没有 PI/WMS UI 或跨系统完整流程；真实完整业务流程仍未验收，缺少 PI→采购正式转换及 WMS 收货/出库 API 是代码层阻塞，不是测试数据可以绕过的问题。

## 审计文件范围

- ERP：`backend/{catalog,accounts,integrations,purchasing,inventory,sales,fulfillment,finance}` 下 models/serializers/views/services/permissions/migrations/tests；`config/settings*.py`、`config/api_urls.py`；`frontend/src` 登录、导航与 API 客户端。
- PI：`src/App.tsx`、`src/lib/supabaseClient.ts`、`src/db/supabaseDb.ts`、`src/services/erpWorkbenchSync.ts`、五步导航/计算与导入导出模块；`supabase/migrations/`；`tests/`。
- WMS：`src/db/migrations/`、repositories、mobile/picking/shipment/integration services、Electron IPC、React UI、`package.json`、ERP sync guide 与 Vitest tests。
