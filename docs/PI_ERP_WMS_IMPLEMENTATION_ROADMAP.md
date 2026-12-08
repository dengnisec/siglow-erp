# PI + ERP + WMS 融合实施路线图

基线：ERP `0935900fe703867fa6416f0b237004c3e5a90399`。本文件是审计后的实施顺序；每阶段独立分支/commit/测试，Draft PR 等人工验收，不更改 PR #1 既有业务实现。

## P0 — 统一测试基础（部分完成）

**任务**

- 建立完全隔离的本地测试数据根目录和数据库；拒绝生产 URL、Supabase 生产 project ref、云 PostgreSQL host 和外部 token。
- 准备可重复的合成商品/供应商/采购/海运/收货/库存/销售数据；不同角色随机生成一次性本地密码。
- ERP 测试角色为 Administrators、Purchasing、Warehouse、Sales、Finance；PI/WMS 暂分别说明身份隔离，不能伪称 SSO。
- 运行 HTTP 登录、关键页面、迁移和外部操作隔离验证。

**验收**：仅 127.0.0.1 可访问；数据目录为空白新建且可验证；五角色均真实 HTTP 登录并经 API 权限检查；无邮件/付款/SDI/物流外部写入；密码只在本机生成/交付，不进 Git。完整三端登录还需本地 Supabase Auth 与身份联邦方案。

**当前状态**：已提供本地 ERP 隔离演示环境，独立 SQLite、五个合成角色账号、合成商品主数据和离线策略已实现；五个角色的 HTTP 登录均通过，管理员浏览器登录通过。三系统统一环境、PI/WMS 登录及完整业务演示尚未提供。机器没有 Docker；PI 需要独立 Supabase Auth/DB 测试服务，WMS 与 ERP 仍分别使用本地 SQLite。不得仅用 ERP 登录体验宣称三系统环境完成。

## 推荐架构与取舍

采用 **ERP 统一业务 API + 可靠 inbox/outbox 集成**，不让 PI、WMS 直接连接 ERP 数据库，也不把三套数据表立刻合并到一个 schema。ERP PostgreSQL 作为唯一正式商品、采购、收货、库存、销售和财务账；PI 通过版本化 API 提交已审核的业务数据；WMS 通过本地持久 outbox 在联网时提交有来源单据 ID 的仓库事件。PI/Supabase 与 WMS/SQLite 在迁移期保留各自数据，标记为工作台或离线执行副本，不得第二次正式过账。

**取舍**：这种方式保留 PI 五步流程、WMS 离线扫码和各自既有操作，能按业务切片迁移；代价是最终一致而非跨库即时事务，需要幂等事件键、重试、冲突队列和库存对账。直接共享数据库会把两套独立 schema 与离线写入耦合，短期能少做 API，长期会破坏 WMS 离线能力并增加重复入账风险。上述是审计后的目标架构，尚未部署 PostgreSQL 或实现全套事件 API。

## P1 — 统一身份和商品映射

**任务**：先定身份提供方与用户/角色映射；选 ERP Product UUID/稳定 ID 为统一商品键；为 PI/WMS 添加来源身份表；批量导入 legacy SKU/EAN/supplier SKU 前生成冲突报告并人工确认；建只读映射预览和错误队列。

**验收**：三端同一用户能登录且撤权生效；管理员/采购/仓库/销售/财务权限矩阵自动化测试通过；外部码映射冲突由 DB 拒绝；所有订单行用 ERP Product ID。

## P2 — PI 快照转正式采购单

**任务**：在 PI 五步工作台保留原流程，增加只读同步预览、ID/编码类型选择、差异审核和幂等提交；定义 PI header→SupplierProformaInvoice/PO、PI line→PO line、币种/汇率/付款条款、分批/变更/取消策略；PI UI 调用当前快照 API 后再增加正式转单 API。

**验收**：Excel 输入仍可用；相同来源版本重试不重复单据；数量/金额舍入和 FX 对账通过；PI 编辑/取消不会静默改写已批准/已收货单据；数据库事务和权限审计通过。

## P3 — WMS 收货/上架/移库成为 ERP 事件执行端

**任务**：实现 ERP 预期收货任务→WMS edge 只读下载；WMS 离线 receipt/putaway/transfer events→持久 outbox；ERP 按源事件幂等入账；差异、破损、短装、超装、部分收货进审核队列；本地库存从 ERP checkpoint + 未同步事件计算。

**验收**：断网扫描、本地重启、恢复网络、重复送达、乱序/冲突均验证；ERP StockMovement 仅一次；货位与批次可追溯；网络故障不丢本地事件。

## P4 — ERP 销售→WMS 拣货/出库→发货/财务

**任务**：ERP 销售单确认后产生带 ERP 单据 ID 的 WMS picking wave；WMS 回传分批/缺货/替代货位/拣货和发运事件；ERP 扣减正式库存并更新交货单/发票状态；重复/逆向操作需审批与冲销。

**验收**：部分拣货/部分发货、缺货、重复扫码/重试、取消/退货和财务来源单据都有一致性测试；订单-任务-交货-库存账-财务凭证 trace ID 全链可审计。

## P5 — PostgreSQL 多用户集成与发布门禁

**任务**：部署独立临时 PostgreSQL（非生产）、迁移/并发/备份恢复测试、API 契约测试、权限与安全审查；选择事件 outbox/inbox 与重放观测；真实设备测试先在隔离环境。

**验收**：并发幂等在 PostgreSQL 实际执行；故障恢复及重放无重复库存；全流程 E2E 和 WMS PDA 多设备离线测试通过；外部系统仍默认关闭；审计批准后才允许发布。

## 不允许跳过的设计决策

- **数据源**：ERP PostgreSQL 作为唯一主账；PI Supabase 作为逐步迁移的工作台/暂存，不双写正式采购；WMS SQLite 是边缘缓存与待同步操作，不是第二正式库存。
- **消息**：至少采用 transactional outbox/inbox，唯一键为 `(source_system, source_event_id)`，保存事件版本、payload hash、ERP id mapping、状态、attempt、last error；业务入账与 inbox 去重同一个 ERP DB 事务。
- **数量**：PI/PO、WMS 件数和 Decimal scale 必须明确单位/精度；一次海运数量只由已批准采购/收货行与 receipt variance 计算，不从 PI 快照与 WMS 上传各算一次。
- **追溯**：跨系统所有记录包括来源单据/行、执行人、设备、时间、ERP 单据、库存 movement 与财务凭证。
- **安全**：本地测试禁用真实 Supabase、邮件、SDI、银行、付款、物流 connector；密钥仅外部注入，不进入仓库。
