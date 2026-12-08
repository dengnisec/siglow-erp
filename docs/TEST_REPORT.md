# 测试报告（阶段一 + 阶段二）

日期：2026-12-08

## P0：ExternalProductIdentifier 数据库完整性约束

测试环境：ERP backend 的 Django 临时测试数据库（SQLite `file:memorydb_default`）；未连接云端 PostgreSQL、生产数据库或 Supabase。

| 测试名称 | 测试命令 | 实际结果 | 通过 | 失败 | 跳过 |
|---|---|---|---:|---:|---:|
| 外部商品标识数据库级约束（原生 SQL，绕过 `clean()` 和 serializer） | `.\.venv\Scripts\python.exe manage.py test catalog.test_external_product_identifier_constraints --verbosity 2`（ERP backend） | 通过；迁移 `catalog.0021_externalproductidentifier_constraints` 在空白临时库成功应用 | 8 | 0 | 0 |
| Catalog 全量测试 | `.\.venv\Scripts\python.exe manage.py test catalog --verbosity 1`（ERP backend） | 通过；包含上述约束测试 | 48 | 0 | 0 |
| PI workbench integration 测试 | `.\.venv\Scripts\python.exe manage.py test integrations.test_pi_workbench_sync --verbosity 1`（ERP backend） | 通过；PostgreSQL 并发用例因 SQLite 环境而跳过 | 21 | 0 | 1 |
| Django 系统检查 | `.\.venv\Scripts\python.exe manage.py check`（ERP backend） | 无问题 | 1 | 0 | 0 |
| Migration drift 检查 | `.\.venv\Scripts\python.exe manage.py makemigrations --check --dry-run`（ERP backend） | 无模型迁移漂移（No changes detected） | 1 | 0 | 0 |

本机被 `.gitignore` 忽略的 `backend/db.sqlite3` 不含 `catalog_externalproductidentifier` 表，因此本地没有该表的历史记录可违反新约束。真实云端/生产数据库未连接、未检查。新迁移带只读历史数据预检；若部署目标库发现旧 SKU/EAN 绑定供应商、缺少供应商的供应商 SKU 或唯一键重复，迁移会抛出异常并中止，不会清洗或改写记录。

唯一跳过项是 `PIWorkbenchConcurrentSyncTests.test_concurrent_retries_create_one_record_and_one_revision`：测试类由 `skipUnless(connection.vendor == "postgresql")` 限制，因当前测试引擎为 SQLite，不能验证 PostgreSQL 行级锁与并发幂等。本轮没有跳过其他指定测试。

## PR #1 阻塞修复复测

| 测试名称 | 测试命令 | 实际结果 | 通过 | 失败 | 跳过 |
|---|---|---|---:|---:|---:|
| ERP 全量套件（含 PR #1 新增测试） | `.\.venv\Scripts\python.exe manage.py test --verbosity 1`（ERP backend） | 通过；SQLite 临时数据库；373 项总计，1 项 PostgreSQL 专用并发测试按条件跳过 | 372 | 0 | 1 |
| PI/ERP 同步专项（含权限、外部标识、事务、关联审计） | `.\.venv\Scripts\python.exe manage.py test integrations.test_pi_workbench_sync --verbosity 1`（ERP backend） | 通过；并发用例因 SQLite 环境条件跳过 | 21 | 0 | 1 |
| PI 同步器单元测试 | `node --experimental-strip-types --test tests/erp-workbench-sync.test.ts`（PI 项目） | 修正 fixture 后通过 | 5 | 0 | 0 |
| PI 工作台构建 | `npm run build`（PI 项目） | TypeScript、Vite 成功；仅构建验证 | — | — | — |
| Django 系统配置检查 | `.\.venv\Scripts\python.exe manage.py check`（ERP backend） | 通过，无错误 | 1 | 0 | 0 |
| Django 迁移漂移检查 | `.\.venv\Scripts\python.exe manage.py makemigrations --check --dry-run`（ERP backend） | 通过，无未生成迁移 | 1 | 0 | 0 |

