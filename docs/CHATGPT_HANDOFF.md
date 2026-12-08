# ChatGPT 工程交接记录

## P0：ExternalProductIdentifier 数据库约束修复（2026-12-08）

- `catalog.ExternalProductIdentifier` 现在由数据库强制旧 SKU/EAN 的 `supplier_id IS NULL`、供应商 SKU 的 `supplier_id IS NOT NULL`。
- 旧 SKU/EAN 按 `(kind, value)` 全局唯一，不能跨商品重复或借供应商维度重复；供应商 SKU 按 `(supplier, kind, value)` 唯一，同一货号可由不同供应商分别使用。
- 新迁移：`catalog/migrations/0021_externalproductidentifier_constraints.py`。迁移先只读检查历史行，存在不兼容记录即报错中止；不自动修正/删除历史数据。
- 新增 `catalog/test_external_product_identifier_constraints.py`，通过原生 SQL 绕过 `clean()`、模型保存校验和 serializer，实测数据库拒绝非法供应商关联及跨商品重复映射。
- 验证：数据库约束 8/8；`catalog` 48/48；PI 集成 21 通过/1 跳过；`manage.py check` 通过；`makemigrations --check --dry-run` 无漂移。跳过项是 PostgreSQL 行级锁并发用例，本机 SQLite 不支持该验证。
- 本机忽略的 SQLite 库没有该标识表。没有访问云端/生产数据库；真实目标库的存量审查只能在部署迁移前由迁移内预检执行，发现冲突时迁移会停止。

### 本轮修改文件

- `erp/siglow-erp-offline-main/backend/catalog/models.py`
- `erp/siglow-erp-offline-main/backend/catalog/migrations/0021_externalproductidentifier_constraints.py`
- `erp/siglow-erp-offline-main/backend/catalog/test_external_product_identifier_constraints.py`
- `docs/TEST_REPORT.md`
- `docs/CHATGPT_HANDOFF.md`

## PR #1 阻塞修复增量（当前轮）

- 当前分支：`delivery/phase2-business-data`；PR #1 仍为 Draft，目标是 `delivery/phase1-integration`。
- 新增独立 `PISyncPermission`：只允许超级管理员、`ERP Administrators` 和 `ERP Purchasing`。`ERP Warehouse` 单独授权返回 403；WMS 继续使用原 `WmsEdgeSyncPermission`。
- PI 商品关联必须从实际源记录字段提取商品标识，再用 `ExternalProductIdentifier` 精确匹配 ERP Product ID。SKU、EAN、供应商 SKU 均需映射匹配；供应商 SKU 还要匹配 PI 的正式 Supplier ID 和 Product ID。客户端声明与来源值不一致、缺失映射、冲突或歧义均拒绝。
- PI 的 `productCode` 可代表编号、型号或条码，PI 构造器要求按来源记录 ID 明确标为 `legacy_sku` 或 `legacy_ean`，不自动猜测。旧 API 不带 `externalIdentifiers` 时，服务端仍从明确的 `sku`/`supplierProductNo`/海运行 `artNo`/`barcode` 字段提取并检查；`productCode` 必须显式分类。
- 海运柜和海运明细现在必须关联同一张 ERP 收货单；柜头重映射前，必须先处理指向旧收货单的已关联明细。
- 新增权限允许/拒绝、SKU/EAN/供应商匹配、错误商品/供应商、重复/缺失映射、批次回滚、父记录缺失与乱序、并发幂等（PostgreSQL 条件执行）和关联变更审计测试。
- 本轮没有新增迁移；没有修改 PI 五步流程、算法、Excel 导入导出或 WMS 业务功能。

## 本轮目标

先将第一阶段源码和验证整理进长期交付机制，再在独立阶段分支开发 ERP、WMS、PI 业务数据统一的首个可测试切片。不得修改/合并主分支，不改动原始 ZIP，不删除 WMS/PI 功能。

## 实际完成

### 第一阶段交付机制

- 将第一阶段整合源码包导入 `work/git-delivery`，源码 ZIP 不含 `.git` 历史。
- 新增本文件、`docs/TEST_REPORT.md`、`docs/DATA_FLOW_MAP.md`。
- 阶段一分支 `delivery/phase1-integration` 已提交；第二阶段从阶段一提交创建独立分支。

### 第二阶段当前增量

- ERP 新增 `ExternalProductIdentifier`，保存旧 SKU、旧 EAN、供应商货号与正式 `Product` ID 的显式映射；供应商货号须关联正式供应商 ID，唯一性按供应商+类型+货号约束。
- ERP 新增 `PIWorkbenchRecord` 与不可变版本快照，接收 PI 商品快照、需求、PI 头、PI 明细、海运柜和海运明细；源单据 ID 唯一。
- ERP 接收 API 要求明细携带正式 `erpProductId`，PI 头携带 `erpSupplierId`；明细父单据用稳定来源 ID。采购行、ERP 海运/收货行与商品不一致时拒绝；名称不参与匹配。
- PI 增加同步记录构造器与 ERP API 客户端，传递稳定来源 ID、显式 ID 映射和 PI 已确认的海运匹配关系。
- PI 五步流程、Excel 功能和计算算法未改动。

