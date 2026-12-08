# 测试报告（阶段一 + 阶段二）

日期：2026-12-08

## 真正执行并通过的测试

| 阶段 | 测试名称 | 测试命令 | 结果 | 通过 | 失败 |
|---|---|---|---|---:|---:|
| 阶段二 | ERP Django 全量套件 | `python manage.py test --verbosity 1` | 通过，121.850 秒 | 350 | 0 |
| 阶段二 | PI/ERP 同步与 WMS 上传 API（未加入最后的标识 API 测试前） | `python manage.py test integrations.test_pi_workbench_sync integrations.test_wms_offline_sync --verbosity 1` | 通过 | 9 | 0 |
| 阶段二 | PI/ERP 集成专项 | `python manage.py test integrations.test_pi_workbench_sync --verbosity 1` | 通过 | 7 | 0 |
| 阶段二 | PI 同步器单元测试 | `node ..\..\..\source\wms\wms-location-manager-research-pospanda-api-discovery\node_modules\tsx\dist\cli.mjs --test tests\erp-workbench-sync.test.ts` | 通过 | 3 | 0 |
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

## 真实云端测试

没有。没有真实云账号、真实公网、多用户或生产 PostgreSQL 测试。所有通过项是本地自动化测试或构建。