关联测试额外覆盖：来源 SKU/EAN 与声明值一致性、精确商品 ID 对应、供应商 SKU 的 Supplier+Product、重复映射拒绝、整批回滚、父记录缺失/乱序拒绝、历史关系变更审计、海运柜与 ERP 收货单一致性。`productCode` 没有自动假定为 EAN，需调用端显式分类。

第一次 PI 同步器单测运行中，原有“缺少 ERP 商品 ID”断言 fixture 未提供新增的 productCode 类型映射，测试在更早的输入验证处失败；已修正 fixture 并重跑，最终结果为 5/5。该首次失败已修复，不是未解决失败。

并发用例使用 `skipUnless(connection.vendor == "postgresql")`。本地测试数据库是 SQLite，故仅记录为跳过，未验证 PostgreSQL 并发隔离和真实并发幂等。真实云端测试仍为 0。

## 真正执行并通过的测试

| 阶段 | 测试名称 | 测试命令 | 结果 | 通过 | 失败 |
|---|---|---|---|---:|---:|
| 阶段二（前一轮） | ERP Django 全量套件 | `python manage.py test --verbosity 1` | 通过，121.850 秒；已由本轮全量结果更新 | 350 | 0 |
| 阶段二（前一轮） | PI/ERP 同步与 WMS 上传 API | `python manage.py test integrations.test_pi_workbench_sync integrations.test_wms_offline_sync --verbosity 1` | 通过；旧记录 | 9 | 0 |
| 阶段二（前一轮） | PI/ERP 集成专项 | `python manage.py test integrations.test_pi_workbench_sync --verbosity 1` | 通过；旧记录，当前为 21 通过/1 跳过 | 7 | 0 |
| 阶段二（前一轮） | PI 同步器单元测试 | `node ..\..\..\source\wms\wms-location-manager-research-pospanda-api-discovery\node_modules\tsx\dist\cli.mjs --test tests\erp-workbench-sync.test.ts` | 通过；旧记录，当前为 5/5 | 3 | 0 |
| 阶段二 | Django 系统配置检查 | `python manage.py check` | 通过，无错误 | 1 | 0 |
| 阶段二 | Django 迁移漂移检查 | `python manage.py makemigrations --check --dry-run` | 通过，无未生成迁移 | 1 | 0 |
| 阶段一基线 | ERP 全量套件 | `python manage.py test` | 通过 | 343 | 0 |
| 阶段一基线 | WMS Vitest 全量 | `npm test` | 108 个文件通过 | 1007 | 0 |
| 阶段一基线 | PI 同步套件 | `npm run test:sync` | 通过 | 44 | 0 |
| 阶段一基线 | PI 跟踪/价格/币种专项 | `node <tsx-cli> --test ...` | 通过 | 28 | 0 |

PI 专项 28 项由跟踪精度 13、价格差异 10、币种 5 组成。阶段二未改动 WMS 源码，所以未重复跑 WMS 全量；引用阶段一同一源码基线的通过结果。阶段二全量 ERP 套件已包含新增 PI/API 测试。

## 仅构建通过（不计作测试）

| 项目 | 构建命令 | 结果 |
|---|---|---|
| PI 工作台（含新增同步模块） | `npm run build` | TypeScript、Vite 成功 |
| 阶段一 ERP 前端 | `npm run build` | TypeScript、Vite 成功 |
| 阶段一 WMS | `npm run build` | TypeScript、Vite、Electron 成功；主 JS 约 1.1 MB 并有体积提示 |

本阶段没有修改 ERP 前端或 WMS；其构建成功项来自阶段一基线，不代表第二阶段云端部署验证。

## PI / ERP / WMS 融合审计（基准 0935900fe703867fa6416f0b237004c3e5a90399）

测试均在本地隔离测试进程中执行。未连接 Supabase、生产数据库、真实 WMS、邮件、SDI、银行、付款或物流服务。该组测试验证既有模块/接口，不构成业务闭环验收。