## 修改文件清单

- ERP catalog：`backend/catalog/models.py`、`serializers.py`、`views.py`、`admin.py`、`migrations/0020_externalproductidentifier.py`。
- ERP integrations：`backend/integrations/models.py`、`views.py`、`admin.py`、`migrations/0013_piworkbenchrecord_piworkbenchrecordrevision_and_more.py`、`0014_alter_piworkbenchrecord_entity.py`、`test_pi_workbench_sync.py`。
- ERP 路由：`backend/config/api_urls.py`。
- 本轮增量：`backend/integrations/views.py`、`backend/integrations/test_pi_workbench_sync.py`、`src/services/erpWorkbenchSync.ts`、`tests/erp-workbench-sync.test.ts`；交付文档三份。
- 阶段交付：本目录下三份固定文档。

## 数据库和 API 变化

- `catalog.0020_externalproductidentifier`：外部商品标识精确映射。
- `integrations.0013_piworkbenchrecord_piworkbenchrecordrevision_and_more`、`0014_alter_piworkbenchrecord_entity`：PI 来源记录、ERP 外键关系、匹配 PI 行关联与历史快照。
- 商品标识维护 API：`/api/v1/product-identifiers/`。
- PI 同步 API：`POST /api/v1/integrations/pi/workbench-sync/`；最多 1000 条/批，Token 鉴权；仅超级管理员、ERP Administrators、ERP Purchasing 可调用。商品关联须提供准确来源标识并命中 `ExternalProductIdentifier`；供应商货号还要求正式供应商 ID。
- PI 记录目前进入 ERP 集成台账/版本快照，并未自动生成或更新正式采购单、供应商 PI、ERP 入库单；不会重复过账库存。

## 尚未完成

- PI UI 尚无 ERP 地址/令牌设置、商品 ID 映射界面或“同步”入口；当前提供同步库函数，需调用端配置显式映射后才能实际调用。
- ERP PI 台账尚未转换为正式 `SupplierProformaInvoice`、采购订单/行、`InboundShipment`/行；采购行可显式关联现有 PO 行，但没有完整业务审批状态迁移。
- WMS 目前只有第一阶段盘点上传证据路径，收货、上架、移库、盘点调整、拣货和出库还没有由 ERP 统一记正式库存。
- PI 产品、需求、PI、海运的数据回传尚未连到云端真实用户账号/生产 Supabase。
- 未实现销售到拣货任务、发货/财务的一体化端到端闭环。
- 未部署真实云端 PostgreSQL，也未验证公网多用户和离线 PDA 真机回连。

## 已知问题和风险

- PI 同步库尚未接入 PI UI 生命周期；PI 侧商品 ID 映射目前必须由上层明确提供。
- `productCode` 含义随导入列映射而异；PI 构造器要求显式提供每个来源记录的标识类型。当前无 UI 映射控件，未明确分类的记录会被阻止同步。
- 并发幂等测试仅在 PostgreSQL 上执行；本轮测试库是 SQLite，因此该用例被跳过，不能据此宣称 PostgreSQL 并发已验证。
- 商品标识大小写按精确字符串匹配；历史数据需先去重、人工确认并导入映射，不可用商品名补齐。
- WMS 本地 SQLite 仍保存其本地库存操作结果，ERP 是另一正式库存账；“不得存在两套正式库存”尚未解决，当前不宣称库存统一完成。
- 依赖审计提示 WMS 50 项、PI 45 项问题（PI 4 项 critical，WMS 3 项 critical），本轮未升级。
- 用户指定并已推送到 `dengnisec/siglow-erp`；初始空仓库以 `delivery/source-baseline` 保留三份原始 ZIP 源码作为 PR 基线，没有创建或修改 `main/master`。
- `delivery/phase1-integration` 已推送，Draft PR #2：`https://github.com/dengnisec/siglow-erp/pull/2`，目标为来源基线分支。
- `delivery/phase2-business-data` 已推送，Draft PR #1：`https://github.com/dengnisec/siglow-erp/pull/1`，目标为阶段一分支。两个 PR 均保持 Draft，未合并。
- 创建 PR 的 GitHub 插件端点返回 403；使用已认证的 GitHub CLI 创建后，已核验两个 PR 均为 Open/Draft。

## 下一轮建议

1. 人工复审 PR #1 权限白名单、外部标识字段分类和拒绝响应；保持 Draft，未经验收不得合并或发布。
2. 在 PI 五步工作台中加入 ERP 连接和精确映射 UI，并将 Product/Supplier ID 及 productCode 类型显式保存到 PI 侧。
3. 将 PI 头/行与 ERP 原生采购 PI、采购行、收货/海运单建立可审批的创建/更新策略。
4. 先为 WMS 收货/移库/拣货/盘点定义事件账本与 ERP 幂等库存过账规则，再接设备 outbox；所有事件带来源单据 ID。
5. 在 PostgreSQL 集成环境执行并发幂等测试和跨系统端到端测试后再推进部署。
