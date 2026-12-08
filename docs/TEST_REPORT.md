# 测试报告（第一阶段）

## 真正执行并通过的测试

| 测试名称 | 命令 | 结果 | 通过 | 失败 |
|---|---|---|---:|---:|
| ERP Django 全量测试（含 WMS 收件 API） | `python manage.py test` | 通过 | 343 | 0 |
| ERP 迁移状态 | `python manage.py makemigrations --check --dry-run` | 通过，无模型差异 | 1 检查 | 0 |
| WMS Vitest 全量 | `npm test` | 通过 | 1007 | 0 |
| PI 同步套件 | `npm run test:sync` | 通过 | 44 | 0 |
| PI 跟踪精度 | `node <tsx-cli> --test tests/tracking-accuracy.test.ts` | 通过 | 13 | 0 |
| PI 价格差异 | `node <tsx-cli> --test tests/pi-price-variance.test.ts` | 通过 | 10 | 0 |
| PI 币种 | `node <tsx-cli> --test tests/currency.test.ts` | 通过 | 5 | 0 |

## 仅构建通过（不计作测试）

| 项目 | 命令 | 结果 |
|---|---|---|
| ERP 前端 | `npm run build` | TypeScript 与 Vite 构建通过 |
| WMS 类型检查、前端、Electron | `npm run build` | 通过；Vite 提示约 1.1 MB 主 bundle |
| PI | `npm run build` | TypeScript 与 Vite 构建通过 |

## 模拟测试

WMS→ERP 接口测试在 Django 测试数据库和 DRF APIClient 上运行；这是本地自动化 API 测试，不是实际公网传输。WMS 测试使用本地 SQLite/HTTP mock，不代表生产 ERP 连接。

## 未执行

- Docker Compose 配置验证/容器启动：未执行，环境未安装 Docker。
- 云主机部署、TLS、PostgreSQL 云实例、多用户公网登录：未执行，无云环境与生产凭据。
- PDA 断网后恢复网络的真实设备端到端测试：未执行。
- PI→ERP、ERP库存→WMS 双向业务闭环：本阶段未实现，故未执行。

## 真实云端测试

没有。不得将本报告中的本地测试、mock 或构建描述为云端生产验证。