| 测试名称 | 实际命令 | 实际结果 | 通过 | 失败 | 跳过 |
|---|---|---|---:|---:|---:|
| ERP PI sync + WMS count sync + 商品标识 DB 约束 | `.\.venv\Scripts\python.exe manage.py test integrations.test_pi_workbench_sync integrations.test_wms_offline_sync catalog.test_external_product_identifier_constraints --verbosity 1`（backend 目录） | 通过；SQLite 临时 Django 测试库 | 32 | 0 | 1 |
| Django system check | `.\.venv\Scripts\python.exe manage.py check` | 通过 | 1 | 0 | 0 |
| Django migration drift | `.\.venv\Scripts\python.exe manage.py makemigrations --check --dry-run` | No changes detected | 1 | 0 | 0 |
| PI 同步套件 | `npm run test:sync` | 通过 | 44 | 0 | 0 |
| PI 跟踪/价格/币种/ERP 构造器专项 | `node ..\..\wms\wms-location-manager-research-pospanda-api-discovery\node_modules\tsx\dist\cli.mjs --test ..\..\pi\pi-workbench-flow-main\tests\tracking-accuracy.test.ts ..\..\pi\pi-workbench-flow-main\tests\pi-price-variance.test.ts ..\..\pi\pi-workbench-flow-main\tests\currency-totals.test.ts ..\..\pi\pi-workbench-flow-main\tests\erp-workbench-sync.test.ts`（从 WMS 项目执行） | 通过；由已安装的 tsx 运行 | 33 | 0 | 0 |
| PI 前端构建 | `npm run build` | TypeScript + Vite 成功；仅构建验证 | — | — | — |
| ERP 前端构建 | `npm ci; npm run build` | TypeScript + Vite 成功；npm audit 0 vulnerabilities | — | — | — |
| WMS Vitest 全量 | `npm test` | 通过，108 个测试文件 | 1007 | 0 | 0 |

### 本地隔离 ERP 环境验收（2026-12-09）

| 验收名称 | 执行方式 | 实际结果 |
|---|---|---|
| 隔离数据库创建/迁移 | `scripts/start-local-demo.ps1` → `manage.py migrate`，`config.settings_demo` | 全部已迁移；DB 路径为忽略目录 `.local-test-environment/erp-demo.sqlite3`，未触碰 `backend/db.sqlite3` |
| 五角色真实登录 | 本地 HTTP `POST /api/v1/auth/token/` + `GET /api/v1/auth/me/`，从本地生成密码文件读凭据 | demo-admin、demo-purchasing、demo-warehouse、demo-sales、demo-finance 五个全部登录成功且角色匹配（5/5） |
| 管理员网页登录 | 浏览器访问 `http://127.0.0.1:5174` 并登录 | 成功，经营总览可用；页面显示 TEST / NON-PRODUCTION |
| PI 同步角色权限 | 本地 HTTP：WAREHOUSE 发空批次；PURCHASING 发空批次 | WAREHOUSE 403；PURCHASING 400（已过权限，空列表被 serializer 拒绝） |
| 外部 ECB 操作隔离 | 本地 HTTP `POST /api/v1/exchange-rates/sync-ecb/` | 409；没有外部 ECB 请求 |
| IMAP/SMTP 外部操作隔离 | PowerShell here-string 调用 `check_mailbox_connection`、`sync_mailbox`、`send_outbound_email`，管道至 `.venv\Scripts\python.exe -`，`DJANGO_SETTINGS_MODULE=config.settings_demo` | 3 个入口均在网络访问前被离线策略拒绝 |
| 本地商品页面数据/API | 本地 `/api/v1/products/` 使用管理员 Token | 返回 1 条合成商品 |
| 本地服务健康与停止/运行 | 启动脚本轮询 `/api/v1/health/` 和 Vite 页面 | health 返回 ok，网页 HTTP 200；端口 8010/5174 仅绑定 127.0.0.1 |

五个密码随机生成，仅存于被忽略的 `erp/siglow-erp-offline-main/.local-test-environment/test-accounts.txt`；未打印到文档或 Git。当前运行的本地 ERP demo 服务保留供用户操作。首轮启动曾因 Windows 控制台 cp1252 打印中文失败，随后修复命令输出并重新启动验证成功。首次检查天气 UI 时确认调用了公网天气 API；demo 启动脚本现设置 `VITE_OFFLINE=1`，再加载 UI 时已不发起天气请求。没有生产业务外部连接器配置；Django 邮件后端为 locmem，IMAP/SMTP 与 ECB 入口经本地实测在外网调用前被阻止，后台 `ERP_OFFLINE_MODE=True`。

