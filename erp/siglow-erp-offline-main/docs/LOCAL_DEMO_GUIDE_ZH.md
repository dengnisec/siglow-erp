# SIGLOW ERP 本地隔离演示（部分环境）

> **TEST / NON-PRODUCTION。** 这是 ERP 单系统演示，不是 PI+ERP+WMS 统一系统。PI 的本地 Supabase Auth/DB 尚未提供；WMS 仍是独立桌面程序和 SQLite。不得用本环境证明跨系统业务闭环。

## 隔离和安全

- 网址：`http://127.0.0.1:5174`；Django API：`http://127.0.0.1:8010`，仅绑定回环地址。独立 Vite 配置避免误连其他本机 8000/5173 服务。
- ERP 数据库：`erp/siglow-erp-offline-main/.local-test-environment/erp-demo.sqlite3`，与 `backend/db.sqlite3` 完全分离。脚本不清库；关闭服务不会删除演示数据。
- `config.settings_demo` 强制 SQLite、`ERP_OFFLINE_MODE=True`、Django 本地邮件后端，并禁止生产云设置。前端以 `VITE_OFFLINE=1` 运行，不请求天气服务。没有 Supabase URL/key，不连接云端服务。
- 前端在 Vite `demo` 模式显示 TEST / NON-PRODUCTION 横幅。
- 首次启动创建五个 ERP 本地角色账号，密码由操作系统随机生成，仅写入 `.local-test-environment/test-accounts.txt`（已忽略，不会提交到 Git）。现有密码不会被重置。

## 启动

前置：Python 3.12、Node.js 20+，先在 ERP 根目录安装 Python 依赖：

```powershell
python -m venv .\backend\.venv
.\backend\.venv\Scripts\python.exe -m pip install -r .\backend\requirements.txt
Push-Location .\frontend
npm ci
Pop-Location
```

启动（会迁移新建的隔离数据库并幂等创建测试用户）：

```powershell
.\scripts\start-local-demo.ps1
```

使用本地账号密码文件网页登录。API 登录通过后，ERP 菜单按测试角色显示。停止服务：

```powershell
.\scripts\stop-local-demo.ps1
```

| 用户名 | ERP 角色 | 密码位置 |
|---|---|---|
| `demo-admin` | ERP Administrators | 本地凭据文件 |
| `demo-purchasing` | ERP Purchasing | 本地凭据文件 |
| `demo-warehouse` | ERP Warehouse | 本地凭据文件 |
| `demo-sales` | ERP Sales | 本地凭据文件 |
| `demo-finance` | ERP Finance | 本地凭据文件 |

密码文件位于项目根目录 `.local-test-environment/test-accounts.txt`，只在本机生成，已加入 Git ignore；不要复制到仓库或提交记录。

停止命令只停止脚本识别的两个本地进程；不会删除数据库/密码文件。要彻底清除，仅可手动确认后删除 `.local-test-environment` 演示目录。

## 实测范围与已知限制

- 此环境只提供 ERP 页面、ERP API 和五个 ERP 权限角色；脚本幂等生成虚构供应商、商品（含演示旧 SKU/EAN/供应商 SKU 映射）、客户和仓库主档，不自动生成 PI 采购/柜单或 WMS 库存数据。
- 本轮已在本机真实创建全部五个账号并使用 HTTP token/API 登录验证；管理员还通过浏览器登录并打开经营总览。账号凭据不会进入版本库。
- 实测 PI 同步权限：WAREHOUSE 返回 403；PURCHASING 通过权限检查，空批次被输入校验拒绝（400）。ECB 外部同步在离线设置下返回 409。
- 要演示 PI→采购→海运→WMS 收货/上架→库存→销售→拣货出库，仍需要本地 Supabase/Auth 隔离服务、PI 正式转采购工作流、WMS 入/出库事件 API、唯一库存账和跨端身份映射。路线见[实施路线图](../../../docs/PI_ERP_WMS_IMPLEMENTATION_ROADMAP.md)。