**环境边界**：这是本地 ERP 单系统测试环境，不是 PI+ERP+WMS 统一登录环境。浏览器只验证了管理员页面；其余角色通过真实 HTTP 登录。完整 PI→WMS→ERP 库存→销售出库流程没有执行也没有实现。

### 未执行/限制

- 已创建本地隔离 ERP 演示环境，五个 ERP 角色账号均真实创建并以 HTTP token 登录验证（5/5）；管理员还通过浏览器完成登录并打开经营总览。其他四个角色未逐一进行浏览器登录。仍没有统一 PI+ERP+WMS 环境或统一身份；Docker 不存在，PI Supabase Auth/DB 未在隔离环境启动，ERP 与 WMS 独立 SQLite 不构成统一测试库。
- ERP concurrent sync 测试有 1 项按 PostgreSQL 条件跳过，因为测试 DB 是 SQLite；没有并发数据库验证。
- WMS 依赖 `npm ci` 安装成功，但 npm 报告 50 个漏洞：27 moderate、20 high、3 critical；本轮未升级。
- ERP 前端本轮已安装依赖并执行 `npm run build`，TypeScript/Vite 构建通过；浏览器只验证了管理员登录和经营总览，没有逐页验证 ERP 全部页面。PI/WMS 构建不能替代三系统业务闭环验证。
- 尝试直接通过 Node 原生 strip-types 跑 PI 中依赖扩展名省略的三个旧专项，3 项因模块解析失败；改用 WMS 已安装的 tsx CLI 重跑后专项合计 33/33 通过。PI 的 package scripts 通过 `tsx` 引用未直接解析到本地二进制；没有改 package 文件。
- 此次运行验证 API/算法/离线模块，不执行 PI→PO→海运→WMS 收货/ERP 库存→销售→WMS 出库的端到端业务流程。

## 模拟/本地测试

- Django `TestCase` 使用临时测试数据库，DRF `APIClient` 调用本机 API；验证显式 ID 关系、幂等重试、拒绝名称代替商品 ID、商品/PO 行不匹配、海运/收货行不匹配、版本快照和重复请求不写库存。
- PI HTTP 客户端测试使用注入 fetcher 和 `Response` mock，验证 URL、Token header 和返回体；不是公网请求。
- PI 构造器测试验证映射缺失时失败，且不使用商品名称匹配。

在一次初始专项运行中，供应商货号缺 Supplier ID 导致 Django `ValidationError` 未转换成 API 400（1 项失败）；补充序列化器输入校验后，专项 7/7 通过，后续 ERP 全量 350/350 通过。

## 未执行

- Docker Compose 解析/容器启动：环境无 Docker。
- 真实 PostgreSQL 实例上的迁移和并发幂等验收：未提供 PostgreSQL 云实例。
- PI UI 填写映射、真实 Supabase 到 ERP 调用：同步 UI/凭证配置尚未实现。
- WMS 多设备断网扫码、恢复网络后连真实 ERP；WMS 收货/移库/拣货/出库正式库存过账：未执行/未实现。
- 采购→PI→海运→收货→库存→销售→拣货→发货→财务全闭环：未实现，未执行。

## 本轮复核摘要

- ERP 全量 Django 测试：372 通过、0 失败、1 跳过（PostgreSQL 并发测试因当前 SQLite 引擎按条件跳过）。
- PI 自动化测试：`npm run test:sync` 44/44；跟踪、价格、币种和 ERP 构造器专项 33/33；PI 构建通过。
- WMS Vitest：1007/1007；本轮未修改 WMS 源码。WMS 依赖审计仍报告 50 个漏洞，未升级。
- ERP 本地隔离演示：5/5 角色 HTTP 登录、管理员浏览器登录、页面/健康检查通过；完整 PI→ERP→WMS 端到端测试为 0 项，未实现该闭环。

## 真实云端测试

没有。没有真实云账号、真实公网、多用户或生产 PostgreSQL 测试。所有通过项是本地自动化测试或构建。
